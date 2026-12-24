import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type {
  ConversionOptions,
  FormatCategory,
  WatchActivityEvent,
  WatchFilterMode,
  WatchRule,
} from '../../shared/types.js';
import { CONVERSION_MAP, FORMAT_BY_ID, getCategoryForFormat } from '../registry/formats.js';
import { sniffFileFormat } from '../registry/fileSniffer.js';
import type { ConversionManager } from './router.js';
import type { PresetStore } from './presetStore.js';

const VALID_CATEGORIES = new Set<FormatCategory>([
  'image',
  'video',
  'audio',
  'data',
  'document',
  'archive',
  'code',
]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RULES = 30;
const MAX_ACTIVITY = 120;

export class WatchRuleValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'WatchRuleValidationError';
    this.statusCode = statusCode;
  }
}

export interface CreateWatchRuleInput {
  name: string;
  watchDir: string;
  outputDir?: string;
  enabled?: boolean;
  includeSubdirs?: boolean;
  filterMode?: WatchFilterMode;
  categories?: FormatCategory[];
  extensions?: string[];
  presetId?: string;
  targetFormat?: string;
  options?: Partial<ConversionOptions>;
  namingTemplate?: string;
}

function sanitizeOptions(raw: unknown): Partial<ConversionOptions> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k) || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      if (typeof v === 'number' && !Number.isFinite(v)) continue;
      out[k] = typeof v === 'string' ? v.slice(0, 300) : v;
    } else if (Array.isArray(v) && v.length <= 16 && v.every((x) => typeof x === 'number')) {
      out[k] = [...v];
    }
  }
  return out as Partial<ConversionOptions>;
}

function normalizeExtensions(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const cleaned = Array.from(
    new Set(
      raw
        .map((e) => String(e || '').trim().toLowerCase().replace(/^\.+/, ''))
        .filter((e) => /^[a-z0-9._-]{1,16}$/.test(e))
    )
  );
  return cleaned.length > 0 ? cleaned : undefined;
}

/** A file must stay untouched for this long before it is considered completely written. */
const QUIET_PERIOD_MS = 2000;
const QUIET_CHECK_INTERVAL_MS = 400;
/** "Scan existing" is a request the user waits for, so it gives up on files that never settle. */
const SCAN_WAIT_LIMIT_MS = 15_000;

/** Temporary names used by browsers, download managers, sync clients and Office while a file is incomplete. */
const PARTIAL_FILE_PATTERN =
  /(^\.|^~\$|\.(tmp|temp|part|partial|crdownload|download|downloading|opdownload|aria2|xltd|td|filepart|ytdl|!ut|!qb|bc!)$)/i;

function isPartialFileName(name: string): boolean {
  return PARTIAL_FILE_PATTERN.test(name);
}

/** On Windows a writer that is still copying usually keeps the file locked even when its size no longer changes. */
async function isLockedByWriter(absPath: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    await (await fs.open(absPath, 'r+')).close();
    return false;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EBUSY';
  }
}

interface FileFingerprint {
  size: number;
  mtimeMs: number;
}

const sameFingerprint = (a: FileFingerprint, b: FileFingerprint): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs;

/** What Morpho last wrote for a source file, so that a newer version of the source replaces it. */
interface PreviousOutput extends FileFingerprint {
  savedPath: string;
  outputName: string;
  seq: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function copyOutputSafe(srcPath: string, destDir: string, outputName: string): Promise<string> {
  const resolvedRoot = path.resolve(destDir);
  await fs.mkdir(resolvedRoot, { recursive: true });
  const safeName = path.basename(outputName.replace(/\0/g, '').trim()) || 'morpho-output';
  const ext = safeName.toLowerCase().endsWith('.tar.gz') ? '.tar.gz' : path.extname(safeName);
  const stem = safeName.slice(0, safeName.length - ext.length) || 'morpho-output';

  let candidate = path.resolve(resolvedRoot, safeName);
  let counter = 1;
  while (existsSync(candidate)) {
    candidate = path.resolve(resolvedRoot, `${stem} (${counter++})${ext}`);
  }
  if (!candidate.startsWith(resolvedRoot + path.sep)) {
    throw new Error('非法的监控目录写入路径');
  }
  await fs.copyFile(srcPath, candidate);
  return candidate;
}

export class WatchFolderManager {
  readonly filePath: string;
  readonly events = new EventEmitter();

  private rules: WatchRule[] = [];
  private loaded = false;
  private watchers = new Map<string, FSWatcher>();
  private pollTimers = new Map<string, NodeJS.Timeout>();
  private pendingDebounce = new Map<string, NodeJS.Timeout>();
  private inFlightFiles = new Set<string>();
  private processedFingerprints = new Map<string, string>(); // ruleId::absPath -> "size:mtimeMs"
  private previousOutputs = new Map<string, PreviousOutput>(); // ruleId::absPath -> last artifact
  private sequenceCounters = new Map<string, number>(); // ruleId -> last handed out {seq}
  private recentlyWrittenOutputs = new Map<string, number>(); // absPath -> expiresAt
  private activityLog: WatchActivityEvent[] = [];
  private writeQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    userDataDir: string,
    private readonly conversionManager: ConversionManager,
    private readonly presetStore: PresetStore
  ) {
    this.filePath = path.resolve(userDataDir, 'watch-rules.json');
    this.events.setMaxListeners(100);
  }

  async init(): Promise<void> {
    await this.ensureLoaded();
    for (const rule of this.rules) {
      if (rule.enabled) {
        await this.startRuleWatcher(rule);
      }
    }
  }

  private async ensureLoaded(): Promise<WatchRule[]> {
    if (this.loaded) return this.rules;
    this.loaded = true;
    try {
      if (!existsSync(this.filePath)) {
        this.rules = [];
        return this.rules;
      }
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf-8'));
      if (!Array.isArray(raw)) {
        this.rules = [];
        return this.rules;
      }
      this.rules = raw
        .filter((r): r is WatchRule => Boolean(r && typeof r === 'object' && typeof r.id === 'string' && typeof r.watchDir === 'string'))
        .slice(0, MAX_RULES);
      return this.rules;
    } catch {
      this.rules = [];
      return this.rules;
    }
  }

  private async persist(): Promise<void> {
    const dir = path.dirname(this.filePath);
    const snapshot = JSON.stringify(this.rules, null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `.watch-rules-${Date.now()}-${nanoid(6)}.tmp`);
      await fs.writeFile(tmp, snapshot, 'utf-8');
      await fs.rename(tmp, this.filePath);
    });
    await this.writeQueue;
  }

  private emitActivity(ev: Omit<WatchActivityEvent, 'id' | 'timestamp'>): WatchActivityEvent {
    const full: WatchActivityEvent = {
      ...ev,
      id: `wev-${nanoid(8)}`,
      timestamp: Date.now(),
    };
    this.activityLog.unshift(full);
    if (this.activityLog.length > MAX_ACTIVITY) {
      this.activityLog.length = MAX_ACTIVITY;
    }
    this.events.emit('activity', full);
    return full;
  }

  private isRecentlyWrittenOutput(absPath: string): boolean {
    const now = Date.now();
    const norm = path.resolve(absPath).toLowerCase();
    for (const [k, exp] of this.recentlyWrittenOutputs.entries()) {
      if (exp <= now) this.recentlyWrittenOutputs.delete(k);
    }
    return this.recentlyWrittenOutputs.has(norm);
  }

  private markWrittenOutput(absPath: string): void {
    this.recentlyWrittenOutputs.set(path.resolve(absPath).toLowerCase(), Date.now() + 60_000);
  }

  private getEffectiveOutputDir(rule: WatchRule): string {
    if (rule.outputDir && rule.outputDir.trim()) {
      return path.resolve(rule.outputDir.trim());
    }
    return path.resolve(rule.watchDir, 'Morpho Output');
  }

  private isInsideOutputDir(absFilePath: string, rule: WatchRule): boolean {
    const outRoot = this.getEffectiveOutputDir(rule);
    const resolvedFile = path.resolve(absFilePath);
    return resolvedFile === outRoot || resolvedFile.startsWith(outRoot + path.sep);
  }

  private stopRuleWatcher(ruleId: string): void {
    const w = this.watchers.get(ruleId);
    if (w) {
      try {
        w.close();
      } catch {}
      this.watchers.delete(ruleId);
    }
    const timer = this.pollTimers.get(ruleId);
    if (timer) {
      clearInterval(timer);
      this.pollTimers.delete(ruleId);
    }
    for (const [k, t] of this.pendingDebounce.entries()) {
      if (k.startsWith(`${ruleId}::`)) {
        clearTimeout(t);
        this.pendingDebounce.delete(k);
      }
    }
  }

  private async startRuleWatcher(rule: WatchRule): Promise<void> {
    this.stopRuleWatcher(rule.id);
    if (this.disposed || !rule.enabled) return;
    if (!existsSync(rule.watchDir)) return;

    // Seed existing files so enabling a watcher only converts NEW arrivals (users can click "Scan Existing" explicitly)
    await this.seedExistingFingerprints(rule).catch(() => {});
    if (this.disposed) return;

    try {
      const watcher = fsWatch(rule.watchDir, { persistent: false }, (_eventType, filename) => {
        if (!filename || this.disposed) return;
        const absPath = path.resolve(rule.watchDir, String(filename));
        this.scheduleCandidate(rule.id, absPath);
      });
      watcher.on('error', () => {
        // Fallback polling timer remains active
      });
      this.watchers.set(rule.id, watcher);
    } catch {
      // Fallback polling handles filesystems where native fs.watch is unavailable
    }

    // Lightweight 2.5s poll safety net (handles atomic rename/network shares/recursive subdirs reliably on all OSes)
    const poll = setInterval(() => {
      if (this.disposed) return;
      const latest = this.rules.find((r) => r.id === rule.id);
      if (!latest || !latest.enabled) return;
      void this.pollDirectoryForNewFiles(latest).catch(() => {});
    }, 2500);
    poll.unref?.();
    this.pollTimers.set(rule.id, poll);
  }

  private async collectFilesInDir(dir: string, rule: WatchRule, depth = 0): Promise<string[]> {
    if (depth > 4 || !existsSync(dir)) return [];
    const results: string[] = [];
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const ent of entries) {
      if (isPartialFileName(ent.name)) continue;
      const full = path.resolve(dir, ent.name);
      if (this.isInsideOutputDir(full, rule)) continue;
      if (ent.isDirectory()) {
        if (rule.includeSubdirs) {
          const sub = await this.collectFilesInDir(full, rule, depth + 1);
          results.push(...sub);
        }
      } else if (ent.isFile()) {
        results.push(full);
      }
    }
    return results;
  }

  private async seedExistingFingerprints(rule: WatchRule): Promise<void> {
    const files = await this.collectFilesInDir(rule.watchDir, rule);
    for (const absPath of files) {
      try {
        const st = await fs.stat(absPath);
        this.processedFingerprints.set(`${rule.id}::${absPath}`, `${st.size}:${Math.floor(st.mtimeMs)}`);
      } catch {}
    }
  }

  private async pollDirectoryForNewFiles(rule: WatchRule): Promise<void> {
    const files = await this.collectFilesInDir(rule.watchDir, rule);
    for (const absPath of files) {
      if (this.isRecentlyWrittenOutput(absPath)) continue;
      try {
        const st = await fs.stat(absPath);
        if (!st.isFile() || st.size === 0) continue;
        const fp = `${st.size}:${Math.floor(st.mtimeMs)}`;
        const key = `${rule.id}::${absPath}`;
        if (this.processedFingerprints.get(key) === fp) continue;
        this.scheduleCandidate(rule.id, absPath);
      } catch {}
    }
  }

  private scheduleCandidate(ruleId: string, absPath: string): void {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || !rule.enabled || this.disposed) return;
    if (isPartialFileName(path.basename(absPath))) return;
    if (this.isInsideOutputDir(absPath, rule) || this.isRecentlyWrittenOutput(absPath)) {
      return;
    }

    const key = `${ruleId}::${absPath}`;
    const existing = this.pendingDebounce.get(key);
    if (existing) clearTimeout(existing);

    const timer = setTimeout(() => {
      this.pendingDebounce.delete(key);
      void this.processFileForRule(ruleId, absPath);
    }, 280);
    timer.unref?.();
    this.pendingDebounce.set(key, timer);
  }

  /**
   * Resolves once the file has been left alone for QUIET_PERIOD_MS, however long the writer takes. Returns null when
   * the file disappears, stays empty, or the rule goes away in the meantime; it never lets an unstable file through.
   */
  private async waitForStableFile(ruleId: string, absPath: string, forceScan: boolean): Promise<FileFingerprint | null> {
    let last: FileFingerprint | null = null;
    const startedAt = Date.now();
    let unchangedSince = startedAt;
    for (;;) {
      const rule = this.rules.find((r) => r.id === ruleId);
      if (this.disposed || !rule || (!forceScan && !rule.enabled)) return null;

      const st = await fs.stat(absPath).catch(() => null);
      if (!st?.isFile()) return null;
      const now = Date.now();
      const current: FileFingerprint = { size: st.size, mtimeMs: st.mtimeMs };
      if (!last || !sameFingerprint(last, current)) {
        last = current;
        unchangedSince = now;
      }
      // "Scan existing" covers files that have been lying around: trust their age instead of waiting for each one
      const isOldFile = forceScan && now - Math.max(st.mtimeMs, st.ctimeMs) >= QUIET_PERIOD_MS;
      if (isOldFile || now - unchangedSince >= QUIET_PERIOD_MS) {
        if (current.size === 0) return null;
        const busy = existsSync(`${absPath}.aria2`) || (await isLockedByWriter(absPath));
        if (!busy) return current;
      }
      if (forceScan && now - startedAt > SCAN_WAIT_LIMIT_MS) return null;
      await sleep(QUIET_CHECK_INTERVAL_MS);
    }
  }

  private nextSequence(rule: WatchRule): number {
    const next = Math.max(this.sequenceCounters.get(rule.id) ?? 0, rule.processedCount || 0) + 1;
    this.sequenceCounters.set(rule.id, next);
    return next;
  }

  /** Saves an artifact, replacing the one made from an earlier version of the same source if nobody touched it since. */
  private async saveArtifact(
    key: string,
    artifactPath: string,
    destDir: string,
    outputName: string,
    seq: number
  ): Promise<string> {
    const previous = this.previousOutputs.get(key);
    let savedPath: string | null = null;
    if (previous && previous.outputName === outputName && path.dirname(previous.savedPath) === path.resolve(destDir)) {
      const st = await fs.stat(previous.savedPath).catch(() => null);
      if (st && sameFingerprint(previous, st)) {
        this.markWrittenOutput(previous.savedPath);
        await fs.copyFile(artifactPath, previous.savedPath);
        savedPath = previous.savedPath;
      }
    }
    savedPath ??= await copyOutputSafe(artifactPath, destDir, outputName);
    this.markWrittenOutput(savedPath);
    const { size, mtimeMs } = await fs.stat(savedPath);
    this.previousOutputs.set(key, { savedPath, outputName, seq, size, mtimeMs });
    return savedPath;
  }

  private async processFileForRule(ruleId: string, absPath: string, forceScan = false): Promise<WatchActivityEvent | null> {
    let rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || this.disposed) return null;
    if (!forceScan && !rule.enabled) return null;
    if (this.isInsideOutputDir(absPath, rule) || this.isRecentlyWrittenOutput(absPath)) return null;

    const key = `${ruleId}::${absPath}`;
    if (this.inFlightFiles.has(key)) return null;
    this.inFlightFiles.add(key);

    const fileName = path.basename(absPath);
    try {
      const stable = await this.waitForStableFile(ruleId, absPath, forceScan);
      if (!stable) {
        if (!forceScan) return null;
        return this.emitActivity({
          ruleId: rule.id,
          ruleName: rule.name,
          sourcePath: absPath,
          fileName,
          status: 'skipped',
          error: '文件为空、仍在写入或已被移走',
        });
      }
      rule = this.rules.find((r) => r.id === ruleId) ?? rule; // may have been edited while waiting

      const fp = `${stable.size}:${Math.floor(stable.mtimeMs)}`;
      if (!forceScan && this.processedFingerprints.get(key) === fp) return null;
      this.processedFingerprints.set(key, fp);

      // Resolve bound preset dynamically if configured
      let targetFormat = rule.targetFormat;
      let effectiveOptions: Partial<ConversionOptions> = { ...(rule.options || {}) };
      let effectiveTemplate = rule.namingTemplate;
      if (rule.presetId) {
        const bound = await this.presetStore.get(rule.presetId);
        if (bound) {
          targetFormat = bound.targetFormat;
          effectiveOptions = { ...bound.options, ...effectiveOptions };
          effectiveTemplate = effectiveTemplate || bound.namingTemplate;
        }
      }

      // Sniff true file format via 3-stage magic bytes + AST sniffer
      const sniffed = await sniffFileFormat(absPath, fileName);
      const sourceFormat = sniffed.formatId;
      const sourceCategory = getCategoryForFormat(sourceFormat);

      // Apply rule filters
      if (rule.filterMode === 'category' && rule.categories?.length) {
        if (!rule.categories.includes(sourceCategory)) {
          return this.emitActivity({
            ruleId: rule.id,
            ruleName: rule.name,
            sourcePath: absPath,
            fileName,
            status: 'skipped',
            error: `类型 ${sourceCategory} 不在规则过滤范围`,
          });
        }
      } else if (rule.filterMode === 'extensions' && rule.extensions?.length) {
        const rawExt = path.extname(fileName).replace(/^\./, '').toLowerCase();
        if (!rule.extensions.includes(rawExt) && !rule.extensions.includes(sourceFormat)) {
          return this.emitActivity({
            ruleId: rule.id,
            ruleName: rule.name,
            sourcePath: absPath,
            fileName,
            status: 'skipped',
            error: `扩展名 .${rawExt || sourceFormat} 未匹配过滤条件`,
          });
        }
      }

      // Check conversion matrix compatibility
      const allowed = CONVERSION_MAP[sourceFormat] || [];
      if (!allowed.includes(targetFormat)) {
        return this.emitActivity({
          ruleId: rule.id,
          ruleName: rule.name,
          sourcePath: absPath,
          fileName,
          status: 'skipped',
          error: `${sourceFormat.toUpperCase()} 不支持转为 ${targetFormat.toUpperCase()}`,
        });
      }

      this.emitActivity({
        ruleId: rule.id,
        ruleName: rule.name,
        sourcePath: absPath,
        fileName,
        status: 'converting',
      });

      const mime = FORMAT_BY_ID[sourceFormat]?.mimeTypes[0] || 'application/octet-stream';
      const upload = await this.conversionManager.registerUpload(
        absPath,
        fileName,
        sourceFormat,
        mime,
        sniffed.detection
      );

      const previousSeq = this.previousOutputs.get(key)?.seq;
      const seq = previousSeq ?? this.nextSequence(rule);
      const result = await this.conversionManager.runConversion(upload.id, targetFormat, {
        ...effectiveOptions,
        ...(effectiveTemplate ? { namingTemplate: effectiveTemplate } : {}),
        batchSeq: seq,
      });

      const outRec = this.conversionManager.outputs.get(result.jobId);
      if (!outRec) throw new Error('找不到转换产物');

      // The writer resumed while we were converting: drop this artifact, polling picks the file up again
      const after = await fs.stat(absPath).catch(() => null);
      if (after && !sameFingerprint(stable, after)) {
        this.processedFingerprints.delete(key);
        return this.emitActivity({
          ruleId: rule.id,
          ruleName: rule.name,
          sourcePath: absPath,
          fileName,
          status: 'skipped',
          error: '转换期间源文件仍在写入，本次结果已丢弃，写完后会重新处理',
        });
      }

      const destDir = this.getEffectiveOutputDir(rule);
      const savedPath = await this.saveArtifact(key, outRec.outputPath, destDir, result.outputName, seq);

      if (previousSeq === undefined) rule.processedCount = (rule.processedCount || 0) + 1;
      rule.lastTriggeredAt = Date.now();
      rule.updatedAt = Date.now();
      await this.persist();

      return this.emitActivity({
        ruleId: rule.id,
        ruleName: rule.name,
        sourcePath: absPath,
        fileName,
        outputName: path.basename(savedPath),
        savedPath,
        status: 'done',
        durationMs: result.durationMs,
        sizeDeltaPercent: result.sizeDeltaPercent,
      });
    } catch (err) {
      return this.emitActivity({
        ruleId: rule.id,
        ruleName: rule.name,
        sourcePath: absPath,
        fileName,
        status: 'error',
        error: err instanceof Error ? err.message : '监控转换失败',
      });
    } finally {
      this.inFlightFiles.delete(key);
    }
  }

  async list(): Promise<{ rules: WatchRule[]; activity: WatchActivityEvent[] }> {
    await this.ensureLoaded();
    return {
      rules: this.rules.map((r) => ({ ...r, options: { ...r.options } })),
      activity: [...this.activityLog],
    };
  }

  async create(input: CreateWatchRuleInput): Promise<WatchRule> {
    await this.ensureLoaded();
    if (this.rules.length >= MAX_RULES) {
      throw new WatchRuleValidationError(`监控规则已达上限 (${MAX_RULES})`, 400);
    }
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 64) : '';
    if (!name) throw new WatchRuleValidationError('请填写监控规则名称', 400);

    const rawWatchDir = typeof input.watchDir === 'string' ? input.watchDir.trim() : '';
    if (!rawWatchDir || rawWatchDir.includes('\0')) {
      throw new WatchRuleValidationError('请提供有效的监控文件夹路径', 400);
    }
    const watchDir = path.resolve(rawWatchDir);
    if (!existsSync(watchDir) || !(await fs.stat(watchDir)).isDirectory()) {
      throw new WatchRuleValidationError('指定的监控文件夹不存在或不是目录', 400);
    }

    let outputDir: string | undefined;
    if (typeof input.outputDir === 'string' && input.outputDir.trim()) {
      if (input.outputDir.includes('\0')) {
        throw new WatchRuleValidationError('非法输出目录路径', 400);
      }
      outputDir = path.resolve(input.outputDir.trim());
    }

    let targetFormat = typeof input.targetFormat === 'string' ? input.targetFormat.trim().toLowerCase() : '';
    let options = sanitizeOptions(input.options);
    let namingTemplate = typeof input.namingTemplate === 'string' && input.namingTemplate.trim()
      ? input.namingTemplate.trim().slice(0, 120)
      : undefined;
    let presetId: string | undefined;

    if (typeof input.presetId === 'string' && input.presetId.trim()) {
      const bound = await this.presetStore.get(input.presetId.trim());
      if (!bound) throw new WatchRuleValidationError('绑定的自定义预设不存在', 400);
      presetId = bound.id;
      if (!targetFormat) targetFormat = bound.targetFormat;
      options = { ...bound.options, ...options };
      if (!namingTemplate && bound.namingTemplate) namingTemplate = bound.namingTemplate;
    }

    if (!targetFormat || !FORMAT_BY_ID[targetFormat]?.canOutput) {
      throw new WatchRuleValidationError(`无效的目标输出格式: ${targetFormat || '(空)'}`, 400);
    }

    const filterMode: WatchFilterMode =
      input.filterMode === 'category' || input.filterMode === 'extensions' ? input.filterMode : 'all';
    const categories = Array.isArray(input.categories)
      ? Array.from(new Set(input.categories.filter((c): c is FormatCategory => VALID_CATEGORIES.has(c))))
      : undefined;
    const extensions = normalizeExtensions(input.extensions);

    const now = Date.now();
    const rule: WatchRule = {
      id: `watch-${nanoid(8)}`,
      name,
      watchDir,
      outputDir,
      enabled: input.enabled !== false,
      includeSubdirs: Boolean(input.includeSubdirs),
      filterMode,
      categories: categories && categories.length > 0 ? categories : undefined,
      extensions,
      presetId,
      targetFormat,
      options,
      namingTemplate,
      processedCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    this.rules.unshift(rule);
    await this.persist();
    if (rule.enabled) {
      await this.startRuleWatcher(rule);
    }
    return { ...rule, options: { ...rule.options } };
  }

  async update(id: string, patch: Partial<CreateWatchRuleInput>): Promise<WatchRule> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new WatchRuleValidationError('非法规则 ID', 400);
    }
    await this.ensureLoaded();
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) throw new WatchRuleValidationError('找不到指定的监控规则', 404);
    const cur = this.rules[idx];

    let nextWatchDir = cur.watchDir;
    if (patch.watchDir !== undefined) {
      const trimmed = patch.watchDir.trim();
      if (!trimmed || trimmed.includes('\0')) throw new WatchRuleValidationError('非法监控路径', 400);
      nextWatchDir = path.resolve(trimmed);
      if (!existsSync(nextWatchDir) || !(await fs.stat(nextWatchDir)).isDirectory()) {
        throw new WatchRuleValidationError('监控文件夹不存在', 400);
      }
    }

    const nextTarget =
      patch.targetFormat !== undefined ? patch.targetFormat.trim().toLowerCase() : cur.targetFormat;
    if (!FORMAT_BY_ID[nextTarget]?.canOutput) {
      throw new WatchRuleValidationError(`无效的目标格式: ${nextTarget}`, 400);
    }

    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 64) : cur.name;
    if (!nextName) throw new WatchRuleValidationError('规则名称不能为空', 400);

    const updated: WatchRule = {
      ...cur,
      name: nextName,
      watchDir: nextWatchDir,
      outputDir:
        patch.outputDir !== undefined
          ? patch.outputDir.trim()
            ? path.resolve(patch.outputDir.trim())
            : undefined
          : cur.outputDir,
      enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled,
      includeSubdirs:
        typeof patch.includeSubdirs === 'boolean' ? patch.includeSubdirs : cur.includeSubdirs,
      filterMode:
        patch.filterMode === 'all' || patch.filterMode === 'category' || patch.filterMode === 'extensions'
          ? patch.filterMode
          : cur.filterMode,
      categories:
        patch.categories !== undefined
          ? patch.categories.filter((c): c is FormatCategory => VALID_CATEGORIES.has(c))
          : cur.categories,
      extensions: patch.extensions !== undefined ? normalizeExtensions(patch.extensions) : cur.extensions,
      presetId: patch.presetId !== undefined ? patch.presetId || undefined : cur.presetId,
      targetFormat: nextTarget,
      options: patch.options !== undefined ? sanitizeOptions(patch.options) : cur.options,
      namingTemplate:
        patch.namingTemplate !== undefined
          ? patch.namingTemplate.trim().slice(0, 120) || undefined
          : cur.namingTemplate,
      updatedAt: Date.now(),
    };

    this.rules[idx] = updated;
    await this.persist();
    if (updated.enabled) {
      await this.startRuleWatcher(updated);
    } else {
      this.stopRuleWatcher(updated.id);
    }
    return { ...updated, options: { ...updated.options } };
  }

  async delete(id: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new WatchRuleValidationError('非法规则 ID', 400);
    }
    await this.ensureLoaded();
    const idx = this.rules.findIndex((r) => r.id === id);
    if (idx < 0) return false;
    this.stopRuleWatcher(id);
    this.rules.splice(idx, 1);
    await this.persist();
    return true;
  }

  async scanRuleNow(id: string): Promise<WatchActivityEvent[]> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new WatchRuleValidationError('非法规则 ID', 400);
    }
    await this.ensureLoaded();
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) throw new WatchRuleValidationError('找不到指定的监控规则', 404);
    const files = await this.collectFilesInDir(rule.watchDir, rule);
    const events: WatchActivityEvent[] = [];
    for (const f of files) {
      const ev = await this.processFileForRule(rule.id, f, true);
      if (ev) events.push(ev);
    }
    return events;
  }

  dispose(): void {
    this.disposed = true;
    for (const id of Array.from(this.watchers.keys())) {
      this.stopRuleWatcher(id);
    }
    for (const id of Array.from(this.pollTimers.keys())) {
      this.stopRuleWatcher(id);
    }
    this.events.removeAllListeners();
  }
}

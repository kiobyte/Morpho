import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync, watch as fsWatch, type FSWatcher } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type {
  ConversionOptions,
  FormatCategory,
  WatchActivityEvent,
  WatchFilterMode,
  WatchRule,
  WatchRuleState,
} from '../../shared/types.js';
import { CONVERSION_MAP, FORMAT_BY_ID, FORMAT_REGISTRY, getCategoryForFormat } from '../registry/formats.js';
import { sniffFileFormat } from '../registry/fileSniffer.js';
import type { ConversionManager } from './router.js';
import type { PresetStore } from './presetStore.js';
import { copyWithoutOverwrite, JsonListFile } from './safeFiles.js';

const CATEGORY_NAMES: Record<FormatCategory, string> = {
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  data: '数据',
  archive: '压缩包',
  code: '代码',
};
const VALID_CATEGORIES = new Set(Object.keys(CATEGORY_NAMES) as FormatCategory[]);

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_RULES = 30;
const MAX_ACTIVITY = 120;
const MAX_REMEMBERED_OUTPUTS = 5000;
const POLL_INTERVAL_MS = 2500;
/** Conversions are CPU bound: more of them than cores only makes every single one slower. */
const MAX_PARALLEL_CONVERSIONS = Math.max(1, Math.min(8, os.availableParallelism()));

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

/** What Mutabo last wrote for a source file, so that a newer version of the source replaces it. */
interface PreviousOutput extends FileFingerprint {
  savedPath: string;
  outputName: string;
  seq: number;
}

/** A file written by a watch rule, and every rule that contributed to it. Survives restarts. */
interface ProducedFile extends FileFingerprint {
  ruleIds: string[];
}

interface HandledFile {
  fingerprint: string; // "size:mtimeMs"
  output?: PreviousOutput;
  /** Made by this rule, directly or through others. Only the latest results are in `producedFiles`, this stays. */
  own?: boolean;
}

/** The files a rule has dealt with. Survives restarts, so that files added while Mutabo was closed are noticed. */
interface RuleMemory {
  watchDir: string;
  includeSubdirs: boolean;
  outputDir: string;
  /** False after the rule was paused: what arrived since then counts as existing, not as new. */
  current: boolean;
  /** Read back from disk and not compared with the folder yet. */
  restored?: boolean;
  files: Map<string, HandledFile>;
}

interface StoredRuleMemory extends Omit<RuleMemory, 'files' | 'restored'> {
  ruleId: string;
  files: Array<[relativePath: string, fingerprint: string, output?: PreviousOutput | null, own?: boolean]>;
}

const fingerprintOf = (file: FileFingerprint): string => `${file.size}:${Math.floor(file.mtimeMs)}`;

/** What a rule does right now; for preset-bound rules this follows the preset. */
interface RuleAction {
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function pathKey(p: string): string {
  const resolved = path.resolve(p);
  return process.platform === 'win32' || process.platform === 'darwin' ? resolved.toLowerCase() : resolved;
}

function isStrictlyInside(child: string, parent: string): boolean {
  const rel = path.relative(pathKey(parent), pathKey(child));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function isDirectory(dir: string): Promise<boolean> {
  return fs.stat(dir).then((st) => st.isDirectory(), () => false);
}

class Semaphore {
  private waiting: Array<() => void> = [];
  constructor(private free: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.free > 0) this.free--;
    else await new Promise<void>((resolve) => this.waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.free++;
    }
  }
}

export class WatchFolderManager {
  readonly events = new EventEmitter();

  private rules: WatchRule[] = [];
  private loaded = false;
  private watchers = new Map<string, FSWatcher>();
  private pollTimers = new Map<string, NodeJS.Timeout>();
  private pendingDebounce = new Map<string, NodeJS.Timeout>();
  private inFlightFiles = new Set<string>();
  private memories = new Map<string, RuleMemory>(); // ruleId -> files dealt with so far
  private sequenceCounters = new Map<string, number>(); // ruleId -> last handed out {seq}
  private producedFiles = new Map<string, ProducedFile>(); // pathKey -> which rules wrote it
  private seededRules = new Set<string>(); // rules whose memory has been compared with the folder
  private unavailableRules = new Set<string>(); // enabled rules whose folder is currently missing
  private pollingRules = new Set<string>();
  private readonly conversionSlots = new Semaphore(MAX_PARALLEL_CONVERSIONS);
  private activityLog: WatchActivityEvent[] = [];
  private producedSaveTimer: NodeJS.Timeout | null = null;
  private memorySaveTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private readonly rulesFile: JsonListFile;
  private readonly producedStore: JsonListFile;
  private readonly memoryStore: JsonListFile;

  constructor(
    userDataDir: string,
    private readonly conversionManager: ConversionManager,
    private readonly presetStore: PresetStore
  ) {
    this.rulesFile = new JsonListFile(path.resolve(userDataDir, 'watch-rules.json'), '监控规则文件');
    this.producedStore = new JsonListFile(path.resolve(userDataDir, 'watch-outputs.json'));
    this.memoryStore = new JsonListFile(path.resolve(userDataDir, 'watch-files.json'));
    this.events.setMaxListeners(100);
  }

  get filePath(): string {
    return this.rulesFile.filePath;
  }

  /** What happened to a damaged rules file, for the user to know. */
  get notice(): string | undefined {
    return this.rulesFile.notice;
  }

  hasEnabledRules(): boolean {
    return this.rules.some((r) => r.enabled);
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
    const stored = await this.rulesFile.load();
    const valid = stored.filter((r): r is WatchRule => {
      const { id, watchDir } = (r ?? {}) as Partial<WatchRule>;
      return typeof id === 'string' && typeof watchDir === 'string';
    });
    if (valid.length < stored.length) await this.rulesFile.setAside(`里有 ${stored.length - valid.length} 条无法识别`);
    const rules = valid.map((r) => {
      // Rules saved up to v2.0.1 hold a frozen copy of their preset, which would hide later edits of the preset
      if (!r.presetId || r.followsPreset) return r;
      return { ...r, followsPreset: true, options: {}, namingTemplate: undefined };
    });
    for (const entry of await this.producedStore.load()) {
      const [key, file] = (Array.isArray(entry) ? entry : []) as Partial<[string, ProducedFile]>;
      if (typeof key === 'string' && Array.isArray(file?.ruleIds)) this.producedFiles.set(key, file);
    }
    for (const entry of (await this.memoryStore.load()) as Array<StoredRuleMemory | null>) {
      if (!entry || typeof entry.watchDir !== 'string' || !Array.isArray(entry.files)) continue;
      const { ruleId, files, ...rest } = entry;
      this.memories.set(ruleId, {
        ...rest,
        restored: true,
        files: new Map(
          files.map(([rel, fingerprint, output, own]) => [path.resolve(entry.watchDir, rel), { fingerprint, output: output ?? undefined, own }])
        ),
      });
    }
    // Up to 2.2.0 the folder for the results had another name. The rule keeps it: under a new one, the results in the old
    // folder would look like files to convert
    this.rules = rules.map((r) => {
      const before = path.resolve(r.watchDir, 'Morpho Output');
      return !r.outputDir && this.memories.get(r.id)?.outputDir === before ? { ...r, outputDir: before } : r;
    });
    return this.rules;
  }

  private persist(): Promise<void> {
    return this.rulesFile.save(this.rules);
  }

  /** Files still being worked on lose their fingerprint: if Mutabo closes before they are done, they are new next time. */
  private storedMemories(): StoredRuleMemory[] {
    return this.rules.flatMap((rule) => {
      const memory = this.memories.get(rule.id);
      if (!memory) return [];
      const { files, restored: _restored, ...rest } = memory;
      const stored: StoredRuleMemory['files'] = [];
      for (const [absPath, file] of files) {
        const fingerprint = this.inFlightFiles.has(`${rule.id}::${absPath}`) ? '' : file.fingerprint;
        const relativePath = path.relative(memory.watchDir, absPath);
        if (file.own) stored.push([relativePath, fingerprint, file.output ?? null, true]);
        else stored.push(file.output ? [relativePath, fingerprint, file.output] : [relativePath, fingerprint]);
      }
      return [{ ruleId: rule.id, ...rest, files: stored }];
    });
  }

  private saveMemoriesSoon(): void {
    if (this.disposed || this.memorySaveTimer) return;
    let fileCount = 0;
    for (const memory of this.memories.values()) fileCount += memory.files.size;
    this.memorySaveTimer = setTimeout(() => {
      this.memorySaveTimer = null;
      void this.memoryStore.save(this.storedMemories()).catch(() => {});
    }, Math.min(30_000, 1000 + fileCount / 2)); // huge folders are written less often
    this.memorySaveTimer.unref?.();
  }

  private handledFile(ruleId: string, absPath: string): HandledFile | undefined {
    return this.memories.get(ruleId)?.files.get(absPath);
  }

  private markHandled(rule: WatchRule, absPath: string, fingerprint: string, own = false): void {
    let memory = this.memories.get(rule.id);
    if (!memory) {
      memory = this.newMemory(rule);
      memory.current = false; // "scan existing" on a paused rule
      this.memories.set(rule.id, memory);
    }
    memory.files.set(absPath, { fingerprint, output: memory.files.get(absPath)?.output, own });
    this.saveMemoriesSoon();
  }

  private newMemory(rule: WatchRule): RuleMemory {
    return {
      watchDir: path.resolve(rule.watchDir),
      includeSubdirs: rule.includeSubdirs,
      outputDir: this.getEffectiveOutputDir(rule),
      current: true,
      files: new Map(),
    };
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

  /** Rules that led to this very file; empty when the user put it there or has replaced it since. */
  private producersOf(absPath: string, fingerprint: FileFingerprint): string[] {
    const produced = this.producedFiles.get(pathKey(absPath));
    return produced && sameFingerprint(produced, fingerprint) ? produced.ruleIds : [];
  }

  /** Whether the rule made this very file itself, directly or through other rules. */
  private isOwnResult(ruleId: string, absPath: string, file: FileFingerprint): boolean {
    const handled = this.handledFile(ruleId, absPath);
    if (handled?.own && handled.fingerprint === fingerprintOf(file)) return true;
    return this.producersOf(absPath, file).includes(ruleId);
  }

  private rememberProducedFile(absPath: string, fingerprint: FileFingerprint, ruleIds: string[]): void {
    const key = pathKey(absPath);
    this.producedFiles.delete(key); // re-insert so that the oldest entries come first
    this.producedFiles.set(key, { size: fingerprint.size, mtimeMs: fingerprint.mtimeMs, ruleIds });
    for (const oldest of this.producedFiles.keys()) {
      if (this.producedFiles.size <= MAX_REMEMBERED_OUTPUTS) break;
      this.producedFiles.delete(oldest);
    }
    this.producedSaveTimer ??= setTimeout(() => {
      this.producedSaveTimer = null;
      void this.producedStore.save([...this.producedFiles]).catch(() => {});
    }, 500);
    this.producedSaveTimer.unref?.();
  }

  outputFolders(): string[] {
    return this.rules.map((rule) => this.getEffectiveOutputDir(rule));
  }

  private getEffectiveOutputDir(rule: WatchRule): string {
    if (rule.outputDir && rule.outputDir.trim()) {
      return path.resolve(rule.outputDir.trim());
    }
    return path.resolve(rule.watchDir, 'Mutabo Output');
  }

  /**
   * Whether the path belongs to a dedicated output folder below the watched one. When results go straight into the
   * watched folder (or one above it) nothing is excluded here; results are then recognised file by file.
   */
  private isInsideOutputDir(absFilePath: string, rule: WatchRule): boolean {
    const outRoot = this.getEffectiveOutputDir(rule);
    if (!isStrictlyInside(outRoot, rule.watchDir)) return false;
    return pathKey(absFilePath) === pathKey(outRoot) || isStrictlyInside(absFilePath, outRoot);
  }

  /** Null when the rule is bound to a preset that no longer exists. */
  private async resolveAction(rule: WatchRule): Promise<RuleAction | null> {
    if (!rule.presetId) {
      return { targetFormat: rule.targetFormat, options: rule.options ?? {}, namingTemplate: rule.namingTemplate };
    }
    const preset = await this.presetStore.get(rule.presetId);
    if (!preset) return null;
    return {
      targetFormat: preset.targetFormat,
      options: { ...preset.options, ...rule.options },
      namingTemplate: rule.namingTemplate || preset.namingTemplate,
    };
  }

  /** The rule as shown to clients: current preset values and whether it is actually able to work. */
  private async describe(rule: WatchRule): Promise<WatchRule> {
    const action = await this.resolveAction(rule);
    const state: WatchRuleState = !rule.enabled
      ? 'paused'
      : !action
        ? 'preset-missing'
        : this.unavailableRules.has(rule.id)
          ? 'folder-missing'
          : 'watching';
    return { ...rule, options: { ...rule.options }, ...(action ?? {}), state };
  }

  /** Would a file written by `from` be picked up and converted by `to`? */
  private feeds(from: WatchRule, fromTarget: string, to: WatchRule, toTarget: string): boolean {
    const out = this.getEffectiveOutputDir(from);
    const visible =
      pathKey(out) === pathKey(to.watchDir) ||
      (to.includeSubdirs && isStrictlyInside(out, to.watchDir) && !this.isInsideOutputDir(out, to)) ||
      (from.includeSubdirs && isStrictlyInside(to.watchDir, out)); // subfolders are recreated below the output folder
    if (!visible || !CONVERSION_MAP[fromTarget]?.includes(toTarget)) return false;
    if (to.filterMode === 'category' && to.categories?.length) {
      return to.categories.includes(getCategoryForFormat(fromTarget));
    }
    if (to.filterMode === 'extensions' && to.extensions?.length) {
      const ext = FORMAT_BY_ID[fromTarget]?.ext.replace(/^\./, '').toLowerCase();
      return to.extensions.some((e) => e === fromTarget || e === ext);
    }
    return true;
  }

  /** Refuses a rule whose filter only lets files through that can never become the target format. */
  private async assertCanConvert(rule: WatchRule): Promise<void> {
    if (!rule.enabled) return;
    const target = (await this.resolveAction(rule))?.targetFormat ?? rule.targetFormat;
    const reaches = (format: string) => CONVERSION_MAP[format]?.includes(target);
    let filter: string;
    if (rule.filterMode === 'category' && rule.categories?.length) {
      const { categories } = rule;
      if (FORMAT_REGISTRY.some((f) => f.canInput && categories.includes(f.category) && reaches(f.id))) return;
      filter = `「${categories.map((c) => CATEGORY_NAMES[c]).join('、')}」类的文件`;
    } else if (rule.filterMode === 'extensions' && rule.extensions?.length) {
      const possible = rule.extensions.some((ext) => {
        const known = FORMAT_REGISTRY.filter((f) => f.canInput && (f.id === ext || f.ext === ext || f.aliases?.includes(ext)));
        return known.length === 0 || known.some((f) => reaches(f.id)); // unknown extensions are recognized by content
      });
      if (possible) return;
      filter = `${rule.extensions.map((e) => `.${e}`).join('、')} 文件`;
    } else {
      return;
    }
    throw new WatchRuleValidationError(`${filter}不能转换成 ${FORMAT_BY_ID[target].label}，这条规则不会有任何结果。请换一个目标格式或筛选条件`, 400);
  }

  /** Refuses a rule that would keep converting the results of other rules in circles (A -> B -> A). */
  private async assertNoLoop(candidate: WatchRule): Promise<void> {
    if (!candidate.enabled) return;
    const nodes = [candidate, ...this.rules.filter((r) => r.enabled && r.id !== candidate.id)];
    const targets = new Map<string, string>();
    for (const rule of nodes) targets.set(rule.id, (await this.resolveAction(rule))?.targetFormat ?? rule.targetFormat);

    const visited = new Set<string>();
    const walk = (rule: WatchRule, trail: WatchRule[]): WatchRule[] | null => {
      for (const next of nodes) {
        if (next.id === rule.id || !this.feeds(rule, targets.get(rule.id)!, next, targets.get(next.id)!)) continue;
        if (next.id === candidate.id) return trail;
        if (visited.has(next.id)) continue;
        visited.add(next.id);
        const loop = walk(next, [...trail, next]);
        if (loop) return loop;
      }
      return null;
    };
    const loop = walk(candidate, [candidate]);
    if (loop) {
      const names = [...loop, candidate].map((r) => `「${r.name}」`).join(' → ');
      throw new WatchRuleValidationError(`这条规则会和已启用的规则互相触发，无限循环转换：${names}。请更换输出目录或目标格式`, 409);
    }
  }

  private closeNativeWatcher(ruleId: string): void {
    const w = this.watchers.get(ruleId);
    if (!w) return;
    try {
      w.close();
    } catch {}
    this.watchers.delete(ruleId);
  }

  private stopRuleWatcher(ruleId: string): void {
    this.closeNativeWatcher(ruleId);
    this.unavailableRules.delete(ruleId);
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
    this.seededRules.delete(rule.id);
    if (this.disposed || !rule.enabled) return;
    await this.pollRule(rule.id);
    if (this.disposed) return;

    // Lightweight poll safety net: network shares, atomic renames, subfolders, and folders that come and go
    const poll = setInterval(() => void this.pollRule(rule.id), POLL_INTERVAL_MS);
    poll.unref?.();
    this.pollTimers.set(rule.id, poll);
  }

  private async pollRule(ruleId: string): Promise<void> {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (this.disposed || !rule?.enabled || this.pollingRules.has(ruleId)) return; // a dead network share can take long
    this.pollingRules.add(ruleId);
    try {
      const folderEvent = { ruleId, ruleName: rule.name, sourcePath: rule.watchDir, fileName: path.basename(rule.watchDir) || rule.watchDir };
      if (!(await isDirectory(rule.watchDir))) {
        this.closeNativeWatcher(ruleId);
        if (!this.unavailableRules.has(ruleId)) {
          this.unavailableRules.add(ruleId);
          this.emitActivity({ ...folderEvent, status: 'error', error: '监控目录不可用（被移走或磁盘未连接），恢复后会自动继续' });
        }
        return;
      }
      // Only NEW arrivals are converted: whatever is there the first time the folder is seen counts as existing.
      // Files that came while Mutabo was closed are new as well
      if (!this.seededRules.has(ruleId)) {
        const missed = await this.compareWithMemory(rule);
        this.seededRules.add(ruleId);
        if (missed > 0) {
          this.emitActivity({ ...folderEvent, status: 'detected', error: `Mutabo 关闭期间有 ${missed} 个新文件，开始处理` });
        }
      }
      if (this.disposed || !this.rules.includes(rule) || !rule.enabled) return;
      if (this.unavailableRules.delete(ruleId)) {
        this.emitActivity({ ...folderEvent, status: 'detected', error: '监控目录已恢复，继续监控' });
      }
      this.openNativeWatcher(rule);
      await this.pollDirectoryForNewFiles(rule);
    } catch {
      // Next poll tries again
    } finally {
      this.pollingRules.delete(ruleId);
    }
  }

  private openNativeWatcher(rule: WatchRule): void {
    if (this.watchers.has(rule.id)) return;
    try {
      const watcher = fsWatch(rule.watchDir, { persistent: false }, (_eventType, filename) => {
        if (!filename || this.disposed) return;
        this.scheduleCandidate(rule.id, path.resolve(rule.watchDir, String(filename)));
      });
      watcher.on('error', () => this.closeNativeWatcher(rule.id));
      this.watchers.set(rule.id, watcher);
    } catch {
      // Polling handles filesystems where native fs.watch is unavailable
    }
  }

  /** All files the rule can see; `complete` is false when some folder could not be read. */
  private async collectFiles(rule: WatchRule): Promise<{ files: string[]; complete: boolean }> {
    const files: string[] = [];
    let complete = true;
    const pending = [path.resolve(rule.watchDir)]; // symbolic links are not followed, so this always ends
    for (let dir = pending.pop(); dir !== undefined; dir = pending.pop()) {
      const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => {
        complete = false;
        return [];
      });
      for (const ent of entries) {
        if (isPartialFileName(ent.name)) continue;
        const full = path.join(dir, ent.name);
        if (this.isInsideOutputDir(full, rule)) continue;
        if (ent.isFile()) files.push(full);
        else if (ent.isDirectory() && rule.includeSubdirs) pending.push(full);
      }
    }
    return { files, complete };
  }

  /** Brings the memory in line with the folder. Returns how many files were added while Mutabo was closed. */
  private async compareWithMemory(rule: WatchRule): Promise<number> {
    const { files, complete } = await this.collectFiles(rule);
    const previous = this.memories.get(rule.id);
    const fresh = this.newMemory(rule);
    const resumes =
      previous?.current === true &&
      pathKey(previous.watchDir) === pathKey(fresh.watchDir) &&
      pathKey(previous.outputDir) === pathKey(fresh.outputDir) &&
      previous.includeSubdirs === fresh.includeSubdirs;

    let added = 0;
    for (const absPath of files) {
      const known = previous?.files.get(absPath);
      if (resumes && !previous.restored) {
        if (known) fresh.files.set(absPath, known);
        continue;
      }
      const st = await fs.stat(absPath).catch(() => null);
      if (!st) continue;
      const fingerprint = fingerprintOf(st);
      if (!resumes) {
        fresh.files.set(absPath, { fingerprint, output: known?.output, own: this.isOwnResult(rule.id, absPath, st) });
      } else {
        if (known) fresh.files.set(absPath, known);
        const isNew = known?.fingerprint !== fingerprint && st.size > 0 && !this.isOwnResult(rule.id, absPath, st);
        if (isNew) added++;
      }
    }
    if (resumes && !complete) {
      // Part of the folder is unreadable right now; its files must not look new once it is back
      for (const [absPath, file] of previous.files) if (!fresh.files.has(absPath)) fresh.files.set(absPath, file);
    }
    this.memories.set(rule.id, fresh);
    this.saveMemoriesSoon();
    return added;
  }

  private async pollDirectoryForNewFiles(rule: WatchRule): Promise<void> {
    const { files } = await this.collectFiles(rule);
    for (const absPath of files) {
      try {
        const st = await fs.stat(absPath);
        if (!st.isFile() || st.size === 0) continue;
        if (this.handledFile(rule.id, absPath)?.fingerprint === fingerprintOf(st)) continue;
        if (this.inFlightFiles.has(`${rule.id}::${absPath}`)) continue;
        if (this.isOwnResult(rule.id, absPath, st)) {
          this.markHandled(rule, absPath, fingerprintOf(st), true);
          continue;
        }
        this.scheduleCandidate(rule.id, absPath);
      } catch {}
    }
  }

  private scheduleCandidate(ruleId: string, absPath: string): void {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || !rule.enabled || this.disposed) return;
    if (isPartialFileName(path.basename(absPath))) return;
    if (this.isInsideOutputDir(absPath, rule)) return;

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
    rule: WatchRule,
    absPath: string,
    artifactPath: string,
    destDir: string,
    outputName: string,
    seq: number,
    ruleIds: string[]
  ): Promise<string> {
    const handled = this.handledFile(rule.id, absPath);
    const previous = handled?.output;
    let savedPath: string | null = null;
    if (previous && previous.outputName === outputName && path.dirname(previous.savedPath) === path.resolve(destDir)) {
      const st = await fs.stat(previous.savedPath).catch(() => null);
      if (st && sameFingerprint(previous, st)) {
        await fs.copyFile(artifactPath, previous.savedPath);
        savedPath = previous.savedPath;
      }
    }
    savedPath ??= await copyWithoutOverwrite(artifactPath, destDir, outputName);
    const { size, mtimeMs } = await fs.stat(savedPath);
    if (handled) handled.output = { savedPath, outputName, seq, size, mtimeMs };
    this.saveMemoriesSoon();
    this.rememberProducedFile(savedPath, { size, mtimeMs }, ruleIds);
    return savedPath;
  }

  private async processFileForRule(ruleId: string, absPath: string, forceScan = false): Promise<WatchActivityEvent | null> {
    let rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || this.disposed) return null;
    if (!forceScan && !rule.enabled) return null;
    if (this.isInsideOutputDir(absPath, rule)) return null;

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

      const fingerprint = fingerprintOf(stable);
      if (this.isOwnResult(rule.id, absPath, stable)) {
        this.markHandled(rule, absPath, fingerprint, true);
        return null;
      }
      if (!forceScan && this.handledFile(rule.id, absPath)?.fingerprint === fingerprint) return null;
      this.markHandled(rule, absPath, fingerprint);
      const producers = this.producersOf(absPath, stable);
      return await this.conversionSlots.run(() => this.convertForRule(rule!, absPath, fileName, stable, producers));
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
      this.saveMemoriesSoon();
    }
  }

  private async convertForRule(
    rule: WatchRule,
    absPath: string,
    fileName: string,
    stable: FileFingerprint,
    producers: string[]
  ): Promise<WatchActivityEvent | null> {
    if (this.disposed) return null;
    const action = await this.resolveAction(rule);
    if (!action) throw new Error('绑定的预设已被删除，请重新建立这条规则');
    const { targetFormat } = action;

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

    const previousSeq = this.handledFile(rule.id, absPath)?.output?.seq;
    const seq = previousSeq ?? this.nextSequence(rule);
    let jobId: string | undefined;
    try {
      const result = await this.conversionManager.runConversion(upload.id, targetFormat, {
        ...action.options,
        ...(action.namingTemplate ? { namingTemplate: action.namingTemplate } : {}),
        batchSeq: seq,
      });
      jobId = result.jobId;
      const outRec = this.conversionManager.outputs.get(jobId);
      if (!outRec) throw new Error('找不到转换产物');
      if (this.disposed) return null; // the file counts as new when Mutabo starts again

      // The writer resumed while we were converting: drop this artifact, polling picks the file up again
      const after = await fs.stat(absPath).catch(() => null);
      if (after && !sameFingerprint(stable, after)) {
        const handled = this.handledFile(rule.id, absPath);
        if (handled) handled.fingerprint = '';
        return this.emitActivity({
          ruleId: rule.id,
          ruleName: rule.name,
          sourcePath: absPath,
          fileName,
          status: 'skipped',
          error: '转换期间源文件仍在写入，本次结果已丢弃，写完后会重新处理',
        });
      }

      // Files from subfolders keep their place, so equal names in different folders do not mix
      const destDir = path.join(this.getEffectiveOutputDir(rule), path.relative(path.resolve(rule.watchDir), path.dirname(absPath)));
      const savedPath = await this.saveArtifact(rule, absPath, outRec.outputPath, destDir, result.outputName, seq, [...producers, rule.id]);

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
    } finally {
      await this.conversionManager.release(upload.id, jobId);
    }
  }

  async list(): Promise<{ rules: WatchRule[]; activity: WatchActivityEvent[] }> {
    await this.ensureLoaded();
    return {
      rules: await Promise.all(this.rules.map((r) => this.describe(r))),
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
      if (!targetFormat || targetFormat === bound.targetFormat) {
        presetId = bound.id;
        targetFormat = bound.targetFormat;
      } else {
        // An explicit other format means the preset only serves as a starting point
        options = { ...bound.options, ...options };
        namingTemplate ??= bound.namingTemplate;
      }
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
      followsPreset: presetId ? true : undefined,
      targetFormat,
      options,
      namingTemplate,
      processedCount: 0,
      createdAt: now,
      updatedAt: now,
    };

    await this.assertCanConvert({ ...rule, enabled: true });
    await this.assertNoLoop(rule);
    this.rules.unshift(rule);
    await this.persist();
    if (rule.enabled) {
      await this.startRuleWatcher(rule);
    }
    return this.describe(rule);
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

    // Choosing another format by hand detaches the rule from its preset but keeps the preset's settings
    let base = cur;
    if (cur.presetId && patch.presetId === undefined && patch.targetFormat !== undefined) {
      const action = await this.resolveAction(cur);
      if (nextTarget !== action?.targetFormat) {
        base = { ...cur, ...(action ?? {}), presetId: undefined, followsPreset: undefined };
      }
    }
    if (patch.presetId && !(await this.presetStore.get(patch.presetId))) {
      throw new WatchRuleValidationError('绑定的自定义预设不存在', 400);
    }
    const nextPresetId = patch.presetId !== undefined ? patch.presetId || undefined : base.presetId;

    const updated: WatchRule = {
      ...base,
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
      presetId: nextPresetId,
      followsPreset: nextPresetId ? true : undefined,
      targetFormat: nextTarget,
      options: patch.options !== undefined ? sanitizeOptions(patch.options) : base.options,
      namingTemplate:
        patch.namingTemplate !== undefined
          ? patch.namingTemplate.trim().slice(0, 120) || undefined
          : base.namingTemplate,
      updatedAt: Date.now(),
    };

    if (updated.presetId) {
      // Clients send back what they were shown; only values that differ from the preset are real overrides
      const preset = await this.presetStore.get(updated.presetId);
      const presetOptions = (preset?.options ?? {}) as Record<string, unknown>;
      updated.options = Object.fromEntries(
        Object.entries(updated.options).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(presetOptions[k]))
      );
      if (updated.namingTemplate === preset?.namingTemplate) updated.namingTemplate = undefined;
      if (preset) updated.targetFormat = preset.targetFormat;
    }
    await this.assertCanConvert(updated);
    await this.assertNoLoop(updated);
    this.rules[idx] = updated;
    await this.persist();
    if (updated.enabled) {
      await this.startRuleWatcher(updated);
    } else {
      this.stopRuleWatcher(updated.id);
      const memory = this.memories.get(updated.id);
      if (memory) memory.current = false;
      this.saveMemoriesSoon();
    }
    return this.describe(updated);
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
    this.memories.delete(id);
    this.saveMemoriesSoon();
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
    if (!(await isDirectory(rule.watchDir))) {
      throw new WatchRuleValidationError('监控目录不可用（被移走或磁盘未连接）', 409);
    }
    const { files } = await this.collectFiles(rule);
    const events = await Promise.all(files.map((f) => this.processFileForRule(rule.id, f, true)));
    return events.filter((ev) => ev !== null);
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of [this.producedSaveTimer, this.memorySaveTimer]) if (timer) clearTimeout(timer);
    if (this.producedSaveTimer) this.producedStore.saveSync([...this.producedFiles]);
    if (this.memories.size > 0) this.memoryStore.saveSync(this.storedMemories());
    for (const id of Array.from(this.watchers.keys())) {
      this.stopRuleWatcher(id);
    }
    for (const id of Array.from(this.pollTimers.keys())) {
      this.stopRuleWatcher(id);
    }
    this.events.removeAllListeners();
  }
}

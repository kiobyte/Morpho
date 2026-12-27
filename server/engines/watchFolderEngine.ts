import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync, watch as fsWatch, type FSWatcher, type Stats } from 'node:fs';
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
import { withActivity } from '../../shared/watchActivity.js';
import { formatOutputFilename } from '../../shared/namingTemplate.js';
import { CONVERSION_MAP, FORMAT_BY_ID, FORMAT_REGISTRY, getCategoryForFormat } from '../registry/formats.js';
import { sniffFileFormat } from '../registry/fileSniffer.js';
import type { ConversionManager } from './router.js';
import type { PresetStore } from './presetStore.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { MissingToolError } from './missingTool.js';
import { copyWithoutOverwrite, JsonListFile, LineFile, moveWithoutOverwrite, renameWhenFree, replaceWithCopy } from './safeFiles.js';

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
/** Files that are gone, for each rule. */
const MAX_GONE = 5000;
const POLL_INTERVAL_MS = 2500;
/** Files found unchanged before are checked again in turns: about this many per round of polls, whatever the number of rules. */
const RECHECKS_PER_POLL = 1000;
/** Ends the turn early where every call is slow, as on a network share. */
const RECHECK_TIME_MS = 1000;
/** The whole app shares four threads for files: folders that do not answer must leave one of them free. */
const MAX_FOLDER_CALLS = 3;
/** Fewer than MAX_FOLDER_CALLS, so that one dead folder, or one dead share with many rules, cannot hold up the others. */
const CALLS_PER_FOLDER = 2;
/** How long an edited rule waits for the poll that was under way with its old settings. */
const OUTDATED_POLL_WAIT_MS = 5000;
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
  /(^\.|^~\$|\.(tmp|temp|part|partial|crdownload|crswap|download|downloading|opdownload|fdmdownload|aria2|xltd|td|filepart|ytdl|!ut|!qb|bc!|jc!)$)/i;
/** Folders of Windows on every drive; the first one holds what has been deleted. */
const SYSTEM_FOLDERS = /^(\$recycle\.bin|system volume information)$/i;

function isPartialFileName(name: string): boolean {
  return PARTIAL_FILE_PATTERN.test(name);
}

/**
 * What stands in the way of a conversion and may be gone later, in the user's words. Null when it is the file itself that
 * cannot be converted: trying again would not help.
 */
function obstacleIn(err: unknown): string | null {
  const { code, message } = err as NodeJS.ErrnoException;
  if (err instanceof MissingToolError || err instanceof MissingPresetError) return message;
  if (code === 'ENOSPC' || code === 'EDQUOT' || /ENOSPC|no space left on device/i.test(message)) return '磁盘满了。腾出空间以后会自动再试';
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS' || code === 'EBUSY') return '没有权限，或者文件正被别的程序打开。处理好以后会自动再试';
  if (/^(ENOENT|ENOTDIR|EEXIST|EIO|ENXIO|ENODEV|ESTALE|ETIMEDOUT|EHOSTDOWN|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EMFILE|ENFILE|UNKNOWN)$/.test(code ?? '')) {
    return '读不到文件，或者打不开放结果的文件夹。恢复以后会自动再试';
  }
  return null;
}

/** The waits between tries get longer: a full disk may stay full for days. */
const RETRY_WAITS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000];

interface Retry {
  tries: number;
  /** performance.now() */
  notBefore: number;
  fingerprint: string;
  identity?: string;
  reason: string;
}

class MissingPresetError extends Error {}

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

/**
 * Stays the same when a file is renamed, moved within its disk or written to; a copy gets another one. The number of a
 * deleted file is given out again, hence the time of creation. Undefined where the disk does not keep that.
 */
const identityOf = (st: Stats): string | undefined => (st.ino && st.birthtimeMs ? `${st.ino}:${st.birthtimeMs}` : undefined);

/** A file as it was found on the disk. */
interface FoundFile extends FileFingerprint {
  identity?: string;
}

const foundFrom = (st: Stats): FoundFile => ({ size: st.size, mtimeMs: st.mtimeMs, identity: identityOf(st) });

const sameIdentityIfKnown = (a: { identity?: string }, b: FoundFile): boolean => !a.identity || !b.identity || a.identity === b.identity;
const sameFingerprint = (a: FoundFile, b: FoundFile): boolean => a.size === b.size && a.mtimeMs === b.mtimeMs && sameIdentityIfKnown(a, b);

interface OutputFingerprint extends FoundFile {
  ctimeMs?: number;
}

const outputFrom = (st: Stats): OutputFingerprint => ({ ...foundFrom(st), ctimeMs: st.ctimeMs });

/** A legacy record with no file identity cannot authorize replacing or moving a user's file. */
async function stillOurOutput(output: PreviousOutput): Promise<boolean> {
  if (!output.identity) return false;
  const st = await fs.lstat(output.savedPath).catch(() => null);
  return !!st?.isFile() && output.identity === identityOf(st) && output.ctimeMs === st.ctimeMs && output.size === st.size && output.mtimeMs === st.mtimeMs;
}

/** What Mutabo last wrote for a source file, so that a newer version of the source replaces it. */
interface PreviousOutput extends OutputFingerprint {
  savedPath: string;
  outputName: string;
  seq: number;
}

/** A file written by a watch rule, and every rule that contributed to it. Survives restarts. */
interface ProducedFile extends OutputFingerprint {
  ruleIds: string[];
  /** What it was made from. This list is written at once, the memory of a rule only now and then. */
  source?: { path: string; fingerprint: string; identity?: string; outputName: string; savedPath: string; seq: number };
}

interface HandledFile {
  fingerprint: string; // "size:mtimeMs"
  output?: PreviousOutput;
  /** Made by this rule, directly or through others. Only the latest results are in `producedFiles`, this stays. */
  own?: boolean;
  identity?: string;
}

function outputOf(made: ProducedFile, source: NonNullable<ProducedFile['source']>): PreviousOutput {
  const { size, mtimeMs, identity, ctimeMs } = made;
  const { outputName, savedPath, seq } = source;
  return { size, mtimeMs, identity, ctimeMs, outputName, savedPath, seq };
}

/** The files a rule has dealt with. Survives restarts, so that files added while Mutabo was closed are noticed. */
interface RuleMemory {
  watchDir: string;
  includeSubdirs: boolean;
  outputDir: string;
  /** False after the rule was paused: what arrived since then counts as existing, not as new. */
  current: boolean;
  /** When it was paused. What was there before and not dealt with is still to be done. */
  pausedAt?: number;
  /** Read back from disk and not compared with the folder yet. */
  restored?: boolean;
  files: Map<string, HandledFile>;
  /** Where each file was last seen, also those that are gone: one of them may turn up under another name. */
  byIdentity: Map<string, { absPath: string; file: HandledFile }>;
  /** Files that are gone: they are not new if they come back as they were. */
  gone: Map<string, HandledFile>;
}

type StoredFile = [relativePath: string, fingerprint: string, output?: PreviousOutput | null, own?: boolean, identity?: string];

interface StoredRuleMemory extends Omit<RuleMemory, 'files' | 'restored' | 'byIdentity' | 'gone'> {
  ruleId: string;
  files: StoredFile[];
  gone?: StoredFile[];
}

const isStoredFile = (f: unknown): f is StoredFile => Array.isArray(f) && typeof f[0] === 'string' && typeof f[1] === 'string' && (!f[2] || typeof f[2].savedPath === 'string');

function unindex(memory: RuleMemory, file: HandledFile | undefined): void {
  if (file?.identity && memory.byIdentity.get(file.identity)?.file === file) memory.byIdentity.delete(file.identity);
}

function remember(memory: RuleMemory, absPath: string, file: HandledFile): void {
  unindex(memory, memory.files.get(absPath));
  unindex(memory, memory.gone.get(absPath));
  memory.files.set(absPath, file);
  memory.gone.delete(absPath);
  if (file.identity) memory.byIdentity.set(file.identity, { absPath, file });
}

function rememberGone(memory: RuleMemory, absPath: string, file: HandledFile): void {
  unindex(memory, memory.gone.get(absPath));
  memory.gone.delete(absPath);
  memory.gone.set(absPath, file); // the latest last
  if (file.identity && !memory.byIdentity.has(file.identity)) memory.byIdentity.set(file.identity, { absPath, file });
  for (const oldest of memory.gone.keys()) {
    if (memory.gone.size <= MAX_GONE) break;
    unindex(memory, memory.gone.get(oldest));
    memory.gone.delete(oldest);
  }
}

const fingerprintOf = (file: FileFingerprint): string => `${file.size}:${Math.floor(file.mtimeMs)}`;
const matchesHandled = (known: Pick<HandledFile, 'fingerprint' | 'identity'>, found: FoundFile): boolean =>
  known.fingerprint === fingerprintOf(found) && sameIdentityIfKnown(known, found);

/** What a rule does right now; for preset-bound rules this follows the preset. */
interface RuleAction {
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

const foldCase = (p: string): string => (process.platform === 'win32' || process.platform === 'darwin' ? p.toLowerCase() : p);

function pathKey(p: string): string {
  return foldCase(path.resolve(p));
}

/** For joining names to a folder: path.join is slow for thousands of them. */
const withSeparator = (dir: string): string => (dir.endsWith(path.sep) ? dir : dir + path.sep);

function isStrictlyInside(child: string, parent: string): boolean {
  const rel = path.relative(pathKey(parent), pathKey(child));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/** Whether a rule with these settings finds the file, going by where it is. */
function reaches({ watchDir, outputDir, includeSubdirs }: Pick<RuleMemory, 'watchDir' | 'outputDir' | 'includeSubdirs'>, absPath: string): boolean {
  if (!isStrictlyInside(absPath, watchDir)) return false;
  if (!includeSubdirs && pathKey(path.dirname(absPath)) !== pathKey(watchDir)) return false;
  return !(isStrictlyInside(outputDir, watchDir) && isStrictlyInside(absPath, outputDir));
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
  /** Rules whose memory has been compared with the folder -> files with nothing to do, the one checked longest ago first. */
  private unchangedFiles = new Map<string, Set<string>>();
  private unavailableRules = new Set<string>(); // enabled rules whose folder is currently missing
  private retries = new Map<string, Retry>(); // `${ruleId}::${absPath}` -> files that something stood in the way of
  private polls = new Map<string, Promise<void>>(); // ruleId -> the poll under way
  private readonly folderCalls = new Semaphore(MAX_FOLDER_CALLS);
  private driveCalls = new Map<string, Semaphore>(); // drive or share -> rules asking whether their folder is there
  private readonly conversionSlots = new Semaphore(MAX_PARALLEL_CONVERSIONS);
  private activityLog: WatchActivityEvent[] = [];
  private producedSaveTimer: NodeJS.Timeout | null = null;
  private memorySaveTimer: NodeJS.Timeout | null = null;
  private readonly saves = new Set<Promise<unknown>>(); // results on their way into their folder
  private disposed = false;
  private readonly rulesFile: JsonListFile;
  private readonly producedStore: JsonListFile;
  /** Each result at once. The whole list is too long to be written for every one. */
  private readonly producedSince: LineFile;
  private savingRules = 0;
  private readonly ruleWrites = new Semaphore(1);
  private readonly memoryStore: JsonListFile;

  constructor(
    userDataDir: string,
    private readonly conversionManager: ConversionManager,
    private readonly presetStore: PresetStore
  ) {
    this.rulesFile = new JsonListFile(path.resolve(userDataDir, 'watch-rules.json'), '监控规则文件');
    this.producedStore = new JsonListFile(path.resolve(userDataDir, 'watch-outputs.json'));
    this.producedSince = new LineFile(path.resolve(userDataDir, 'watch-outputs-latest.jsonl'));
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
    // Not awaited: the window opens after this, and a folder can be huge, or on a share that does not answer
    for (const rule of this.rules) void this.startRuleWatcher(rule);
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
    for (const entry of [...(await this.producedStore.load()), ...(await this.producedSince.load())]) {
      const [key, file] = (Array.isArray(entry) ? entry : []) as Partial<[string, ProducedFile]>;
      if (typeof key === 'string' && Array.isArray(file?.ruleIds) && (!file.source || typeof file.source.path === 'string')) this.producedFiles.set(key, file);
    }
    for (const entry of (await this.memoryStore.load()) as Array<StoredRuleMemory | null>) {
      if (!entry || typeof entry.watchDir !== 'string' || typeof entry.outputDir !== 'string' || !Array.isArray(entry.files)) continue;
      const { ruleId, files, gone, ...rest } = entry;
      const prefix = withSeparator(entry.watchDir);
      const read = (stored: unknown) =>
        new Map<string, HandledFile>(
          (Array.isArray(stored) ? stored.filter(isStoredFile) : []).map(([rel, fingerprint, output, own, identity]) => [prefix + rel, { fingerprint, output: output ?? undefined, own, identity }])
        );
      this.memories.set(ruleId, { ...rest, restored: true, files: read(files), gone: read(gone), byIdentity: new Map() });
    }
    // Up to 2.2.0 the folder for the results had another name. The rule keeps it: under a new one, the results in the old
    // folder would look like files to convert
    this.rules = rules.map((r) => {
      const before = path.resolve(r.watchDir, 'Morpho Output');
      return !r.outputDir && this.memories.get(r.id)?.outputDir === before ? { ...r, outputDir: before } : r;
    });
    return this.rules;
  }

  /** Build and save one snapshot at a time, including saves of the counters from running conversions. */
  private async changeRules<T>(change: () => Promise<T>): Promise<T> {
    if (this.disposed) throw new Error('程序正在关闭，更改未保存');
    this.savingRules++;
    try {
      return await this.ruleWrites.run(change);
    } finally {
      this.savingRules--;
    }
  }

  /** Files still being worked on lose their fingerprint: if Mutabo closes before they are done, they are new next time. */
  private storedMemories(): StoredRuleMemory[] {
    return this.rules.flatMap((rule) => {
      const memory = this.memories.get(rule.id);
      if (!memory) return [];
      const { files, restored: _restored, byIdentity: _byIdentity, gone: lost, ...rest } = memory;
      const gone = Array.from(lost, ([absPath, { fingerprint, output, own, identity }]): StoredFile => [path.relative(memory.watchDir, absPath), fingerprint, output ?? null, own ?? false, identity]);
      const stored: StoredFile[] = [];
      for (const [absPath, file] of files) {
        const fingerprint = this.inFlightFiles.has(`${rule.id}::${absPath}`) ? '' : file.fingerprint;
        const relativePath = path.relative(memory.watchDir, absPath);
        if (file.own || file.output || file.identity) stored.push([relativePath, fingerprint, file.output ?? null, file.own ?? false, file.identity]);
        else stored.push([relativePath, fingerprint]);
      }
      return [{ ruleId: rule.id, ...rest, files: stored, gone }];
    });
  }

  private saveMemoriesSoon(first = false, atLeastMs = 1000): void {
    if (this.disposed || (this.memorySaveTimer && !first)) return;
    if (this.memorySaveTimer) clearTimeout(this.memorySaveTimer);
    let fileCount = 0;
    if (!first) for (const memory of this.memories.values()) fileCount += memory.files.size;
    this.memorySaveTimer = setTimeout(() => {
      this.memorySaveTimer = null;
      void this.memoryStore.save(this.storedMemories()).catch(() => this.saveMemoriesSoon(false, 10_000)); // a full disk, for one
    }, Math.min(30_000, atLeastMs + fileCount / 2)); // huge folders are written less often
    this.memorySaveTimer.unref?.();
  }

  private handledFile(ruleId: string, absPath: string): HandledFile | undefined {
    return this.memories.get(ruleId)?.files.get(absPath);
  }

  private markHandled(rule: WatchRule, absPath: string, found: FoundFile, own = false): void {
    let memory = this.memories.get(rule.id);
    if (!memory) {
      memory = this.newMemory(rule);
      memory.current = false; // "scan existing" on a paused rule
      this.memories.set(rule.id, memory);
    }
    const output = memory.files.get(absPath)?.output;
    remember(memory, absPath, { fingerprint: fingerprintOf(found), output, own, identity: found.identity });
    this.saveMemoriesSoon();
  }

  private newMemory(rule: WatchRule): RuleMemory {
    return {
      watchDir: path.resolve(rule.watchDir),
      includeSubdirs: rule.includeSubdirs,
      outputDir: this.getEffectiveOutputDir(rule),
      current: true,
      files: new Map(),
      byIdentity: new Map(),
      gone: new Map(),
    };
  }

  private emitActivity(ev: Omit<WatchActivityEvent, 'id' | 'timestamp'>): WatchActivityEvent {
    const full: WatchActivityEvent = {
      ...ev,
      id: `wev-${nanoid(8)}`,
      timestamp: Date.now(),
    };
    this.activityLog = withActivity(this.activityLog, full, MAX_ACTIVITY);
    this.events.emit('activity', full);
    return full;
  }

  /** Rules that led to this very file; empty when the user put it there or has replaced it since. */
  private producersOf(absPath: string, fingerprint: FoundFile): string[] {
    const produced = this.producedFiles.get(pathKey(absPath));
    return produced && sameFingerprint(produced, fingerprint) ? produced.ruleIds : [];
  }

  /** Whether the rule made this very file itself, directly or through other rules. */
  private isOwnResult(ruleId: string, absPath: string, file: FoundFile): boolean {
    const handled = this.handledFile(ruleId, absPath);
    if (handled?.own && matchesHandled(handled, file)) return true;
    // Sync programs and photo viewers touch files without changing them
    if (handled?.own && handled.identity && handled.identity === file.identity && handled.fingerprint.startsWith(`${file.size}:`)) return true;
    return this.producersOf(absPath, file).includes(ruleId);
  }

  private rememberProducedFile(absPath: string, fingerprint: OutputFingerprint, ruleIds: string[], source?: ProducedFile['source']): void {
    const key = pathKey(absPath);
    this.producedFiles.delete(key); // re-insert so that the oldest entries come first
    const file = { ...fingerprint, ruleIds, source };
    this.producedFiles.set(key, file);
    this.producedSince.add([key, file]);
    for (const oldest of this.producedFiles.keys()) {
      if (this.producedFiles.size <= MAX_REMEMBERED_OUTPUTS) break;
      this.producedFiles.delete(oldest);
    }
    this.producedSaveTimer ??= setTimeout(() => {
      this.producedSaveTimer = null;
      const covered = this.producedSince.mark();
      void this.producedStore.save([...this.producedFiles]).then(covered, () => {});
    }, 2000);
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
          : this.unchangedFiles.has(rule.id)
            ? 'watching'
            : 'starting';
    const waiting = state === 'watching' ? this.retriesOf(rule.id) : [];
    return {
      ...rule,
      options: { ...rule.options },
      ...(action ?? {}),
      state,
      ...(waiting.length > 0 ? { waiting: { count: waiting.length, reason: waiting.at(-1)![1].reason } } : {}),
    };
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
    this.unchangedFiles.delete(ruleId);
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

  private retriesOf(ruleId: string): Array<[key: string, retry: Retry]> {
    return [...this.retries].filter(([key]) => key.startsWith(`${ruleId}::`));
  }

  /** The cause may be gone: whatever failed is tried again right away. */
  private retryNow(ruleId: string): void {
    for (const [, retry] of this.retriesOf(ruleId)) Object.assign(retry, { tries: 0, notBefore: 0 });
  }

  private async startRuleWatcher(rule: WatchRule): Promise<void> {
    this.stopRuleWatcher(rule.id);
    this.retryNow(rule.id);
    if (!this.isActive(rule)) return;

    // Lightweight poll safety net: network shares, atomic renames, subfolders, and folders that come and go
    const timer = setInterval(() => void this.pollRule(rule.id), POLL_INTERVAL_MS);
    timer.unref?.();
    this.pollTimers.set(rule.id, timer);

    const outdated = this.polls.get(rule.id);
    if (outdated) await Promise.race([outdated, sleep(OUTDATED_POLL_WAIT_MS)]);
    if (!outdated || this.polls.get(rule.id) !== outdated) await this.pollRule(rule.id);
  }

  /** False as soon as the rule is edited, paused or deleted: work begun with its old settings has to stop then. */
  private isActive(rule: WatchRule): boolean {
    return !this.disposed && rule.enabled && this.rules.includes(rule);
  }

  private pollRule(ruleId: string): Promise<void> {
    const underWay = this.polls.get(ruleId); // a dead network share can take long
    if (underWay) return underWay;
    const poll = this.lookThroughFolder(ruleId).finally(() => this.polls.delete(ruleId));
    this.polls.set(ruleId, poll);
    return poll;
  }

  private async lookThroughFolder(ruleId: string): Promise<void> {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || !this.isActive(rule)) return;
    try {
      const folderEvent = { ruleId, ruleName: rule.name, sourcePath: rule.watchDir, fileName: path.basename(rule.watchDir) || rule.watchDir };
      const available = await this.isAvailable(rule);
      if (!this.isActive(rule)) return;
      const { files, complete, readable } = available
        ? await this.collectFiles(rule, () => this.isActive(rule))
        : { files: [], complete: false, readable: false };
      if (!this.isActive(rule)) return;
      if (!readable) {
        this.closeNativeWatcher(ruleId);
        this.unchangedFiles.get(ruleId)?.clear(); // another disk may come back under the same letter
        if (!this.unavailableRules.has(ruleId)) {
          this.unavailableRules.add(ruleId);
          const error = (await isDirectory(rule.watchDir)) ? '没有权限打开监控的文件夹。恢复后会自动继续' : '监控目录不可用（被移走或磁盘未连接），恢复后会自动继续';
          this.emitActivity({ ...folderEvent, status: 'error', error });
        }
        return;
      }

      // Only NEW arrivals are converted: whatever is there the first time the folder is seen counts as existing.
      // Files that came while Mutabo was closed are new as well
      const firstLook = !this.unchangedFiles.has(ruleId);
      const remembered = firstLook ? this.rememberedFrom(rule) : undefined;
      if (remembered) this.resumeMemory(rule, remembered, files, complete);
      else if (firstLook) await this.rememberExisting(rule, files, complete);
      if (!this.isActive(rule)) return;
      if (this.unavailableRules.delete(ruleId)) {
        this.retryNow(ruleId);
        this.emitActivity({ ...folderEvent, status: 'detected', error: '监控目录已恢复，继续监控' });
      }
      this.openNativeWatcher(rule);
      if (firstLook && !remembered) return; // every file has just been looked at
      if (complete) this.forgetMissing(rule, files);

      if (!remembered?.restored) {
        await this.findNewFiles(rule, files, (absPath) => this.scheduleCandidate(ruleId, absPath));
        return;
      }
      const missed: string[] = [];
      await this.findNewFiles(rule, files, (absPath) => missed.push(absPath));
      if (missed.length === 0 || !this.isActive(rule)) return;
      this.emitActivity({ ...folderEvent, status: 'detected', error: `Mutabo 关闭期间有 ${missed.length} 个新文件，开始处理` });
      for (const absPath of missed) this.scheduleCandidate(ruleId, absPath);
    } catch {
      // Next poll tries again
    }
  }

  /** The first call of every poll, and the one that takes long while a share is out of reach. */
  private isAvailable(rule: WatchRule): Promise<boolean> {
    const dir = rule.watchDir;
    const drive = process.platform === 'win32' ? pathKey(path.parse(dir).root) : dir;
    let calls = this.driveCalls.get(drive);
    if (!calls) this.driveCalls.set(drive, (calls = new Semaphore(CALLS_PER_FOLDER)));
    return calls.run(() => this.folderCalls.run(async () => this.isActive(rule) && isDirectory(dir)));
  }

  private openNativeWatcher(rule: WatchRule): void {
    if (this.watchers.has(rule.id)) return;
    try {
      // Windows and macOS watch the folders below as well. Linux would need a watcher for each of them: there the polls find what is new
      const recursive = rule.includeSubdirs && process.platform !== 'linux';
      const watcher = fsWatch(rule.watchDir, { persistent: false, recursive }, (_eventType, filename) => {
        if (!filename || this.disposed) return;
        const name = String(filename);
        if (name.split(path.sep).some((part) => SYSTEM_FOLDERS.test(part))) return;
        this.scheduleCandidate(rule.id, path.resolve(rule.watchDir, name));
      });
      watcher.on('error', () => this.closeNativeWatcher(rule.id));
      this.watchers.set(rule.id, watcher);
    } catch {
      // Polling handles filesystems where native fs.watch is unavailable
    }
  }

  /** Makes the calls for one folder, a few at a time. After every 50 it is the turn of the folders that are waiting. */
  private async forEachInFolder<T>(items: T[], call: (item: T) => Promise<void>): Promise<void> {
    let next = 0;
    const some = async () => {
      for (const end = next + 50; next < end && next < items.length; ) await call(items[next++]);
    };
    const worker = async () => {
      while (next < items.length) await this.folderCalls.run(some);
    };
    await Promise.all(Array.from({ length: CALLS_PER_FOLDER }, worker));
  }

  /** All files the rule can see; `complete` is false when some folder could not be read. */
  private async collectFiles(rule: WatchRule, wanted = () => !this.disposed): Promise<{ files: string[]; complete: boolean; readable: boolean }> {
    const files: string[] = [];
    let complete = true;
    let readable = true;
    const outRoot = this.getEffectiveOutputDir(rule);
    const outParent = pathKey(path.dirname(outRoot));
    const outName = foldCase(path.basename(outRoot));

    let level = [path.resolve(rule.watchDir)]; // symbolic links are not followed, so this always ends
    while (level.length > 0) {
      const below: string[] = [];
      await this.forEachInFolder(level, async (dir) => {
        if (!wanted()) return;
        const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => {
          complete = false;
          if (dir === path.resolve(rule.watchDir)) readable = false;
          return [];
        });
        const prefix = withSeparator(dir);
        const holdsOutput = pathKey(dir) === outParent;
        for (const ent of entries) {
          if (isPartialFileName(ent.name)) continue;
          if (holdsOutput && foldCase(ent.name) === outName) continue;
          if (ent.isFile()) files.push(prefix + ent.name);
          else if (ent.isDirectory() && rule.includeSubdirs && !SYSTEM_FOLDERS.test(ent.name)) below.push(prefix + ent.name);
        }
      });
      level = below;
    }
    return { files, complete, readable };
  }

  /**
   * A file that is gone gives its name free: the next one to have it is another file, and must not replace the result of the
   * first. What is known about the first is kept, in case it comes back or turns up elsewhere.
   */
  private forgetMissing(rule: WatchRule, files: string[]): void {
    const memory = this.memories.get(rule.id);
    if (!memory) return;
    let there = 0;
    for (const absPath of files) if (memory.files.has(absPath)) there++;
    if (there === memory.files.size) return;
    const present = new Set(files);
    for (const [absPath, file] of memory.files) {
      if (present.has(absPath) || this.inFlightFiles.has(`${rule.id}::${absPath}`)) continue;
      memory.files.delete(absPath);
      rememberGone(memory, absPath, file);
    }
    for (const [key] of this.retriesOf(rule.id)) if (!present.has(key.slice(rule.id.length + 2))) this.retries.delete(key);
  }

  /** What the rule remembers, if it has been watching this very folder without a pause. */
  private rememberedFrom(rule: WatchRule): RuleMemory | undefined {
    const memory = this.memories.get(rule.id);
    const resumes =
      memory?.current === true &&
      pathKey(memory.watchDir) === pathKey(rule.watchDir) &&
      pathKey(memory.outputDir) === pathKey(this.getEffectiveOutputDir(rule)) &&
      memory.includeSubdirs === rule.includeSubdirs;
    return resumes ? memory : undefined;
  }

  /** Goes on with what is remembered. The files themselves are compared by the polls. */
  private resumeMemory(rule: WatchRule, previous: RuleMemory, files: string[], complete: boolean): void {
    const memory = this.newMemory(rule);
    const present = new Set(files);
    for (const [absPath, file] of previous.files) if (present.has(absPath)) remember(memory, absPath, file);
    this.recallMissing(memory, previous, present, complete);
    if (previous.restored) this.recallLastResults(rule, memory, present);
    this.useMemory(rule, memory);
  }

  /** Keeps what is known about the files that are not there now. */
  private recallMissing(memory: RuleMemory, previous: RuleMemory, present: Set<string>, complete: boolean): void {
    for (const [absPath, file] of previous.gone) if (!memory.files.has(absPath)) rememberGone(memory, absPath, file);
    for (const [absPath, file] of previous.files) {
      if (present.has(absPath)) continue;
      if (complete) rememberGone(memory, absPath, file);
      else remember(memory, absPath, file); // part of the folder cannot be read right now
    }
  }

  /** Mutabo may have been ended after a result was saved and before the memory of its rule was. */
  private recallLastResults(rule: WatchRule, memory: RuleMemory, present: Set<string>): void {
    const last = new Map<string, HandledFile>();
    for (const made of this.producedFiles.values()) {
      const { source } = made;
      if (!source || made.ruleIds.at(-1) !== rule.id || !present.has(source.path)) continue;
      last.set(source.path, { fingerprint: source.fingerprint, identity: source.identity, output: outputOf(made, source) });
    }
    for (const [absPath, file] of last) {
      const known = memory.files.get(absPath);
      if (known?.fingerprint !== file.fingerprint || known.identity !== file.identity) remember(memory, absPath, file);
    }
  }

  private async rememberExisting(rule: WatchRule, files: string[], complete: boolean): Promise<void> {
    const memory = this.newMemory(rule);
    const found = new Map<string, Stats>();
    await this.forEachInFolder(files, async (absPath) => {
      if (!this.isActive(rule)) return;
      const st = await fs.stat(absPath).catch(() => null);
      if (st) found.set(absPath, st);
    });
    if (!this.isActive(rule)) return;
    const before = this.memories.get(rule.id);
    const previous = before && pathKey(before.watchDir) === pathKey(rule.watchDir) ? before : undefined;
    for (const [absPath, st] of found) {
      const own = this.isOwnResult(rule.id, absPath, foundFrom(st));
      const gone = previous?.gone.get(absPath);
      const known = before?.files.get(absPath) ?? (gone && matchesHandled(gone, foundFrom(st)) ? gone : undefined);
      const waiting = !own && previous !== undefined && this.wasWaiting(previous, absPath, st);
      if (waiting && (!known || known === gone)) continue;
      remember(memory, absPath, { fingerprint: waiting ? '' : fingerprintOf(st), own, identity: identityOf(st), output: known?.output });
    }
    if (previous) this.recallMissing(memory, previous, new Set(files), complete);
    this.useMemory(rule, memory);
  }

  /** Whether the file came or was changed while the rule was at work, which had no time for it before it was edited or paused. */
  private wasWaiting(before: RuleMemory, absPath: string, st: Stats): boolean {
    const known = before.files.get(absPath);
    if (known && matchesHandled(known, foundFrom(st))) return false;
    if (known?.fingerprint === '') return true;
    if (!reaches(before, absPath)) return false;
    // Copying, moving and writing all set this time, whatever date a file brings along. Some disks do not keep it
    return before.current || (before.pausedAt !== undefined && st.ctimeMs > 0 && st.ctimeMs < before.pausedAt);
  }

  private useMemory(rule: WatchRule, memory: RuleMemory): void {
    this.memories.set(rule.id, memory);
    const unchanged = new Set<string>();
    for (const [absPath, file] of memory.files) if (file.fingerprint) unchanged.add(absPath);
    this.unchangedFiles.set(rule.id, unchanged);
    this.saveMemoriesSoon(true); // whatever comes from now on is new, also if Mutabo is ended in a moment
  }

  /** Looks at every file that was not there or not dealt with in the last poll, and at some of the others in turn. */
  private async findNewFiles(rule: WatchRule, files: string[], onFound: (absPath: string) => void): Promise<void> {
    const unchanged = this.unchangedFiles.get(rule.id)!;
    const others = files.filter((absPath) => !unchanged.has(absPath));
    if (unchanged.size > files.length - others.length) {
      // Whatever is gone counts as a new arrival when it comes back
      const present = new Set(files);
      for (const absPath of unchanged) if (!present.has(absPath)) unchanged.delete(absPath);
    }
    // The larger the folder, the larger its part, but never below an equal one: small folders must not wait for huge ones
    const sizes = Array.from(this.unchangedFiles.values(), (checked) => checked.size);
    const part = Math.max(1 / sizes.length, unchanged.size / sizes.reduce((sum, size) => sum + size, 0));
    const turn: string[] = [];
    for (const absPath of unchanged) {
      if (turn.length >= part * RECHECKS_PER_POLL) break;
      turn.push(absPath);
    }

    const look = async (absPath: string) => {
      const inFlight = () => this.inFlightFiles.has(`${rule.id}::${absPath}`);
      if (!this.isActive(rule) || inFlight()) return;
      const st = await fs.stat(absPath).catch(() => null);
      if (!this.isActive(rule)) return;
      unchanged.delete(absPath);
      if (!st?.isFile() || st.size === 0 || inFlight()) return;
      const found = foundFrom(st);
      const { identity } = found;
      const handled = this.handledFile(rule.id, absPath);
      const known = handled && matchesHandled(handled, found);
      const retry = this.retries.get(`${rule.id}::${absPath}`);
      if (retry && matchesHandled(retry, found) && performance.now() < retry.notBefore) return;
      if (known && !handled.identity && identity) {
        remember(this.memories.get(rule.id)!, absPath, { ...handled, identity }); // remembered by an older version
        this.saveMemoriesSoon();
      }
      const own = !known && this.isOwnResult(rule.id, absPath, found);
      if (own) this.markHandled(rule, absPath, found, true);
      if (known || own) unchanged.add(absPath);
      else onFound(absPath);
    };
    await this.forEachInFolder(others, look);
    const end = performance.now() + RECHECK_TIME_MS;
    await this.forEachInFolder(turn, async (absPath) => {
      if (performance.now() < end) await look(absPath);
    });
  }

  private scheduleCandidate(ruleId: string, absPath: string): void {
    const rule = this.rules.find((r) => r.id === ruleId);
    if (!rule || !rule.enabled || this.disposed) return;
    if (isPartialFileName(path.basename(absPath))) return;
    if (this.isInsideOutputDir(absPath, rule)) return;

    const key = `${ruleId}::${absPath}`;
    if (this.pendingDebounce.has(key)) return; // starting anew would put it off for as long as it is found again and again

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
  private async waitForStableFile(ruleId: string, absPath: string, forceScan: boolean): Promise<FoundFile | null> {
    let last: FoundFile | null = null;
    const startedAt = performance.now(); // the clock on the wall can be set back
    let unchangedSince = startedAt;
    for (;;) {
      const rule = this.rules.find((r) => r.id === ruleId);
      if (this.disposed || !rule || (!forceScan && !rule.enabled)) return null;

      const st = await fs.stat(absPath).catch(() => null);
      if (!st?.isFile()) return null;
      const now = performance.now();
      const current = foundFrom(st);
      if (!last || !sameFingerprint(last, current)) {
        last = current;
        unchangedSince = now;
      }
      // "Scan existing" covers files that have been lying around: trust their age instead of waiting for each one
      const isOldFile = forceScan && Date.now() - Math.max(st.mtimeMs, st.ctimeMs) >= QUIET_PERIOD_MS;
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
    let last = this.sequenceCounters.get(rule.id);
    if (last === undefined) {
      last = rule.processedCount || 0;
      // Failed files have used up numbers too, and Mutabo may have been ended before the count was saved
      const memory = this.memories.get(rule.id);
      for (const files of [memory?.files, memory?.gone]) for (const file of files?.values() ?? []) last = Math.max(last, file.output?.seq ?? 0);
      for (const { source, ruleIds } of this.producedFiles.values()) if (source && ruleIds.at(-1) === rule.id) last = Math.max(last, source.seq || 0);
    }
    this.sequenceCounters.set(rule.id, last + 1);
    return last + 1;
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
      const unchanged = () => stillOurOutput(previous);
      if ((await unchanged()) && (await replaceWithCopy(artifactPath, previous.savedPath, unchanged))) savedPath = previous.savedPath;
    }
    savedPath ??= await copyWithoutOverwrite(artifactPath, destDir, outputName);
    const result = outputFrom(await fs.stat(savedPath));
    const now = this.handledFile(rule.id, absPath); // the rule may have been edited meanwhile
    if (now) now.output = { savedPath, outputName, seq, ...result };
    this.saveMemoriesSoon();
    const { fingerprint, identity } = now ?? {};
    this.rememberProducedFile(savedPath, result, ruleIds, fingerprint ? { path: absPath, fingerprint, identity, outputName, savedPath, seq } : undefined);
    return savedPath;
  }

  /**
   * When the file is one that the rule has converted under another name, what is known about it moves to the new name, and
   * so does its result. The same goes for one that comes back. Returns null when it is a new file, and otherwise what to say.
   */
  private async takeOverFromBefore(rule: WatchRule, absPath: string, found: FoundFile): Promise<string | null> {
    const memory = this.memories.get(rule.id);
    if (!memory) return null;
    const gone = memory.gone.get(absPath);
    const sameFile = gone?.identity !== undefined && gone.identity === found.identity;
    if (gone && (sameFile || matchesHandled(gone, found))) {
      // Dropped in once more after its result was deleted, or after it had only been lying there: that asks for a result
      const wanted = gone.output ? !(await fs.stat(gone.output.savedPath).catch(() => null)) : !gone.own && !sameFile && gone.identity !== undefined;
      if (wanted) {
        unindex(memory, gone);
        memory.gone.delete(absPath);
      } else remember(memory, absPath, gone);
      return wanted || !gone.output ? null : '这个文件转换过，结果还在';
    }
    if (!found.identity) return null;
    const before = memory.byIdentity.get(found.identity);
    // Two memory cards can take turns at the same path. Look up the earlier card in the bounded result history.
    if (!before && gone?.output) {
      for (const made of this.producedFiles.values()) {
        const { source } = made;
        if (source?.path !== absPath || source.identity !== found.identity || made.ruleIds.at(-1) !== rule.id || !matchesHandled(source, found)) continue;
        const output = outputOf(made, source);
        if (!(await stillOurOutput(output))) continue;
        remember(memory, absPath, { identity: source.identity, fingerprint: source.fingerprint, output });
        return '这个文件转换过，结果还在';
      }
    }
    if (!before || before.absPath === absPath) return null;
    if (memory.files.get(absPath)?.output) return null; // a name with a result of its own: that is replaced
    const from = before.absPath;
    while (this.inFlightFiles.has(`${rule.id}::${from}`)) await sleep(QUIET_CHECK_INTERVAL_MS); // renamed while it was converted

    // What a file is taken for depends on its extension
    if (path.extname(from).toLowerCase() !== path.extname(absPath).toLowerCase()) return null;
    // Still there: another name for the same file, not a new one. On Windows “A.jpg” is found under “a.jpg” as well
    if (pathKey(from) !== pathKey(absPath) && (await fs.lstat(from).then(() => true, (err) => err.code !== 'ENOENT'))) return null;
    const known = memory.byIdentity.get(found.identity);
    if (known?.absPath !== from || (memory.files.get(from) ?? known.file) !== known.file || this.memories.get(rule.id) !== memory) return null;
    const { output, own, fingerprint } = known.file;
    if (own ? fingerprint !== fingerprintOf(found) : !output) return null;

    memory.files.delete(from);
    memory.gone.delete(from);
    remember(memory, absPath, { ...known.file });
    this.unchangedFiles.get(rule.id)?.delete(from);
    this.saveMemoriesSoon();
    const moved = !own && (await this.moveResult(rule, from, absPath, output!));
    return moved ? '只是改了名或移动了，不用重新转换，结果也跟着改好了' : '只是改了名或移动了，不用重新转换';
  }

  /** Gives a result the name and place it would have had if its source had always been called `to`. */
  private async moveResult(rule: WatchRule, from: string, to: string, output: PreviousOutput): Promise<boolean> {
    const outRoot = this.getEffectiveOutputDir(rule);
    const folderFor = (source: string) => path.join(outRoot, path.relative(path.resolve(rule.watchDir), path.dirname(source)));
    if (pathKey(path.dirname(output.savedPath)) !== pathKey(folderFor(from))) return false; // from before the rule was changed

    const nameOf = (source: string) => path.parse(formatOutputFilename(undefined, { originalName: path.basename(source), targetExt: 'x' })).name;
    const ending = /(\.tar)?\.[^.]*$/i.exec(output.outputName)?.[0] ?? '';
    const parts = output.outputName.slice(0, output.outputName.length - ending.length).split(nameOf(from));
    // Naming templates can leave the name out, and a short one may also be part of the date
    const outputName = parts.length === 2 ? parts.join(nameOf(to)) + ending : output.outputName;
    const destDir = folderFor(to);
    if (outputName === output.outputName && destDir === path.dirname(output.savedPath)) return false;

    let moved = false;
    try {
      const unchanged = () => stillOurOutput(output);
      if (!(await unchanged())) return false;
      const sameName = path.join(destDir, outputName);
      const onlyCase = pathKey(sameName) === pathKey(output.savedPath);
      if (onlyCase && !(await renameWhenFree(output.savedPath, sameName, unchanged))) return false;
      const savedPath = onlyCase ? sameName : await moveWithoutOverwrite(output.savedPath, destDir, outputName, unchanged);

      const ruleIds = this.producersOf(output.savedPath, output);
      this.producedFiles.delete(pathKey(output.savedPath));
      const handled = this.handledFile(rule.id, to);
      const result = outputFrom(await fs.stat(savedPath));
      if (handled) handled.output = { ...output, savedPath, outputName, ...result };
      const source = handled && { path: to, fingerprint: handled.fingerprint, identity: handled.identity, outputName, savedPath, seq: output.seq };
      this.rememberProducedFile(savedPath, result, ruleIds.length > 0 ? ruleIds : [rule.id], source);
      this.saveMemoriesSoon();
      moved = true;
      // A renamed folder leaves its old one behind, which goes when it is empty
      for (let dir = path.dirname(output.savedPath); isStrictlyInside(dir, outRoot); dir = path.dirname(dir)) await fs.rmdir(dir);
    } catch {
      // The result is in use or gone, or its old folder holds something else
    }
    return moved;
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
    let stable: FoundFile | null = null;
    try {
      stable = await this.waitForStableFile(ruleId, absPath, forceScan);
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

      if (this.isOwnResult(rule.id, absPath, stable)) {
        this.markHandled(rule, absPath, stable, true);
        return null;
      }
      const known = await this.takeOverFromBefore(rule, absPath, stable);
      const handled = this.handledFile(rule.id, absPath);
      if (handled?.own && known) return null;
      if (!forceScan && handled && matchesHandled(handled, stable)) {
        if (!known) return null;
        return this.emitActivity({
          ruleId: rule.id,
          ruleName: rule.name,
          sourcePath: absPath,
          fileName,
          savedPath: this.handledFile(rule.id, absPath)?.output?.savedPath,
          status: 'skipped',
          error: known,
        });
      }
      this.markHandled(rule, absPath, stable);
      if (!forceScan && (await this.convertsSourceOf(rule, absPath, stable))) return null;
      const producers = this.producersOf(absPath, stable);
      const file = stable;
      const event = await this.conversionSlots.run(async () => {
        // The rule may have been edited, paused or deleted while the file waited for its turn
        const now = this.rules.find((r) => r.id === ruleId);
        if (now && (now.enabled || forceScan) && reaches({ ...now, outputDir: this.getEffectiveOutputDir(now) }, absPath)) {
          rule = now;
          return this.convertForRule(now, absPath, fileName, file, producers, forceScan);
        }
        const handled = this.handledFile(ruleId, absPath);
        if (handled) handled.fingerprint = ''; // still to be done when the rule goes on
        return null;
      });
      this.retries.delete(key);
      return event;
    } catch (err) {
      const reason = err instanceof ConversionCancelledError || !stable ? null : obstacleIn(err);
      const lost = !(await fs.stat(absPath).catch(() => null)); // removed, or its disk was: then nothing is wrong with the file
      const before = this.retries.get(key);
      this.retries.delete(key);
      if (stable && (reason || lost)) {
        const handled = this.handledFile(ruleId, absPath);
        if (handled) handled.fingerprint = ''; // new again, also when Mutabo is started the next time
        if (lost && !forceScan) {
          return this.emitActivity({ ruleId: rule.id, ruleName: rule.name, sourcePath: absPath, fileName, status: 'skipped', error: '转换到一半，文件被移走或删除了' });
        }
        const tries = (before?.tries ?? 0) + 1;
        const wait = RETRY_WAITS_MS[Math.min(tries, RETRY_WAITS_MS.length) - 1];
        if (reason) this.retries.set(key, { tries, notBefore: performance.now() + wait, fingerprint: fingerprintOf(stable), identity: stable.identity, reason });
        if (before && before.reason === reason && !forceScan) return null; // said already
      }
      return this.emitActivity({
        ruleId: rule.id,
        ruleName: rule.name,
        sourcePath: absPath,
        fileName,
        status: 'error',
        error: reason ?? (err instanceof Error ? err.message : '监控转换失败'),
      });
    } finally {
      this.inFlightFiles.delete(key);
      this.unchangedFiles.get(ruleId)?.delete(absPath); // the next poll makes sure nothing changed meanwhile
      this.saveMemoriesSoon();
    }
  }

  /** Why the rule leaves files of this kind alone; null when it takes them. */
  private filteredOut(rule: WatchRule, fileName: string, format: string): string | null {
    if (rule.filterMode === 'category' && rule.categories?.length) {
      const category = getCategoryForFormat(format);
      return rule.categories.includes(category) ? null : `类型 ${category} 不在规则过滤范围`;
    }
    if (rule.filterMode === 'extensions' && rule.extensions?.length) {
      const rawExt = path.extname(fileName).replace(/^\./, '').toLowerCase();
      return rule.extensions.includes(rawExt) || rule.extensions.includes(format) ? null : `扩展名 .${rawExt || format} 未匹配过滤条件`;
    }
    return null;
  }

  /** Two rules for the same folder: the one must not take up the results of the other if it converts the originals itself. */
  private async convertsSourceOf(rule: WatchRule, absPath: string, file: FoundFile): Promise<boolean> {
    const made = this.producedFiles.get(pathKey(absPath));
    if (!made?.source || !sameFingerprint(made, file)) return false;
    const { path: sourcePath } = made.source;
    if (!reaches({ ...rule, outputDir: this.getEffectiveOutputDir(rule) }, sourcePath) || !existsSync(sourcePath)) return false;
    const [format, action] = await Promise.all([sniffFileFormat(sourcePath, path.basename(sourcePath)), this.resolveAction(rule)]);
    if (!action || !CONVERSION_MAP[format.formatId]?.includes(action.targetFormat)) return false;
    return this.filteredOut(rule, path.basename(sourcePath), format.formatId) === null;
  }

  private async convertForRule(
    rule: WatchRule,
    absPath: string,
    fileName: string,
    stable: FoundFile,
    producers: string[],
    forceScan: boolean
  ): Promise<WatchActivityEvent | null> {
    if (this.disposed) return null;
    const action = await this.resolveAction(rule);
    if (!action) throw new MissingPresetError('用到的预设已经删掉了，重新选一个要变成的格式');
    const { targetFormat } = action;

    // Sniff true file format via 3-stage magic bytes + AST sniffer
    const sniffed = await sniffFileFormat(absPath, fileName);
    const sourceFormat = sniffed.formatId;

    const notWanted = this.filteredOut(rule, fileName, sourceFormat);
    if (notWanted) {
      if (!forceScan) return null; // as the user has set it: nothing to report for every such file
      return this.emitActivity({ ruleId: rule.id, ruleName: rule.name, sourcePath: absPath, fileName, status: 'skipped', error: notWanted });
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

    if (!this.retries.has(`${rule.id}::${absPath}`)) {
      this.emitActivity({
        ruleId: rule.id,
        ruleName: rule.name,
        sourcePath: absPath,
        fileName,
        status: 'converting',
      });
    }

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
      if (after && !sameFingerprint(stable, foundFrom(after))) {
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

      // Otherwise the folder would be made anew where it was before it was moved, with nothing but results in it
      if (!(await isDirectory(rule.watchDir))) throw Object.assign(new Error('监控目录不可用（被移走或磁盘未连接）'), { code: 'ENOENT' });

      // Files from subfolders keep their place, so equal names in different folders do not mix
      const destDir = path.join(this.getEffectiveOutputDir(rule), path.relative(path.resolve(rule.watchDir), path.dirname(absPath)));
      if (this.disposed) return null;
      const save = this.saveArtifact(rule, absPath, outRec.outputPath, destDir, result.outputName, seq, [...producers, rule.id]).then((savedPath) => {
        const now = this.rules.find((r) => r.id === rule.id) ?? rule; // editing a rule replaces it
        if (previousSeq === undefined) now.processedCount = (now.processedCount || 0) + 1;
        now.lastTriggeredAt = Date.now();
        now.updatedAt = Date.now();
        return savedPath;
      });
      this.saves.add(save);
      const savedPath = await save.finally(() => this.saves.delete(save));
      if (!this.disposed) await this.changeRules(() => this.rulesFile.save(this.rules));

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
    await this.changeRules(async () => {
      if (this.rules.length >= MAX_RULES) throw new WatchRuleValidationError(`监控规则已达上限 (${MAX_RULES})`, 400);
      await this.assertNoLoop(rule);
      const next = [rule, ...this.rules];
      await this.rulesFile.save(next);
      this.rules = next;
    });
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
    // A folder on a disconnected drive must not block saves for other rules.
    let nextWatchDir: string | undefined;
    if (patch.watchDir !== undefined) {
      const trimmed = patch.watchDir.trim();
      if (!trimmed || trimmed.includes('\0')) throw new WatchRuleValidationError('非法监控路径', 400);
      nextWatchDir = path.resolve(trimmed);
      if (!existsSync(nextWatchDir) || !(await fs.stat(nextWatchDir)).isDirectory()) {
        throw new WatchRuleValidationError('监控文件夹不存在', 400);
      }
    }

    const updated = await this.changeRules(() => this.saveUpdate(id, patch, nextWatchDir));
    if (updated.enabled) await this.startRuleWatcher(updated);
    return this.describe(updated);
  }

  private async saveUpdate(id: string, patch: Partial<CreateWatchRuleInput>, nextWatchDir?: string): Promise<WatchRule> {
    const cur = this.rules.find((r) => r.id === id);
    if (!cur) throw new WatchRuleValidationError('找不到指定的监控规则', 404);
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
      watchDir: nextWatchDir ?? cur.watchDir,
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
    const next = this.rules.map((r) => r === cur ? updated : r);
    const counters = () => ({ processedCount: cur.processedCount, lastTriggeredAt: cur.lastTriggeredAt });
    Object.assign(updated, counters());
    await this.rulesFile.save(next);
    // A conversion can finish during the write. Its queued save will persist the latest count.
    Object.assign(updated, counters());
    this.rules = next;
    if (!updated.enabled) {
      this.stopRuleWatcher(updated.id);
      const memory = this.memories.get(updated.id);
      if (memory?.current) Object.assign(memory, { current: false, pausedAt: Date.now() });
      this.saveMemoriesSoon();
    }
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new WatchRuleValidationError('非法规则 ID', 400);
    }
    await this.ensureLoaded();
    return this.changeRules(async () => {
      const next = this.rules.filter((r) => r.id !== id);
      if (next.length === this.rules.length) return false;
      await this.rulesFile.save(next);
      this.rules = next;
      this.stopRuleWatcher(id);
      this.memories.delete(id);
      this.saveMemoriesSoon();
      return true;
    });
  }

  async scanRuleNow(id: string): Promise<WatchActivityEvent[]> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new WatchRuleValidationError('非法规则 ID', 400);
    }
    await this.ensureLoaded();
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) throw new WatchRuleValidationError('找不到指定的监控规则', 404);
    const { files, readable } = await this.collectFiles(rule);
    if (!readable) throw new WatchRuleValidationError('监控目录不可用（被移走或磁盘未连接）', 409);
    const events = await Promise.all(files.map((f) => this.processFileForRule(rule.id, f, true)));
    return events.filter((ev) => ev !== null);
  }

  /** Results that are being saved are waited for, as they would be made a second time otherwise, but not for long. */
  async dispose(): Promise<void> {
    this.disposed = true;
    const pending = [...this.saves];
    // An edit only becomes visible once its write succeeds. Let queued edits settle before taking the last snapshot.
    if (this.savingRules > 0) pending.push(this.ruleWrites.run(async () => {}));
    if (pending.length) await Promise.race([Promise.allSettled(pending), sleep(1500)]);
    for (const timer of [this.producedSaveTimer, this.memorySaveTimer]) if (timer) clearTimeout(timer);
    if (this.producedSaveTimer) this.producedStore.saveSync([...this.producedFiles]);
    if (this.memories.size > 0) this.memoryStore.saveSync(this.storedMemories());
    if (pending.length) this.rulesFile.saveSync(this.rules);
    for (const id of Array.from(this.watchers.keys())) {
      this.stopRuleWatcher(id);
    }
    for (const id of Array.from(this.pollTimers.keys())) {
      this.stopRuleWatcher(id);
    }
    this.events.removeAllListeners();
  }
}

import { LISTED_BY_SEVEN_ZIP, usesSevenZip } from '../../shared/conversionTools.js';
import { createReadStream, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { spawn } from 'node:child_process';
import JSZip from 'jszip';
import * as tar from 'tar';
import type { ArchiveEntryInfo, ConversionOptions, FileMetadata } from '../../shared/types.js';
import { isTarHeader, readZipDirectory, type ZipDirectoryEntry } from '../registry/containerDirectory.js';
import { LockedFileError } from './lockedFile.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { resolveSevenZipCommand } from './sevenZipLocator.js';
import { charsetOfNames, decodeText, startOf } from './textDecoding.js';
import { UnpackBudget } from './unpackBudget.js';

/** Windows writes entry names in the encoding of its language, and does not say so. */
function zipReadOptions(directory: ZipDirectoryEntry[]): JSZip.JSZipLoadOptions {
  const names = new Map<string, string>();
  for (const { name, storedName } of directory) if (storedName) names.set(storedName.toString('latin1'), name);
  return {
    decodeFileName: (bytes) => {
      const stored = Buffer.from(bytes as Uint8Array);
      return names.get(stored.toString('latin1')) ?? decodeText(stored);
    },
  };
}

const gzip = promisify(zlib.gzip);

/** Text beyond this would not fit into one string. */
const MAX_TEXT_BYTES = 256 * 1024 * 1024;
/** JSZip writes no ZIP64 records, which larger counts need. */
const MAX_ZIP_ENTRIES = 65_535;

/** node-tar reads a leading "@" as "the contents of this archive", as in the npm folder @scope. */
function tarNames(names: string[]): string[] {
  return names.map((name) => (name.startsWith('@') ? `./${name}` : name));
}

/** 7-Zip's own wildcard: no name can be mistaken for a switch or a list file, and the command line stays short. */
function sevenZipPackArgs(outputPath: string, level: number): string[] {
  return ['a', '-t7z', `-mx=${level}`, '-y', '-bd', '--', outputPath, '*'];
}

/** Opens the file only when it is its turn, so that thousands of entries do not need thousands of handles. */
function lazyFileStream(filePath: string): Readable {
  return Readable.from(
    (async function* () {
      yield* createReadStream(filePath);
    })()
  );
}

/** ZIP stores local wall time without a zone, which JSZip reads and writes as if it were UTC. */
export function zipDate(date = new Date()): Date {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
}

function fromZipDate(date: Date): Date {
  return new Date(
    date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()
  );
}

/**
 * Unix permissions by entry name. They are carried along separately because Windows has nowhere to keep them, and because
 * unpacking with them could leave files that cannot be read or deleted.
 */
type EntryModes = Map<string, number>;

const entryKey = (name: string): string => path.posix.normalize(name.replace(/^\/+/, '')).replace(/\/$/, '');

/** Packs files and folders from `rootDir`; `gzipLevel` null makes a plain TAR. */
export async function writeTar(
  rootDir: string,
  names: string[],
  outputPath: string,
  gzipLevel: number | null,
  signal?: AbortSignal,
  modes: EntryModes = new Map()
): Promise<void> {
  const pack = tar.create(
    {
      cwd: rootDir,
      gzip: gzipLevel === null ? false : { level: gzipLevel },
      onWriteEntry: (entry) => {
        entry.mode = modes.get(entryKey(entry.path)) ?? entry.mode;
      },
    },
    tarNames(names)
  );
  await pipeline(pack, createWriteStream(outputPath), { signal });
}

async function writeZip(zip: JSZip, outputPath: string, signal?: AbortSignal): Promise<void> {
  const stream = zip.generateNodeStream({ type: 'nodebuffer', platform: 'UNIX' }); // the only one that has permissions
  await pipeline(stream as unknown as Readable, createWriteStream(outputPath), { signal });
}

export interface ArchiveConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  archiveEntries?: ArchiveEntryInfo[];
  warnings?: string[];
  commandSummary?: string;
}

/** What 7-Zip prints when it gives up, and what that means. */
const SEVEN_ZIP_MEANINGS: Array<[RegExp, string]> = [
  [/not enough space|no space left/i, '磁盘空间不足'],
  [/unsupported method/i, '这个压缩包用了少见的压缩方法，解不开'],
  [/data error|crc failed|headers error|unexpected end|unconfirmed start|(can ?not|can't) open (the )?(file )?as|is not archive|there are data after/i, '压缩包已损坏或不完整，无法完整解压'],
];

function sevenZipFailure(code: number | null, stderr: string, stdout = ''): Error {
  const said = `${stderr}\n${stdout}`;
  if (/wrong password|encrypted/i.test(said)) return new LockedFileError();
  const meaning = SEVEN_ZIP_MEANINGS.find(([sign]) => sign.test(said))?.[1];
  return new Error(meaning ?? `7-Zip 执行失败 (exit ${code})`, { cause: stderr.trim() || stdout.trim() });
}

/** 7-Zip asks for a password when it is told nothing about one. An empty one keeps it from waiting for an answer. */
const passwordArgs = (password?: string): string[] => (password ? ['-sccUTF-8'] : ['-sccUTF-8', '-p']);

/** The password is given as the answer to 7-Zip's question. Other programs could read it on the command line. */
function runSevenZip(
  cmd: string,
  args: string[],
  cwd?: string,
  signal?: AbortSignal,
  password?: string
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ConversionCancelledError());
      return;
    }
    const proc = spawn(cmd, args, { cwd, windowsHide: true });
    let stdout = '';
    let stderr = '';
    let force: NodeJS.Timeout | undefined;
    const onAbort = () => {
      // Wait for close before removing the job's directory. The process may still have files open.
      if (proc.kill('SIGTERM')) force = setTimeout(() => proc.kill('SIGKILL'), 250);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    let failure: Error | undefined;
    proc.stdin.on('error', (error: NodeJS.ErrnoException) => {
      // A listing with unencrypted headers closes stdin without asking for a password.
      if (error.code !== 'EPIPE') failure = error;
    });
    proc.stdin.end(password ? `${password}\n` : '');
    proc.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    proc.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    proc.on('error', (error) => { failure = error; });
    proc.once('close', (code) => {
      clearTimeout(force);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) reject(new ConversionCancelledError());
      else if (failure) reject(failure);
      else if (code === 0) resolve({ stdout, stderr });
      else reject(sevenZipFailure(code, stderr, stdout));
    });
  });
}

/**
 * Security sanitizer after 7-Zip extraction:
 * Removes any symbolic links and verifies every extracted entry resolves strictly inside resolvedRoot.
 * Returns the number of links removed.
 */
async function sanitizeExtractedTree(resolvedRoot: string, currentDir = resolvedRoot): Promise<number> {
  let links = 0;
  const items = await fs.readdir(currentDir, { withFileTypes: true });
  for (const item of items) {
    const full = path.resolve(currentDir, item.name);
    if (!full.startsWith(resolvedRoot + path.sep)) throw new Error('压缩包已损坏或不完整，无法完整解压');
    const lst = await fs.lstat(full);
    if (lst.isSymbolicLink()) {
      await fs.unlink(full);
      links++;
      continue;
    }
    if (lst.isDirectory()) {
      links += await sanitizeExtractedTree(resolvedRoot, full);
    }
  }
  return links;
}

/** A TAR without entries is only zero blocks, which node-tar cannot tell from a file of some other kind. */
async function isEmptyTar(inputPath: string): Promise<boolean> {
  let head = await startOfFile(inputPath, 64 * 1024);
  if (head[0] === 0x1f && head[1] === 0x8b) {
    try {
      head = zlib.gunzipSync(head, { finishFlush: zlib.constants.Z_SYNC_FLUSH, maxOutputLength: 64 * 1024 * 1024 });
    } catch {
      return false;
    }
  }
  return head.length >= 512 && head.every((byte) => byte === 0);
}

interface GzipHeader {
  name?: string;
  modified?: Date;
}

async function readGzipHeader(inputPath: string): Promise<GzipHeader> {
  const handle = await fs.open(inputPath, 'r');
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(4096), 0, 4096, 0);
    const head = buffer.subarray(0, bytesRead);
    if (head.length < 10) return {};
    const seconds = head.readUInt32LE(4);
    const flags = head[3];
    let offset = 10;
    if (flags & 0x04) offset += 2 + head.readUInt16LE(offset); // extra field
    const end = flags & 0x08 ? head.indexOf(0, offset) : -1;
    return {
      name: end > offset ? decodeText(head.subarray(offset, end)) : undefined,
      modified: seconds > 0 ? new Date(seconds * 1000) : undefined,
    };
  } catch {
    return {};
  } finally {
    await handle.close();
  }
}

/** What the file inside a .gz is called: the archive's own name without ".gz", like gunzip does, or the stored name. */
function gzipContentName(archiveName: string, storedName?: string): string {
  const ending = /(?:\.(?:gz|gzip|xz|bz2|zst)|(\.t)(?:xz|bz2?|zst))$/i;
  const fromArchive = ending.test(archiveName) ? path.basename(archiveName).replace(ending, (_all, tar?: string) => (tar ? '.tar' : '')) : '';
  const name = fromArchive || path.win32.basename(storedName ?? '') || path.basename(archiveName);
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/^\.+$|[. ]+$/g, '').slice(0, 200) || 'decompressed.bin';
}

/** These hold a single file, which in most cases is a TAR with all the others. */
const HOLDS_ONE_FILE = new Set(['xz', 'bz2', 'zst']);

/** What Windows calls the encodings that names are found to be in. */
const CODE_PAGES: Partial<Record<string, string>> = { gb18030: '936', big5: '950', shift_jis: '932', 'euc-kr': '949', 'euc-jp': '51932', 'utf-8': '65001' };

/** Tells 7-Zip how names in a ZIP are to be read. On its own it takes them for those of the language of this computer. */
function codePageArgs(directory: ZipDirectoryEntry[]): string[] {
  const names = directory.flatMap((entry) => entry.storedName ?? []);
  if (names.every((name) => name.every((byte) => byte < 0x80))) return [];
  const charset = charsetOfNames(names);
  const codePage = CODE_PAGES[charset] ?? /^windows-(\d+)$/.exec(charset)?.[1];
  return codePage ? [`-mcp=${codePage}`] : [];
}

/** Writes the one file inside to `destination`, and stops when it gets out of hand. */
async function unpackOneFile(inputPath: string, format: string, destination: string, budget: UnpackBudget, signal?: AbortSignal): Promise<void> {
  if (format === 'zst') {
    await pipeline(createReadStream(inputPath), zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 31 } }), budget.meter(), createWriteStream(destination), { signal });
    return;
  }
  const args = ['x', '-y', '-bd', '-so', format === 'xz' ? '-txz' : '-tbzip2', '--', inputPath];
  if (signal?.aborted) throw new ConversionCancelledError();
  const command = await resolveSevenZipCommand();
  if (signal?.aborted) throw new ConversionCancelledError();
  const proc = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let said = '';
  proc.stderr.setEncoding('utf8').on('data', (chunk) => (said += chunk));
  let failure: Error | undefined;
  const ended = new Promise<number | null>((resolve) => {
    proc.on('error', (err) => { failure = err; });
    proc.once('close', resolve);
  });
  // Also cover the interval between stdout closing and process exit.
  let force: NodeJS.Timeout | undefined;
  const stop = () => {
    if (!force && proc.exitCode == null && proc.signalCode == null && proc.kill('SIGTERM')) {
      force = setTimeout(() => proc.kill('SIGKILL'), 250);
    }
  };
  signal?.addEventListener('abort', stop, { once: true });
  let code: number | null;
  try {
    try {
      await pipeline(proc.stdout, budget.meter(), createWriteStream(destination), { signal });
    } catch (err) {
      stop();
      await ended;
      throw signal?.aborted ? new ConversionCancelledError() : failure ?? err;
    }
    code = await ended;
  } finally {
    clearTimeout(force);
    signal?.removeEventListener('abort', stop);
  }
  if (signal?.aborted) throw new ConversionCancelledError();
  if (failure) throw failure;
  if (code !== 0) throw sevenZipFailure(code, said);
}

async function startOfFile(filePath: string, length: number): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(length), 0, length, 0);
    return buffer.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/** Symbolic links are left out. Without them, hard links can only point at files from the same archive. */
async function unpackTar(
  inputPath: string,
  destination: string,
  budget: UnpackBudget,
  modes: EntryModes,
  signal?: AbortSignal
): Promise<{ links: number; refused: number }> {
  const sizes = new Map<string, number>();
  let links = 0;
  let refused = 0;
  try {
    await tar.extract({
      input: createReadStream(inputPath, { signal }),
      cwd: destination,
      preserveOwner: false,
      onwarn: (code) => {
        if (code !== 'TAR_ENTRY_INFO') refused++;
      },
      filter: (name, entry) => {
        const header = entry as tar.ReadEntry;
        const { type, size, linkpath, mode } = header;
        if (type === 'SymbolicLink') {
          links++;
          return false;
        }
        // A hard link takes no space here, but it becomes a full copy in the new archive
        const bytes = type === 'Link' ? (sizes.get(entryKey(linkpath ?? '')) ?? 0) : (size ?? 0);
        budget.add(bytes, 1);
        sizes.set(entryKey(name), bytes);
        if (mode !== undefined && type !== 'Link') {
          modes.set(entryKey(name), mode & 0o777);
          header.mode = mode | (type === 'Directory' ? 0o700 : 0o600);
        }
        return true;
      },
    });
  } catch (err) {
    const { tarCode } = err as { tarCode?: string };
    if (tarCode === 'TAR_BAD_ARCHIVE' && sizes.size === 0 && links === 0 && (await isEmptyTar(inputPath))) return { links, refused };
    if (tarCode === 'TAR_BAD_ARCHIVE' || tarCode === 'TAR_ABORT') {
      throw new Error('压缩包已损坏或不完整，无法完整解压', { cause: err });
    }
    throw err;
  }
  return { links, refused };
}

/** How many entries an archive has, and whether any of them can only be read with a password. */
export async function inspectArchive(archivePath: string, format: string, password?: string): Promise<{ entries?: number; locked?: boolean }> {
  const timeout = AbortSignal.timeout(LONGEST_TRY_MS);
  try {
    if (format === 'zip') {
      const directory = await readZipDirectory(archivePath);
      return { entries: directory.length, locked: directory.some((entry) => entry.locked) };
    }
    const { entries, locked } = await listWithSevenZip(archivePath, password, [], timeout, format);
    return { entries: entries.length, locked: locked.length > 0 };
  } catch (err) {
    if (timeout.aborted) throw new Error('读取压缩包目录超时，无法确定是否需要密码', { cause: err });
    if (err instanceof LockedFileError) return { locked: true };
    throw err;
  }
}

const LONGEST_TRY_MS = 20_000;
const LONGEST_TEST_MS = 60 * 60_000;

/** To test everything inside takes as long as to unpack it: some kinds do 10 MB a second, old computers a good deal less. The key of every file takes a moment, too. */
const testTime = (entries: ArchiveEntryInfo[]): number => {
  const megabytes = entries.reduce((sum, entry) => sum + entry.size, 0) / 1_000_000;
  return Math.min(LONGEST_TEST_MS, LONGEST_TRY_MS + Math.floor(megabytes + entries.length / 200) * 1000);
};

/** A listing alone cannot confirm access to the contents. */
export async function verifyArchivePassword(
  archivePath: string, format: string, password: string, cancel?: AbortSignal
): Promise<{ entries: number } | null> {
  let timeout = AbortSignal.timeout(LONGEST_TRY_MS);
  let signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  try {
    const codePage = codePageArgs(format === 'zip' ? await readZipDirectory(archivePath) : []);
    const { entries } = await listWithSevenZip(archivePath, password, codePage, signal, format);
    const cmd = await resolveSevenZipCommand(format);
    if (signal.aborted) throw new ConversionCancelledError();
    timeout = AbortSignal.timeout(testTime(entries));
    signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
    // Test every member, including archives containing files protected by different passwords.
    const { stdout } = await runSevenZip(cmd, ['t', '-y', '-bd', ...passwordArgs(password), ...codePage, '--', archivePath], undefined, signal, password);
    if (signal.aborted) throw new ConversionCancelledError();
    if (/No files to process/.test(stdout) && entries.some((entry) => !entry.isDir)) throw new Error('压缩包内容未通过验证');
    return { entries: entries.length };
  } catch (err) {
    if (cancel?.aborted) throw new ConversionCancelledError();
    if (timeout.aborted) throw new Error('压缩包验证超时，文件仍处于锁定状态', { cause: err });
    if (err instanceof LockedFileError) return null;
    throw err;
  }
}

interface SevenZipListing {
  entries: ArchiveEntryInfo[];
  /** Symbolic links, the way 7-Zip spells their paths. */
  links: string[];
  /** Files that need a password, spelled the same way. */
  locked: Array<{ path: string; size: number }>;
}

export async function listWithSevenZip(
  archivePath: string,
  password?: string,
  codePage: string[] = [],
  signal?: AbortSignal,
  format?: string
): Promise<SevenZipListing> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const cmd = await resolveSevenZipCommand(format);
  const { stdout } = await runSevenZip(cmd, ['l', '-slt', ...passwordArgs(password), ...codePage, '--', archivePath], undefined, signal, password);
  const entries: ArchiveEntryInfo[] = [];
  const links: string[] = [];
  const locked: SevenZipListing['locked'] = [];
  const blocks = stdout.split(/\r?\n\r?\n+/);
  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    let entryPath = '';
    let size = 0;
    let compressedSize: number | undefined;
    let isDir = false;
    let hasFields = false;
    let rawPath = '';
    let isLink = false;
    let isLocked = false;
    for (const line of lines) {
      const m = line.match(/^([A-Za-z ]+)\s*=\s*(.*)$/);
      if (!m) continue;
      const k = m[1].trim();
      const v = m[2].trim();
      if (k === 'Path') {
        rawPath = v;
        entryPath = v.replace(/\\/g, '/');
        hasFields = true;
      } else if (k === 'Size' && /^\d+$/.test(v)) {
        size = Number(v);
      } else if (k === 'Packed Size' && /^\d+$/.test(v)) {
        compressedSize = Number(v);
      } else if (k === 'Folder' && v === '+') {
        isDir = true;
      } else if (k === 'Symbolic Link' && v) {
        isLink = true;
      } else if (k === 'Encrypted' && v === '+') {
        isLocked = true;
      } else if (k === 'Attributes') {
        // Windows letters first ("D", "RHSA", "L" for links), then a Unix mode such as "drwxr-xr-x"
        if (/^[A-Z]*D|(^|\s)d[r-][w-]/.test(v)) isDir = true;
        if (/^[A-Z]*L|(^|\s)l[r-][w-]/.test(v)) isLink = true;
      }
    }
    if (hasFields && entryPath && path.resolve(entryPath) !== path.resolve(archivePath)) {
      entries.push({
        name: isDir && !entryPath.endsWith('/') ? `${entryPath}/` : entryPath,
        size,
        compressedSize,
        isDir,
      });
      if (isLink) links.push(rawPath);
      if (isLocked) locked.push({ path: rawPath, size });
    }
  }
  return { entries, links, locked };
}

async function listEntriesRecursive(baseDir: string, currentDir = baseDir): Promise<ArchiveEntryInfo[]> {
  const entries: ArchiveEntryInfo[] = [];
  const items = await fs.readdir(currentDir, { withFileTypes: true });
  for (const item of items) {
    const fullPath = path.join(currentDir, item.name);
    const rel = path.relative(baseDir, fullPath).replace(/\\/g, '/');
    if (item.isDirectory()) {
      entries.push({ name: `${rel}/`, size: 0, isDir: true });
      const children = await listEntriesRecursive(baseDir, fullPath);
      entries.push(...children);
    } else {
      const st = await fs.stat(fullPath);
      entries.push({ name: rel, size: st.size, isDir: false });
    }
  }
  return entries;
}

export async function packSingleFileToArchive(
  inputPath: string,
  originalName: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<ArchiveConvertResult> {
  const level = Math.min(9, Math.max(1, options.compressionLevel ?? 6));
  onProgress?.(25, `正在把 ${originalName} 打成 ${targetFormat.toUpperCase()}`);
  const source = await fs.stat(inputPath);

  if (targetFormat === 'gz') {
    await pipeline(createReadStream(inputPath), zlib.createGzip({ level }), createWriteStream(outputPath), { signal });
    onProgress?.(100, 'Gzip 压缩完成');
    return {
      outputPath,
      engineUsed: 'Node zlib (gzip)',
      metadata: { entries: 1, format: 'GZ' },
      archiveEntries: [
        { name: originalName, size: source.size, compressedSize: (await fs.stat(outputPath)).size, isDir: false },
      ],
      commandSummary: `gzip -${level} ${originalName}`,
    };
  }

  if (targetFormat === 'zip') {
    const zip = new JSZip();
    zip.file(originalName, lazyFileStream(inputPath), {
      date: zipDate(source.mtime),
      unixPermissions: 0o100000 | (process.platform === 'win32' ? 0o644 : source.mode & 0o777),
      compression: 'DEFLATE',
      compressionOptions: { level },
    });
    await writeZip(zip, outputPath, signal);
    onProgress?.(100, 'ZIP 归档完成');
    return {
      outputPath,
      engineUsed: 'JSZip (DEFLATE)',
      metadata: { entries: 1, format: 'ZIP' },
      archiveEntries: [
        { name: originalName, size: source.size, compressedSize: (await fs.stat(outputPath)).size, isDir: false },
      ],
      commandSummary: `zip -${level} ${originalName}`,
    };
  }

  // tar, targz, or 7z
  const stageDir = await fs.mkdtemp(path.join(tempDir, 'stage-'));
  try {
    const safeName = path.basename(originalName);
    await fs.copyFile(inputPath, path.join(stageDir, safeName));
    await fs.utimes(path.join(stageDir, safeName), source.atime, source.mtime);
    if (targetFormat === '7z') {
      const cmd = await resolveSevenZipCommand();
      await runSevenZip(cmd, sevenZipPackArgs(outputPath, level), stageDir, signal);
      onProgress?.(100, '7Z 归档完成');
      return {
        outputPath,
        engineUsed: '7-Zip (LZMA2)',
        metadata: { entries: 1, format: '7Z' },
        archiveEntries: [{ name: safeName, size: source.size, isDir: false }],
        commandSummary: `7z a -t7z -mx=${level} ${safeName}`,
      };
    }
    await writeTar(stageDir, [safeName], outputPath, targetFormat === 'targz' ? level : null, signal);
    onProgress?.(100, `${targetFormat.toUpperCase()} 归档完成`);
    return {
      outputPath,
      engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
      metadata: { entries: 1, format: targetFormat.toUpperCase() },
      archiveEntries: [{ name: safeName, size: source.size, isDir: false }],
      commandSummary: `tar -c${targetFormat === 'targz' ? 'z' : ''}f -> ${targetFormat}`,
    };
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

export async function convertArchive(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal,
  originalName = '',
  password?: string
): Promise<ArchiveConvertResult> {
  if (signal?.aborted) throw new ConversionCancelledError();
  const level = Math.min(9, Math.max(1, options.compressionLevel ?? 6));
  const modes: EntryModes = new Map();
  const extractDir = await fs.mkdtemp(path.join(tempDir, 'extract-'));
  try {
    const resolvedExtractRoot = path.resolve(extractDir);
    const budget = new UnpackBudget((await fs.stat(inputPath)).size);
    let skippedLinks = 0;
    let skippedEntries = 0;
    const directory = sourceFormat === 'zip' ? await readZipDirectory(inputPath) : [];
    const bySevenZip = usesSevenZip(sourceFormat) || directory.some((entry) => entry.locked);
    if (signal?.aborted) throw new ConversionCancelledError();
    onProgress?.(20, '正在解压');

    if (sourceFormat === 'zip' && !bySevenZip) {
      const buf = await fs.readFile(inputPath);
      const zip = await JSZip.loadAsync(buf, zipReadOptions(directory));
      for (const [entryName, obj] of Object.entries(zip.files)) {
        budget.add(0, 1);
        if (typeof obj.unixPermissions === 'number' && (obj.unixPermissions & 0o170000) === 0o120000) {
          skippedLinks++;
          continue;
        }
        // Defend against both relative (../) and Windows/POSIX absolute (C:\..., /etc/...) Zip Slip paths
        const cleanedEntry = entryName.replace(/^[a-zA-Z]:/, '').replace(/^[/\\]+/, '');
        const safeRel = path.normalize(cleanedEntry).replace(/^(\.\.(\/|\\|$))+/, '');
        if (!safeRel || safeRel === '.') continue;
        const dest = path.resolve(resolvedExtractRoot, safeRel);
        if (!dest.startsWith(resolvedExtractRoot + path.sep)) {
          continue;
        }
        if (obj.dir) {
          await fs.mkdir(dest, { recursive: true });
        } else {
          await fs.mkdir(path.dirname(dest), { recursive: true });
          let crc = 0;
          const checked = async function* (chunks: AsyncIterable<Buffer>) {
            for await (const chunk of chunks) {
              crc = zlib.crc32(chunk, crc);
              yield chunk;
            }
          };
          await pipeline(obj.nodeStream() as Readable, budget.meter(), checked, createWriteStream(dest), { signal });
          // JSZip knows what the content should add up to, but does not look
          const expected = (obj as unknown as { _data?: { crc32?: number } })._data?.crc32;
          if (typeof expected === 'number' && expected >>> 0 !== crc) throw new Error('压缩包已损坏或不完整，无法完整解压');
          const modified = fromZipDate(obj.date);
          if (!Number.isNaN(modified.getTime())) await fs.utimes(dest, modified, modified);
        }
        if (typeof obj.unixPermissions === 'number' && (obj.unixPermissions & 0o777) !== 0) {
          modes.set(entryKey(path.relative(resolvedExtractRoot, dest).replace(/\\/g, '/')), obj.unixPermissions & 0o777);
        }
      }
    } else if (LISTED_BY_SEVEN_ZIP.has(sourceFormat) || sourceFormat === 'zip') {
      if (sourceFormat === 'zip' && !password) throw new LockedFileError();
      const cmd = await resolveSevenZipCommand(sourceFormat);
      const codePage = codePageArgs(directory);
      const { entries: listed, links } = await listWithSevenZip(inputPath, password, codePage, signal, sourceFormat);
      for (const entry of listed) budget.add(entry.size, 1);
      // 7-Zip gives up on links that lead outside, and on every link when Windows does not allow the user to create them
      const linkList = `${extractDir}.links.txt`;
      if (links.length > 0) await fs.writeFile(linkList, links.join('\n'), 'utf-8');
      const exclude = links.length > 0 ? ['-spd', '-scsUTF-8', `-x@${linkList}`] : [];
      try {
        await runSevenZip(cmd, ['x', '-y', '-bd', ...passwordArgs(password), ...codePage, `-o${resolvedExtractRoot}`, ...exclude, '--', inputPath], undefined, signal, password);
      } finally {
        await fs.rm(linkList, { force: true });
      }
      skippedLinks = links.length + (await sanitizeExtractedTree(resolvedExtractRoot));
    } else if (sourceFormat === 'tar' || sourceFormat === 'targz') {
      const { links, refused } = await unpackTar(inputPath, extractDir, budget, modes, signal);
      skippedLinks = links + (await sanitizeExtractedTree(resolvedExtractRoot));
      skippedEntries = refused;
    } else if (HOLDS_ONE_FILE.has(sourceFormat)) {
      const unpacked = `${extractDir}.content`;
      const name = gzipContentName(originalName);
      try {
        await unpackOneFile(inputPath, sourceFormat, unpacked, budget, signal);
        if (/\.tar$/i.test(name) || isTarHeader(await startOfFile(unpacked, 512))) {
          const { links, refused } = await unpackTar(unpacked, extractDir, new UnpackBudget((await fs.stat(unpacked)).size), modes, signal);
          skippedLinks = links + (await sanitizeExtractedTree(resolvedExtractRoot));
          skippedEntries = refused;
        } else {
          await fs.rename(unpacked, path.join(extractDir, name));
        }
      } finally {
        await fs.rm(unpacked, { force: true });
      }
    } else if (sourceFormat === 'gz') {
      const header = await readGzipHeader(inputPath);
      const unpacked = path.join(extractDir, gzipContentName(originalName, header.name));
      await pipeline(createReadStream(inputPath), zlib.createGunzip(), budget.meter(), createWriteStream(unpacked), { signal });
      if (header.modified) await fs.utimes(unpacked, header.modified, header.modified);
      if (targetFormat === 'txt') {
        const { size } = await fs.stat(unpacked);
        if (size > MAX_TEXT_BYTES) throw new Error(`解压后有 ${Math.round(size / 1024 / 1024)} MB，太大，无法作为文本处理`);
        const text = decodeText(await fs.readFile(unpacked));
        await fs.writeFile(outputPath, text, 'utf-8');
        onProgress?.(100, 'Gzip 解压为文本完成');
        return {
          outputPath,
          engineUsed: 'Node zlib (gunzip)',
          metadata: { chars: text.length, format: 'TXT' },
          textPreview: startOf(text, 10_000),
          commandSummary: 'gunzip -> txt',
        };
      }
    }

    const warnings: string[] = [];
    if (skippedLinks > 0) warnings.push(`压缩包里有 ${skippedLinks} 个符号链接（快捷方式），未保留`);
    if (skippedEntries > 0) warnings.push(`压缩包里有 ${skippedEntries} 个条目的路径不安全或无法写入，已跳过`);
    const entries = await listEntriesRecursive(extractDir);
    onProgress?.(60, `正在把 ${entries.length} 个文件打成 ${targetFormat.toUpperCase()}`);

    if (targetFormat === 'json') {
      const manifest = JSON.stringify({ sourceFormat, totalEntries: entries.length, entries }, null, 2);
      await fs.writeFile(outputPath, manifest, 'utf-8');
      onProgress?.(100, '归档清单导出完成');
      return {
        outputPath,
        engineUsed: bySevenZip ? '7-Zip + Mutabo Inspector' : 'Mutabo Archive Inspector',
        metadata: { entries: entries.length, format: 'JSON' },
        textPreview: startOf(manifest, 10_000),
        archiveEntries: entries,
        warnings,
        commandSummary: `archive-inspect (${entries.length} entries)`,
      };
    }

    if (targetFormat === '7z') {
      const cmd = await resolveSevenZipCommand();
      await fs.rm(outputPath, { force: true });
      if (process.platform !== 'win32') {
        for (const { name, isDir } of entries) {
          const mode = modes.get(entryKey(name));
          if (mode !== undefined) await fs.chmod(path.join(extractDir, name), mode | (isDir ? 0o700 : 0o400));
        }
      }
      await runSevenZip(cmd, sevenZipPackArgs(outputPath, level), extractDir, signal);
      onProgress?.(100, '7Z 重打包完成');
      return {
        outputPath,
        engineUsed: '7-Zip (LZMA2)',
        metadata: { entries: entries.length, format: '7Z' },
        archiveEntries: entries,
        warnings,
        commandSummary: `${sourceFormat} -> 7z -mx=${level} (${entries.length} items)`,
      };
    }

    if (targetFormat === 'zip') {
      if (entries.length > MAX_ZIP_ENTRIES) {
        throw new Error(`共有 ${entries.length} 个条目，超过 ZIP 的上限 ${MAX_ZIP_ENTRIES}，请改用 7Z 或 TAR.GZ`);
      }
      const zip = new JSZip();
      const parents = new Set(entries.map((e) => path.posix.dirname(e.name)));
      for (const e of entries) {
        if (!e.isDir) {
          const stat = await fs.stat(path.join(extractDir, e.name));
          zip.file(e.name, lazyFileStream(path.join(extractDir, e.name)), {
            date: zipDate(stat.mtime),
            unixPermissions: 0o100000 | (modes.get(e.name) ?? (process.platform === 'win32' ? 0o644 : stat.mode & 0o777)),
            createFolders: false,
            compression: 'DEFLATE',
            compressionOptions: { level },
          });
        } else if (!parents.has(e.name.replace(/\/$/, ''))) {
          // Folders with content exist through their files
          zip.file(e.name, null, { dir: true, createFolders: false, date: zipDate(), unixPermissions: 0o40000 | (modes.get(entryKey(e.name)) ?? 0o755) });
        }
      }
      await writeZip(zip, outputPath, signal);
      onProgress?.(100, 'ZIP 重打包完成');
      return {
        outputPath,
        engineUsed: bySevenZip ? '7-Zip + JSZip (DEFLATE)' : 'JSZip (DEFLATE)',
        metadata: { entries: entries.length, format: 'ZIP' },
        archiveEntries: entries,
        warnings,
        commandSummary: `${sourceFormat} -> zip (${entries.length} items)`,
      };
    }

    if (targetFormat === 'gz') {
      await pipeline(createReadStream(inputPath), zlib.createGzip({ level }), createWriteStream(outputPath), { signal });
      onProgress?.(100, 'Gzip 压缩完成');
      return {
        outputPath,
        engineUsed: 'Node zlib (gzip)',
        metadata: { entries: entries.length, format: 'GZ' },
        archiveEntries: entries,
        commandSummary: `${sourceFormat} -> gz`,
      };
    }

    // tar or targz
    const topItems = await fs.readdir(extractDir);
    if (topItems.length === 0) {
      // Emit a valid empty POSIX TAR archive (two 512-byte zero blocks), optionally gzipped
      const emptyTar = Buffer.alloc(1024, 0);
      const finalBuf = targetFormat === 'targz' ? await gzip(emptyTar, { level }) : emptyTar;
      await fs.writeFile(outputPath, finalBuf);
      onProgress?.(100, `空 ${targetFormat.toUpperCase()} 归档生成完成`);
      return {
        outputPath,
        engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
        metadata: { entries: 0, format: targetFormat.toUpperCase() },
        archiveEntries: [],
        warnings,
        commandSummary: `${sourceFormat} -> ${targetFormat} (0 items)`,
      };
    }
    await writeTar(extractDir, topItems, outputPath, targetFormat === 'targz' ? level : null, signal, modes);
    onProgress?.(100, `${targetFormat.toUpperCase()} 归档完成`);
    return {
      outputPath,
      engineUsed: targetFormat === 'targz' ? 'node-tar + gzip' : 'node-tar',
      metadata: { entries: entries.length, format: targetFormat.toUpperCase() },
      archiveEntries: entries,
      warnings,
      commandSummary: `${sourceFormat} -> ${targetFormat} (${entries.length} items)`,
    };
  } finally {
    await fs.rm(extractDir, { recursive: true, force: true, maxRetries: 5 });
  }
}

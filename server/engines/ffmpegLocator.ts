import fs from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import type { PinnedDownload } from './pinnedDownload.js';
import { fetchUnpacker } from './sevenZipLocator.js';
import { putInPlace, runUnpacker, ToolInstaller } from './toolInstaller.js';

export type FfmpegSourceKind = 'managed' | 'bundled' | 'system' | 'missing';

const FFMPEG_VERSION = '9.1';

/** The official static build. */
function ffmpegBuild(kind: '7z' | 'zip', sha256: string): PinnedDownload {
  const fileName = `ffmpeg-${FFMPEG_VERSION}-essentials_build.${kind}`;
  return {
    fileName,
    sha256,
    mirrors: [
      `https://www.gyan.dev/ffmpeg/builds/packages/${fileName}`,
      `https://github.com/GyanD/codexffmpeg/releases/download/${FFMPEG_VERSION}/${fileName}`,
    ],
  };
}

/** 35 MB, but it takes another program to open it. */
export const WIN_FFMPEG_7Z = ffmpegBuild('7z', '835b9a733445ba7a56a37a26cf7bde84e2f3ce7da2a8ec984276bb2abb1b922c');
/** 113 MB, for computers that do not get or do not run that program. */
export const WIN_FFMPEG_ZIP = ffmpegBuild('zip', 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd');

let managedBinDir =
  process.env.MUTABO_BIN_DIR ||
  path.join(os.homedir(), '.mutabo', 'bin');

let bundledBinDir: string | null = null;

export function configureFfmpegDirectories(opts: { managedDir?: string; bundledDir?: string }): void {
  if (opts.managedDir) managedBinDir = opts.managedDir;
  if (opts.bundledDir) bundledBinDir = opts.bundledDir;
}

export function getManagedBinDir(): string {
  return managedBinDir;
}

function exeName(base: 'ffmpeg' | 'ffprobe'): string {
  return process.platform === 'win32' ? `${base}.exe` : base;
}

export function resolveBinaryWithSource(base: 'ffmpeg' | 'ffprobe'): {
  command: string;
  source: FfmpegSourceKind;
} {
  const filename = exeName(base);

  // 1. User-managed self-contained bin directory
  const managedPath = path.join(managedBinDir, filename);
  if (existsSync(managedPath)) {
    return { command: managedPath, source: 'managed' };
  }

  // 2. App-bundled resources/bin directory (if packaged alongside Electron app)
  const electronResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const bundledCandidates = [
    bundledBinDir ? path.join(bundledBinDir, filename) : null,
    electronResourcesPath ? path.join(electronResourcesPath, 'bin', filename) : null,
  ].filter((p): p is string => Boolean(p));

  for (const candidate of bundledCandidates) {
    if (existsSync(candidate)) {
      return { command: candidate, source: 'bundled' };
    }
  }

  // 3. System PATH fallback
  return { command: base, source: 'system' };
}

export function resolveFfmpegCommand(): string {
  return resolveBinaryWithSource('ffmpeg').command;
}

export function resolveFfprobeCommand(): string {
  return resolveBinaryWithSource('ffprobe').command;
}

/** The pinned ZIP has a versioned root. Only write these three flat names to the private staging directory. */
export async function extractFfmpegZip(archive: string, target: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await fs.readFile(archive, { signal }));
  const files = ['ffprobe.exe', 'ffmpeg.exe', 'LICENSE'].map((name) => {
    const matches = Object.values(zip.files).filter((entry) => !entry.dir && path.win32.basename(entry.name).toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) throw new Error(`Expected one ${name} in the FFmpeg ZIP, found ${matches.length}`);
    return { name, entry: matches[0] };
  });
  for (const { name, entry } of files) {
    signal.throwIfAborted();
    await pipeline(entry.nodeStream(), createWriteStream(path.join(target, name)), { signal });
  }
}

/** On-demand FFmpeg for Windows computers that have none: the official static build, without anything around it. */
export const ffmpegInstaller = new ToolInstaller('ffmpeg', () => managedBinDir, async (context) => {
  if (process.platform !== 'win32') {
    throw new Error('自动下载目前仅支持 Windows 静态包，macOS/Linux 请通过 Homebrew 或包管理器安装 ffmpeg');
  }
  const { stageDir, signal } = context;
  const unpacked = path.join(stageDir, 'unpacked');
  await fs.mkdir(unpacked, { recursive: true });
  try {
    const unpacker = await fetchUnpacker(context, 2, 6);
    const archive = await context.download(WIN_FFMPEG_7Z, 6, 85);
    await runUnpacker(unpacker, ['e', '-y', '-bd', `-o${unpacked}`, archive, '-r', 'ffmpeg.exe', 'ffprobe.exe', 'LICENSE'], signal);
  } catch (err) {
    if (signal.aborted) throw err;
    const archive = await context.download(WIN_FFMPEG_ZIP, 6, 85);
    await extractFfmpegZip(archive, unpacked, signal);
  }
  context.report(95);
  await putInPlace(unpacked, managedBinDir, { 'ffprobe.exe': 'ffprobe.exe', 'ffmpeg.exe': 'ffmpeg.exe', LICENSE: 'FFmpeg-License.txt' });
});

/** The version to change to, when the one that Mutabo fetched before is an older one. */
export function ffmpegUpdate(source: FfmpegSourceKind | undefined, version: string | undefined): string | undefined {
  const installed = /version (\d[\w.]*)/.exec(version ?? '')?.[1];
  return source === 'managed' && installed && installed !== FFMPEG_VERSION ? FFMPEG_VERSION : undefined;
}

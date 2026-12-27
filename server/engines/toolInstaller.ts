import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { downloadPinned, type PinnedDownload } from './pinnedDownload.js';
import { renameWhenFree } from './safeFiles.js';

export interface InstallState {
  status: 'idle' | 'working' | 'done' | 'error';
  /** In percent. */
  progress: number;
  downloadedBytes?: number;
  totalBytes?: number;
}

export interface InstallContext {
  /** Only for this installation. Half a download stays there for the next attempt. */
  stageDir: string;
  signal: AbortSignal;
  report(progress: number): void;
  /** Returns the path of the downloaded file. Its share of the progress goes from `from` to `to`. */
  download(file: PinnedDownload, from: number, to: number): Promise<string>;
}

export class InstallCancelledError extends Error {
  constructor() {
    super('已取消安装');
  }
}

const STAGE_PREFIX = '.download-';
const STALE_MS = 3 * 24 * 60 * 60 * 1000;

/** Fetches a program into Mutabo's own folder. No administrator rights are needed, and nothing else on the computer changes. */
export class ToolInstaller<T> {
  state: InstallState = { status: 'idle', progress: 0 };
  private running: { result: Promise<T>; abort: AbortController } | null = null;

  constructor(
    private readonly name: string,
    private readonly binDir: () => string,
    private readonly install: (context: InstallContext) => Promise<T>
  ) {}

  start(): Promise<T> {
    if (!this.running) {
      const abort = new AbortController();
      this.running = { abort, result: this.run(abort.signal).finally(() => (this.running = null)) };
    }
    return this.running.result;
  }

  cancel(): void {
    this.running?.abort.abort(new InstallCancelledError());
  }

  private async run(signal: AbortSignal): Promise<T> {
    const stageDir = path.join(this.binDir(), `${STAGE_PREFIX}${this.name}`);
    const report = (progress: number, bytes: Partial<InstallState> = {}): void => {
      this.state = { status: 'working', progress: Math.round(progress), ...bytes };
    };
    report(1);
    try {
      await fs.mkdir(stageDir, { recursive: true });
      const result = await this.install({
        stageDir,
        signal,
        report,
        download: async (file, from, to) => {
          const dest = path.join(stageDir, file.fileName);
          await downloadPinned(file, dest, {
            signal,
            onChunk: (downloadedBytes, totalBytes) =>
              report(from + (to - from) * (totalBytes ? downloadedBytes / totalBytes : 0.5), { downloadedBytes, totalBytes }),
          });
          return dest;
        },
      });
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
      this.state = { status: 'done', progress: 100 };
      return result;
    } catch (err) {
      this.state = { status: 'error', progress: 0 };
      if (!signal.aborted) throw err;
      await fs.rm(stageDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
      throw signal.reason;
    }
  }
}

/** Takes away what is left of downloads that nobody went on with. */
export async function clearOldDownloads(binDir: string): Promise<void> {
  for (const name of await fs.readdir(binDir).catch(() => [])) {
    const isOurs = name.startsWith(STAGE_PREFIX);
    if (!isOurs && !/^(\.7z-stage-\d+|ffmpeg-download-\d+\.zip)$/.test(name)) continue; // the latter up to 2.3.0
    const target = path.join(binDir, name);
    const { mtimeMs } = await fs.stat(target).catch(() => ({ mtimeMs: Date.now() }));
    if (!isOurs || Date.now() - mtimeMs > STALE_MS) await fs.rm(target, { recursive: true, force: true }).catch(() => {});
  }
}

export function runUnpacker(program: string, args: string[], signal: AbortSignal, env: Record<string, string> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const proc = spawn(program, args, { windowsHide: true, signal, env: { ...process.env, ...env } });
    let errors = '';
    proc.stdout.resume();
    proc.stderr.on('data', (data) => (errors += data));
    proc.on('error', reject);
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(errors.trim() || `exit ${code}`))));
  });
}

/** Puts the unpacked files in place, also over those of an earlier version. */
export async function putInPlace(unpackedDir: string, binDir: string, files: Record<string, string>): Promise<void> {
  for (const [from, to] of Object.entries(files)) {
    if (!existsSync(path.join(unpackedDir, from))) {
      if (/^license/i.test(from)) continue;
      throw new Error(`下载的安装包里没有 ${from}`);
    }
    try {
      await renameWhenFree(path.join(unpackedDir, from), path.join(binDir, to));
    } catch (err) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      throw new Error(`${to} 正在使用，换不了。等正在进行的转换结束后再试`, { cause: err });
    }
  }
}

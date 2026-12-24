import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type SevenZipSourceKind = 'managed' | 'bundled' | 'system' | 'missing';

export interface SevenZipInstallProgress {
  status: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'error';
  progress: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
}

export interface SevenZipDetection {
  available: boolean;
  version?: string;
  source: SevenZipSourceKind;
  command: string;
}

const SEVEN_ZIP_VERSION = '26.06';

interface PinnedDownload {
  fileName: string;
  sha256: string;
}

/** Standalone unpacker used only to open the official installer package. */
const WIN_7ZR: PinnedDownload = {
  fileName: '7zr.exe',
  sha256: 'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc',
};
/** Official full build. Unlike the "extra" package's 7za.exe, its 7z.dll can read RAR archives. */
const WIN_7ZIP_SETUP: PinnedDownload = {
  fileName: `7z${SEVEN_ZIP_VERSION.replace('.', '')}-x64.exe`,
  sha256: '9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec',
};

/** These mirrors keep old versions available, and the pinned hash makes it irrelevant which one answers. */
function mirrorsFor({ fileName }: PinnedDownload): string[] {
  const mirrors = [
    `https://github.com/ip7z/7zip/releases/download/${SEVEN_ZIP_VERSION}/${fileName}`,
    `https://sourceforge.net/projects/sevenzip/files/7-Zip/${SEVEN_ZIP_VERSION}/${fileName}/download`,
  ];
  // 7-zip.org serves whatever build is current under the plain name 7zr.exe, which can never match a pinned hash
  if (fileName !== WIN_7ZR.fileName) mirrors.push(`https://www.7-zip.org/a/${fileName}`);
  return mirrors;
}

const DOWNLOAD_TIMEOUT_MS = 90_000;

let managedBinDir =
  process.env.MORPHO_BIN_DIR ||
  path.join(os.homedir(), '.morpho', 'bin');

let bundledBinDir: string | null = null;
let cachedDetection: SevenZipDetection | null = null;

export function configureSevenZipDirectories(opts: { managedDir?: string; bundledDir?: string }): void {
  if (opts.managedDir) managedBinDir = opts.managedDir;
  if (opts.bundledDir) bundledBinDir = opts.bundledDir;
  cachedDetection = null;
}

export function resetSevenZipCache(): void {
  cachedDetection = null;
}

interface SevenZipCandidate {
  command: string;
  source: SevenZipSourceKind;
}

function getCandidates(): SevenZipCandidate[] {
  const isWindows = process.platform === 'win32';
  const names = isWindows ? ['7z.exe', '7za.exe'] : ['7zz', '7z', '7za'];
  const inDir = (dir: string, source: SevenZipSourceKind): SevenZipCandidate[] =>
    names.map((n) => ({ command: path.join(dir, n), source })).filter((c) => existsSync(c.command));

  const electronResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const bundledDirs = [bundledBinDir, electronResourcesPath ? path.join(electronResourcesPath, 'bin') : null].filter(
    (p): p is string => Boolean(p)
  );
  const systemDirs = isWindows
    ? [
        path.join(process.env.ProgramFiles || 'C:\\Program Files', '7-Zip'),
        path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', '7-Zip'),
        'C:\\ProgramData\\chocolatey\\bin',
      ]
    : [];

  const envPath = process.env.MORPHO_7Z_PATH;
  const explicit: SevenZipCandidate[] = envPath && existsSync(envPath) ? [{ command: envPath, source: 'managed' }] : [];
  const discovered: SevenZipCandidate[] = [
    ...inDir(managedBinDir, 'managed'),
    ...bundledDirs.flatMap((d) => inDir(d, 'bundled')),
    ...systemDirs.flatMap((d) => inDir(d, 'system')),
    ...(isWindows ? ['7z', '7za'] : ['7z', '7zz', '7za']).map((command) => ({ command, source: 'system' as const })),
  ];

  // The reduced 7za build cannot open RAR, so any full 7-Zip wins over it regardless of where it lives
  const isReduced = (c: SevenZipCandidate) => /^7za(\.exe)?$/i.test(path.basename(c.command));
  return [...explicit, ...discovered.filter((c) => !isReduced(c)), ...discovered.filter(isReduced)];
}

async function probeSevenZipCommand(cmd: string): Promise<{ ok: boolean; version?: string }> {
  return new Promise((resolve) => {
    try {
      const proc = spawn(cmd, ['i'], { windowsHide: true });
      let out = '';
      proc.stdout.on('data', (d) => (out += d.toString()));
      proc.stderr.on('data', (d) => (out += d.toString()));
      const timer = setTimeout(() => {
        try {
          proc.kill();
        } catch {}
        resolve({ ok: false });
      }, 4000);
      proc.on('error', () => {
        clearTimeout(timer);
        resolve({ ok: false });
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) {
          const firstLine =
            out
              .split(/\r?\n/)
              .map((l) => l.trim())
              .find((l) => /7-zip/i.test(l)) || out.trim().split(/\r?\n/)[0];
          resolve({ ok: true, version: firstLine?.slice(0, 96) });
        } else {
          resolve({ ok: false });
        }
      });
    } catch {
      resolve({ ok: false });
    }
  });
}

export async function detectSevenZip(forceRefresh = false): Promise<SevenZipDetection> {
  // A negative result is never cached: the user may install 7-Zip while Morpho is running
  if (cachedDetection?.available && !forceRefresh) return cachedDetection;

  const tried = new Set<string>();
  for (const entry of getCandidates()) {
    if (tried.has(entry.command)) continue;
    tried.add(entry.command);
    const res = await probeSevenZipCommand(entry.command);
    if (res.ok) {
      cachedDetection = {
        available: true,
        version: res.version,
        source: entry.source,
        command: entry.command,
      };
      return cachedDetection;
    }
  }

  cachedDetection = {
    available: false,
    source: 'missing',
    command: '7z',
  };
  return cachedDetection;
}

export async function resolveSevenZipCommand(): Promise<string> {
  const det = await detectSevenZip();
  if (!det.available) {
    throw new Error('未检测到 7-Zip 引擎，请在「设置 → 引擎状态」一键下载或安装 7-Zip 后重试');
  }
  return det.command;
}

let activeInstallPromise: Promise<{ sevenZipPath: string }> | null = null;
let lastInstallState: SevenZipInstallProgress = {
  status: 'idle',
  progress: 0,
  message: '',
};

export function getSevenZipInstallState(): SevenZipInstallProgress {
  return { ...lastInstallState };
}

async function downloadPinned(
  file: PinnedDownload,
  destPath: string,
  onChunk?: (downloaded: number, total?: number) => void
): Promise<void> {
  const failures: string[] = [];
  for (const url of mirrorsFor(file)) {
    try {
      const resp = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
      if (!resp.ok || !resp.body) throw new Error(`HTTP ${resp.status}`);
      const total = Number(resp.headers.get('content-length') || 0) || undefined;
      const hash = createHash('sha256');
      let downloaded = 0;
      const body = Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream);
      body.on('data', (chunk: Buffer) => {
        hash.update(chunk);
        downloaded += chunk.length;
        onChunk?.(downloaded, total);
      });
      await pipeline(body, createWriteStream(destPath));
      if (hash.digest('hex') !== file.sha256) throw new Error('SHA-256 校验不匹配');
      return;
    } catch (err) {
      failures.push(`${new URL(url).hostname}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  throw new Error(`无法下载 ${file.fileName}（${failures.join('；')}）`);
}

/**
 * On-demand 7-Zip (full 7z.exe + 7z.dll, including RAR support) for Windows. The official installer package is
 * unpacked with 7zr.exe rather than executed, so no administrator rights are needed.
 */
export async function installManagedSevenZip(
  onProgress?: (state: SevenZipInstallProgress) => void
): Promise<{ sevenZipPath: string }> {
  if (activeInstallPromise) return activeInstallPromise;

  const report = (state: SevenZipInstallProgress) => {
    lastInstallState = state;
    onProgress?.(state);
  };

  activeInstallPromise = (async () => {
    if (process.platform !== 'win32') {
      const err = '自动下载目前仅支持 Windows，macOS/Linux 请通过 brew install sevenzip 或 apt install 7zip 安装';
      report({ status: 'error', progress: 0, message: err, error: err });
      throw new Error(err);
    }

    await fs.mkdir(managedBinDir, { recursive: true });
    const stageDir = path.join(managedBinDir, `.7z-stage-${Date.now()}`);
    await fs.mkdir(stageDir, { recursive: true });

    try {
      report({ status: 'downloading', progress: 10, message: '正在下载官方 7-Zip 引导程序 (7zr.exe)...' });
      const bootstrapPath = path.join(stageDir, WIN_7ZR.fileName);
      await downloadPinned(WIN_7ZR, bootstrapPath);

      report({ status: 'downloading', progress: 35, message: `正在下载官方 7-Zip ${SEVEN_ZIP_VERSION}...` });
      const setupPath = path.join(stageDir, WIN_7ZIP_SETUP.fileName);
      await downloadPinned(WIN_7ZIP_SETUP, setupPath, (dl, total) =>
        report({
          status: 'downloading',
          progress: total ? Math.min(72, 35 + Math.round((dl / total) * 37)) : 55,
          message: `正在下载官方 7-Zip ${SEVEN_ZIP_VERSION}...`,
          downloadedBytes: dl,
          totalBytes: total,
        })
      );

      report({ status: 'extracting', progress: 78, message: '正在解压 7z.exe 与 7z.dll 到本地托管目录...' });
      const unpackDir = path.join(stageDir, 'unpacked');
      await fs.mkdir(unpackDir, { recursive: true });

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(bootstrapPath, ['x', '-y', '-bd', `-o${unpackDir}`, setupPath], {
          windowsHide: true,
        });
        let errOut = '';
        proc.stderr.on('data', (d) => (errOut += d.toString()));
        proc.on('error', reject);
        proc.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error(errOut.trim() || `7zr 解压失败 (exit ${code})`));
        });
      });

      for (const file of ['7z.exe', '7z.dll']) {
        const src = path.join(unpackDir, file);
        if (!existsSync(src)) throw new Error(`解压结果中未找到 ${file}`);
        await fs.copyFile(src, path.join(managedBinDir, file));
      }
      await fs.copyFile(path.join(unpackDir, 'License.txt'), path.join(managedBinDir, '7-Zip-License.txt')).catch(() => {});
      const installedExe = path.join(managedBinDir, '7z.exe');

      report({ status: 'verifying', progress: 92, message: '正在验证 7-Zip 引擎可用性...' });
      resetSevenZipCache();
      const verified = await detectSevenZip(true);
      if (!verified.available) {
        throw new Error('已下载 7z.exe，但运行校验失败');
      }

      report({
        status: 'done',
        progress: 100,
        message: `7-Zip 引擎就绪 (${verified.version || '7z'})`,
      });
      return { sevenZipPath: installedExe };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '7-Zip 安装失败';
      report({ status: 'error', progress: 0, message: msg, error: msg });
      throw err;
    } finally {
      await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
      activeInstallPromise = null;
    }
  })();

  return activeInstallPromise;
}

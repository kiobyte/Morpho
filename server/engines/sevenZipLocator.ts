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

const WIN_7ZR_URL = 'https://www.7-zip.org/a/7zr.exe';
const WIN_7Z_EXTRA_URLS = [
  'https://www.7-zip.org/a/7z2409-extra.7z',
  'https://www.7-zip.org/a/7z2408-extra.7z',
];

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

function getManagedCandidates(): string[] {
  if (process.platform === 'win32') {
    return [
      path.join(managedBinDir, '7za.exe'),
      path.join(managedBinDir, '7z.exe'),
    ];
  }
  return [
    path.join(managedBinDir, '7zz'),
    path.join(managedBinDir, '7z'),
    path.join(managedBinDir, '7za'),
  ];
}

function getBundledCandidates(): string[] {
  const electronResourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  const bases = [
    bundledBinDir,
    electronResourcesPath ? path.join(electronResourcesPath, 'bin') : null,
  ].filter((p): p is string => Boolean(p));

  const names = process.platform === 'win32' ? ['7za.exe', '7z.exe'] : ['7zz', '7z', '7za'];
  const out: string[] = [];
  for (const dir of bases) {
    for (const n of names) out.push(path.join(dir, n));
  }
  return out;
}

function getSystemCandidates(): string[] {
  if (process.platform === 'win32') {
    const fixed = [
      'C:\\Program Files\\7-Zip\\7z.exe',
      'C:\\Program Files (x86)\\7-Zip\\7z.exe',
      'C:\\ProgramData\\chocolatey\\bin\\7z.exe',
    ].filter((p) => existsSync(p));
    return [...fixed, '7z', '7za'];
  }
  return ['7z', '7zz', '7za'];
}

export function resolveSevenZipWithSource(): { command: string; source: SevenZipSourceKind } {
  if (process.env.MORPHO_7Z_PATH && existsSync(process.env.MORPHO_7Z_PATH)) {
    return { command: process.env.MORPHO_7Z_PATH, source: 'managed' };
  }

  for (const c of getManagedCandidates()) {
    if (existsSync(c)) return { command: c, source: 'managed' };
  }

  for (const c of getBundledCandidates()) {
    if (existsSync(c)) return { command: c, source: 'bundled' };
  }

  const sys = getSystemCandidates();
  return { command: sys[0] || '7z', source: 'system' };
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
  if (cachedDetection && !forceRefresh) return cachedDetection;

  const tried = new Set<string>();
  const ordered: Array<{ command: string; source: SevenZipSourceKind }> = [];

  if (process.env.MORPHO_7Z_PATH && existsSync(process.env.MORPHO_7Z_PATH)) {
    ordered.push({ command: process.env.MORPHO_7Z_PATH, source: 'managed' });
  }
  for (const c of getManagedCandidates()) {
    if (existsSync(c)) ordered.push({ command: c, source: 'managed' });
  }
  for (const c of getBundledCandidates()) {
    if (existsSync(c)) ordered.push({ command: c, source: 'bundled' });
  }
  for (const c of getSystemCandidates()) {
    ordered.push({ command: c, source: 'system' });
  }

  for (const entry of ordered) {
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

async function downloadFileToDisk(
  url: string,
  destPath: string,
  onChunk?: (downloaded: number, total?: number) => void
): Promise<void> {
  const resp = await fetch(url, { redirect: 'follow' });
  if (!resp.ok || !resp.body) {
    throw new Error(`HTTP ${resp.status}`);
  }
  const total = Number(resp.headers.get('content-length') || 0) || undefined;
  let downloaded = 0;
  const nodeReadable = Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream);
  nodeReadable.on('data', (chunk: Buffer) => {
    downloaded += chunk.length;
    onChunk?.(downloaded, total);
  });
  await pipeline(nodeReadable, createWriteStream(destPath));
}

/**
 * On-demand self-contained 7-Zip (7za.exe + 7za.dll + 7zxa.dll) installer for Windows.
 * Uses official 7-zip.org 7zr.exe bootstrapper to unpack 7z-extra archive cleanly into managedBinDir.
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
      const bootstrapPath = path.join(stageDir, '7zr.exe');
      await downloadFileToDisk(WIN_7ZR_URL, bootstrapPath);

      report({ status: 'downloading', progress: 35, message: '正在下载官方 7-Zip Extra 组件包...' });
      const extraPath = path.join(stageDir, '7z-extra.7z');
      let extraOk = false;
      let lastErr: unknown = null;
      for (const url of WIN_7Z_EXTRA_URLS) {
        try {
          await downloadFileToDisk(url, extraPath, (dl, total) => {
            const pct = total ? Math.min(72, 35 + Math.round((dl / total) * 37)) : 55;
            report({
              status: 'downloading',
              progress: pct,
              message: '正在下载官方 7-Zip Extra 组件包...',
              downloadedBytes: dl,
              totalBytes: total,
            });
          });
          extraOk = true;
          break;
        } catch (err) {
          lastErr = err;
        }
      }
      if (!extraOk) {
        throw new Error(`无法下载 7-Zip 组件包: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
      }

      report({ status: 'extracting', progress: 78, message: '正在解压 7za.exe (x64) 到本地托管目录...' });
      const unpackDir = path.join(stageDir, 'unpacked');
      await fs.mkdir(unpackDir, { recursive: true });

      await new Promise<void>((resolve, reject) => {
        const proc = spawn(bootstrapPath, ['x', '-y', '-bd', `-o${unpackDir}`, extraPath], {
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

      const archSub = process.arch === 'x64' ? 'x64' : '';
      const srcBase = archSub && existsSync(path.join(unpackDir, archSub, '7za.exe'))
        ? path.join(unpackDir, archSub)
        : unpackDir;

      for (const binFile of ['7za.exe', '7za.dll', '7zxa.dll']) {
        const src = path.join(srcBase, binFile);
        if (existsSync(src)) {
          await fs.copyFile(src, path.join(managedBinDir, binFile));
        }
      }

      const installedExe = path.join(managedBinDir, '7za.exe');
      if (!existsSync(installedExe)) {
        throw new Error('解压结果中未找到 7za.exe');
      }

      report({ status: 'verifying', progress: 92, message: '正在验证 7-Zip 引擎可用性...' });
      resetSevenZipCache();
      const verified = await detectSevenZip(true);
      if (!verified.available) {
        throw new Error('已下载 7za.exe，但运行校验失败');
      }

      report({
        status: 'done',
        progress: 100,
        message: `7-Zip 引擎就绪 (${verified.version || '7za'})`,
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

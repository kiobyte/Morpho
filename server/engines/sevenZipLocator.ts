import { MissingToolError } from './missingTool.js';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Detection } from './detection.js';
import { downloadPinned, type PinnedDownload } from './pinnedDownload.js';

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

/** These mirrors keep old versions available. */
function mirrorsFor(fileName: string): string[] {
  return [
    `https://github.com/ip7z/7zip/releases/download/${SEVEN_ZIP_VERSION}/${fileName}`,
    `https://sourceforge.net/projects/sevenzip/files/7-Zip/${SEVEN_ZIP_VERSION}/${fileName}/download`,
  ];
}

/** Standalone unpacker used only to open the official installer package. */
const WIN_7ZR: PinnedDownload = {
  fileName: '7zr.exe',
  sha256: 'e80db2dad715a6c5adabe292d31ed54e11f4e9b99ca349827b50573b175891bc',
  mirrors: mirrorsFor('7zr.exe'),
};

const SETUP_NAME = `7z${SEVEN_ZIP_VERSION.replace('.', '')}-x64.exe`;
/** Official full build. Unlike the "extra" package's 7za.exe, its 7z.dll can read RAR archives. */
const WIN_7ZIP_SETUP: PinnedDownload = {
  fileName: SETUP_NAME,
  sha256: '9b697f65ecc2d9b0152f5ee96d72dde522a7827690349d9307935dacf40f42ec',
  // 7-zip.org is no mirror for 7zr.exe: it serves the current build under that plain name
  mirrors: [...mirrorsFor(SETUP_NAME), `https://www.7-zip.org/a/${SETUP_NAME}`],
};

let managedBinDir =
  process.env.MUTABO_BIN_DIR ||
  path.join(os.homedir(), '.mutabo', 'bin');

let bundledBinDir: string | null = null;
// A negative result does not last: the user may install 7-Zip while Mutabo is running
export const sevenZipDetection = new Detection<SevenZipDetection>(findSevenZip, { available: false, source: 'missing', command: '7z' }, (found) => found.available);

export function configureSevenZipDirectories(opts: { managedDir?: string; bundledDir?: string }): void {
  if (opts.managedDir) managedBinDir = opts.managedDir;
  if (opts.bundledDir) bundledBinDir = opts.bundledDir;
  sevenZipDetection.reset();
}

export function resetSevenZipCache(): void {
  sevenZipDetection.reset();
}

export const detectSevenZip = (forceRefresh = false) => sevenZipDetection.get(forceRefresh);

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

  const envPath = process.env.MUTABO_7Z_PATH;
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

async function findSevenZip(): Promise<SevenZipDetection> {
  const tried = new Set<string>();
  for (const entry of getCandidates()) {
    if (tried.has(entry.command)) continue;
    tried.add(entry.command);
    const res = await probeSevenZipCommand(entry.command);
    if (res.ok) {
      return {
        available: true,
        version: res.version,
        source: entry.source,
        command: entry.command,
      };
    }
  }

  return {
    available: false,
    source: 'missing',
    command: '7z',
  };
}

export async function resolveSevenZipCommand(): Promise<string> {
  const det = await detectSevenZip();
  if (!det.available) {
    throw new MissingToolError('7zip');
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

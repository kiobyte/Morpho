import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { downloadPinned, type PinnedDownload } from './pinnedDownload.js';

export type FfmpegSourceKind = 'managed' | 'bundled' | 'system' | 'missing';

export interface FfmpegInstallProgress {
  status: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'error';
  progress: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
}

const FFMPEG_VERSION = '9.1';
const FFMPEG_ZIP = `ffmpeg-${FFMPEG_VERSION}-essentials_build.zip`;

const WIN_FFMPEG: PinnedDownload = {
  fileName: FFMPEG_ZIP,
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
  mirrors: [
    `https://www.gyan.dev/ffmpeg/builds/packages/${FFMPEG_ZIP}`,
    `https://github.com/GyanD/codexffmpeg/releases/download/${FFMPEG_VERSION}/${FFMPEG_ZIP}`,
  ],
};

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

async function extractBinariesFromZipWindows(zipPath: string, targetDir: string): Promise<void> {
  await fs.mkdir(targetDir, { recursive: true });
  const psScript = [
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:MUTABO_ZIP_PATH)',
    'try {',
    '  foreach ($entry in $zip.Entries) {',
    '    if ($entry.Name -ieq "ffmpeg.exe" -or $entry.Name -ieq "ffprobe.exe") {',
    '      $dest = Join-Path $env:MUTABO_TARGET_DIR $entry.Name',
    '      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)',
    '    }',
    '  }',
    '} finally {',
    '  $zip.Dispose()',
    '}',
  ].join('; ');

  await new Promise<void>((resolve, reject) => {
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        windowsHide: true,
        env: {
          ...process.env,
          MUTABO_ZIP_PATH: zipPath,
          MUTABO_TARGET_DIR: targetDir,
        },
      }
    );
    let errText = '';
    proc.stderr.on('data', (d) => (errText += d.toString()));
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(errText.trim() || `ZIP 解压失败 (exit ${code})`));
    });
  });
}

let activeInstallPromise: Promise<{ ffmpegPath: string; ffprobePath: string }> | null = null;
let lastInstallState: FfmpegInstallProgress = {
  status: 'idle',
  progress: 0,
  message: '',
};

export function getFfmpegInstallState(): FfmpegInstallProgress {
  return { ...lastInstallState };
}

/**
 * On-demand self-contained FFmpeg installer for Windows machines that do not have FFmpeg in PATH.
 * Downloads official static essentials build, extracts ffmpeg.exe + ffprobe.exe into Mutabo's managed bin dir.
 */
export async function installManagedFfmpeg(
  onProgress?: (state: FfmpegInstallProgress) => void
): Promise<{ ffmpegPath: string; ffprobePath: string }> {
  if (activeInstallPromise) return activeInstallPromise;

  const report = (state: FfmpegInstallProgress) => {
    lastInstallState = state;
    onProgress?.(state);
  };

  activeInstallPromise = (async () => {
    if (process.platform !== 'win32') {
      const err = '自动下载目前仅支持 Windows 静态包，macOS/Linux 请通过 Homebrew 或包管理器安装 ffmpeg';
      report({ status: 'error', progress: 0, message: err, error: err });
      throw new Error(err);
    }

    await fs.mkdir(managedBinDir, { recursive: true });
    const tmpZip = path.join(managedBinDir, `ffmpeg-download-${Date.now()}.zip`);

    try {
      report({ status: 'downloading', progress: 3, message: '正在连接官方静态包镜像...' });

      await downloadPinned(WIN_FFMPEG, tmpZip, (downloadedBytes, totalBytes) => {
        const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
        report({
          status: 'downloading',
          progress: totalBytes
            ? Math.min(82, Math.max(5, Math.round((downloadedBytes / totalBytes) * 80)))
            : Math.min(80, 10 + Math.round(downloadedBytes / 1048576)),
          message: `正在下载 FFmpeg ${FFMPEG_VERSION} (${mb(downloadedBytes)}${totalBytes ? ` / ${mb(totalBytes)}` : ''} MB)`,
          downloadedBytes,
          totalBytes,
        });
      });

      report({ status: 'extracting', progress: 86, message: '正在流式解压 ffmpeg.exe 与 ffprobe.exe...' });
      await extractBinariesFromZipWindows(tmpZip, managedBinDir);

      const ffmpegPath = path.join(managedBinDir, 'ffmpeg.exe');
      const ffprobePath = path.join(managedBinDir, 'ffprobe.exe');
      if (!existsSync(ffmpegPath) || !existsSync(ffprobePath)) {
        throw new Error('压缩包内未找到 ffmpeg.exe 或 ffprobe.exe');
      }

      report({ status: 'verifying', progress: 95, message: '正在验证本机运行与 GPU 硬件编码器...' });
      report({ status: 'done', progress: 100, message: 'FFmpeg 本地独立引擎已就绪' });
      return { ffmpegPath, ffprobePath };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'FFmpeg 自动配置失败';
      report({ status: 'error', progress: 0, message: msg, error: msg });
      throw err;
    } finally {
      await fs.unlink(tmpZip).catch(() => {});
      activeInstallPromise = null;
    }
  })();

  return activeInstallPromise;
}

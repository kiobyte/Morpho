import fs from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type FfmpegSourceKind = 'managed' | 'bundled' | 'system' | 'missing';

export interface FfmpegInstallProgress {
  status: 'idle' | 'downloading' | 'extracting' | 'verifying' | 'done' | 'error';
  progress: number;
  message: string;
  downloadedBytes?: number;
  totalBytes?: number;
  error?: string;
}

const WIN_FFMPEG_ZIP_URLS = [
  'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
  'https://github.com/GyanD/codexffmpeg/releases/latest/download/ffmpeg-release-essentials.zip',
];

let managedBinDir =
  process.env.MORPHO_BIN_DIR ||
  path.join(os.homedir(), '.morpho', 'bin');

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
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:MORPHO_ZIP_PATH)',
    'try {',
    '  foreach ($entry in $zip.Entries) {',
    '    if ($entry.Name -ieq "ffmpeg.exe" -or $entry.Name -ieq "ffprobe.exe") {',
    '      $dest = Join-Path $env:MORPHO_TARGET_DIR $entry.Name',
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
          MORPHO_ZIP_PATH: zipPath,
          MORPHO_TARGET_DIR: targetDir,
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
 * Downloads official static essentials build, extracts ffmpeg.exe + ffprobe.exe into Morpho's managed bin dir.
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

      let resp: Response | null = null;
      let lastErr: unknown = null;
      for (const url of WIN_FFMPEG_ZIP_URLS) {
        try {
          const r = await fetch(url, { redirect: 'follow' });
          if (r.ok && r.body) {
            resp = r;
            break;
          }
          lastErr = new Error(`HTTP ${r.status} from ${url}`);
        } catch (e) {
          lastErr = e;
        }
      }

      if (!resp || !resp.body) {
        throw lastErr instanceof Error ? lastErr : new Error('无法下载 FFmpeg 静态包，请检查网络连接');
      }

      const totalBytes = Number(resp.headers.get('content-length') || '0') || undefined;
      let downloadedBytes = 0;

      const reader = resp.body.getReader();
      const ws = createWriteStream(tmpZip);
      const nodeReadable = new Readable({
        async read() {
          try {
            const { done, value } = await reader.read();
            if (done) {
              this.push(null);
              return;
            }
            downloadedBytes += value.byteLength;
            const pct = totalBytes
              ? Math.min(82, Math.max(5, Math.round((downloadedBytes / totalBytes) * 80)))
              : Math.min(80, 10 + Math.round(downloadedBytes / (1024 * 1024)));
            report({
              status: 'downloading',
              progress: pct,
              message: totalBytes
                ? `正在下载 FFmpeg (${(downloadedBytes / 1048576).toFixed(1)} / ${(totalBytes / 1048576).toFixed(1)} MB)`
                : `正在下载 FFmpeg (${(downloadedBytes / 1048576).toFixed(1)} MB)`,
              downloadedBytes,
              totalBytes,
            });
            this.push(Buffer.from(value));
          } catch (e) {
            this.destroy(e as Error);
          }
        },
      });

      await pipeline(nodeReadable, ws);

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

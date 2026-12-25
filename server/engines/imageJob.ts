import { fork } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import type { ConversionOptions } from '../../shared/types.js';
import { getManagedBinDir } from './ffmpegLocator.js';
import { convertImage, type ImageConvertResult } from './imageEngine.js';
import { ConversionCancelledError } from './mediaEngine.js';

export interface ImageJobRequest {
  inputPath: string;
  sourceFormat: string;
  targetFormat: string;
  outputPath: string;
  options: ConversionOptions;
  tempDir: string;
  managedBinDir: string;
}

export type ImageJobMessage =
  | { type: 'ready' }
  | { type: 'progress'; percent: number; message: string }
  | { type: 'done'; result: ImageConvertResult }
  | { type: 'failed'; error: string };

const WORKER_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'imageWorker.js');

/** Encoding effort per pixel, compared with JPEG. */
const EFFORT: Record<string, number> = { avif: 8, webp: 2, png: 2, gif: 4 };
const LONG_JOB_EFFORT = 40_000_000;

/** An encoder that has started cannot be interrupted, so whatever may take long runs where it can be ended from outside. */
async function isLongJob(request: ImageJobRequest): Promise<boolean> {
  const { inputPath, targetFormat, options } = request;
  if (['mp4', 'webm', 'mov', 'mkv', 'apng'].includes(targetFormat)) return false; // done by FFmpeg, which can be stopped
  const meta = await sharp(inputPath).metadata().catch(() => null);
  if (!meta) return (await fs.stat(inputPath)).size > 8_000_000; // read by FFmpeg first; bigger file, bigger picture
  let pixels = meta.width * meta.height * (meta.pages ?? 1);
  if (options.width || options.height) pixels += (options.width || options.height!) * (options.height || options.width!);
  if (options.resizePercent && options.resizePercent > 100) pixels *= (options.resizePercent / 100) ** 2;
  return pixels * (EFFORT[targetFormat] ?? 1) * (options.targetSizeKB ? 6 : 1) > LONG_JOB_EFFORT;
}

/** Resolves to null when the separate process could not be started at all. */
function runInOwnProcess(
  request: ImageJobRequest,
  onProgress: ((percent: number, message: string) => void) | undefined,
  signal: AbortSignal
): Promise<ImageConvertResult | null> {
  return new Promise((resolve, reject) => {
    const child = fork(WORKER_PATH, [], {
      execArgv: [],
      serialization: 'advanced',
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, // inside the desktop app, process.execPath is Electron
    });
    let started = false;
    let settled = false;
    const settle = (finish: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      finish();
    };
    const onAbort = (): void => {
      child.kill('SIGKILL');
    };
    signal.addEventListener('abort', onAbort, { once: true });

    child.on('message', (message: ImageJobMessage) => {
      if (message.type === 'ready') {
        started = true;
        child.send(request);
      } else if (message.type === 'progress') {
        onProgress?.(message.percent, message.message);
      } else if (message.type === 'done') {
        settle(() => resolve(message.result));
      } else {
        settle(() => reject(new Error(message.error)));
      }
    });
    child.on('error', () => {
      if (!started) settle(() => resolve(null));
    });
    child.on('exit', (code, exitSignal) => {
      settle(() => {
        if (signal.aborted) reject(new ConversionCancelledError());
        else if (!started) resolve(null);
        else reject(new Error(`图片转换进程意外退出（${exitSignal ?? code}），可能是图片过大、内存不足`));
      });
    });
  });
}

/** Converts an image so that cancelling really stops the work, also in the middle of a long encoding. */
export async function runImageJob(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (percent: number, message: string) => void,
  signal?: AbortSignal
): Promise<ImageConvertResult> {
  const request: ImageJobRequest = {
    inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, managedBinDir: getManagedBinDir(),
  };
  if (signal?.aborted) throw new ConversionCancelledError();
  if (signal && (await isLongJob(request))) {
    const workDir = path.join(tempDir, `image-${nanoid(8)}`);
    await fs.mkdir(workDir, { recursive: true });
    try {
      const result = await runInOwnProcess({ ...request, tempDir: workDir }, onProgress, signal);
      if (result) return result;
    } finally {
      await fs.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    }
  }
  return convertImage(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, onProgress, signal);
}

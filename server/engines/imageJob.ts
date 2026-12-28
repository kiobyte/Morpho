import fs from 'node:fs/promises';
import sharp from 'sharp';
import type { ConversionOptions } from '../../shared/types.js';
import { convertImage, type ImageConvertResult } from './imageEngine.js';
import { ConversionCancelledError } from './mediaEngine.js';
import { ANIMATION_OUTPUTS } from '../../shared/conversionTools.js';
import { runInOwnProcess } from './ownProcess.js';

/** Encoding effort per pixel, compared with JPEG. */
const EFFORT: Record<string, number> = { avif: 8, webp: 2, png: 2, gif: 4 };
const LONG_JOB_EFFORT = 40_000_000;

/** An encoder that has started cannot be interrupted, so whatever may take long runs where it can be ended from outside. */
async function isLongJob(inputPath: string, targetFormat: string, options: ConversionOptions): Promise<boolean> {
  if (ANIMATION_OUTPUTS.includes(targetFormat)) return false; // done by FFmpeg, which can be stopped
  const meta = await sharp(inputPath).metadata().catch(() => null);
  if (!meta) return (await fs.stat(inputPath)).size > 8_000_000; // read by FFmpeg first; bigger file, bigger picture
  let pixels = meta.width * meta.height * (meta.pages ?? 1);
  if (options.width || options.height) pixels += (options.width || options.height!) * (options.height || options.width!);
  if (options.resizePercent && options.resizePercent > 100) pixels *= (options.resizePercent / 100) ** 2;
  return pixels * (EFFORT[targetFormat] ?? 1) * (options.targetSizeKB ? 6 : 1) > LONG_JOB_EFFORT;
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
  if (signal?.aborted) throw new ConversionCancelledError();
  if (signal && (await isLongJob(inputPath, targetFormat, options))) {
    return runInOwnProcess<ImageConvertResult>(
      { engine: 'image', inputPath, sourceFormat, targetFormat, outputPath, options, tempDir },
      (reason) => `图片转换进程意外退出（${reason}），可能是图片过大、内存不足`,
      onProgress,
      signal
    );
  }
  return convertImage(inputPath, sourceFormat, targetFormat, outputPath, options, tempDir, onProgress, signal);
}

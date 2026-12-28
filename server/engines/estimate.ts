import fs from 'node:fs/promises';
import sharp from 'sharp';
import { MAX_PREVIEW_PIXELS } from '../../shared/preview.js';
import type { ConversionOptions } from '../../shared/types.js';
import { computeCropRect, parseCropAspectRatio } from './cropRatio.js';
import { encodeAs, normalizeInputForSharp, PHOTO_FORMATS } from './imageEngine.js';

/** Formats whose size depends on what the picture shows. */
const ESTIMATED = ['jpg', 'png', 'webp', 'avif'];
/** Pieces taken from all over the picture; a multiple of the largest block any of the encoders works in. */
const TILE = 192;
const TILES = 4;

interface Sample {
  pixels: Buffer;
  width: number;
  height: number;
  channels: 1 | 2 | 3 | 4;
  /** How many times larger the whole result is. */
  share: number;
}

const samples = new Map<string, Promise<Sample | null>>();
const KEPT = 6;

async function takeSample(filePath: string, sourceFormat: string, options: ConversionOptions, tempDir: string): Promise<Sample | null> {
  const readable = await normalizeInputForSharp(filePath, sourceFormat, tempDir, undefined, MAX_PREVIEW_PIXELS);
  try {
    const meta = await sharp(readable.path).metadata();
    const { width, height } = meta.autoOrient;
    if ((meta.pages ?? 1) > 1 || width * height > MAX_PREVIEW_PIXELS) return null;
    // Turning by a quarter changes nothing about the size, except what counts as its width
    const turned = options.rotate === 90 || options.rotate === 270;
    const ratio = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
    const part = ratio && !turned ? computeCropRect(width, height, ratio, options.cropGravity) : { left: 0, top: 0, width, height };
    const [w0, h0] = turned ? [height, width] : [part.width, part.height];
    const fits = [options.width && options.width / w0, options.height && options.height / h0].filter((k): k is number => Boolean(k));
    const scale = fits.length > 0 ? Math.min(...fits) : (options.resizePercent ?? 100) / 100;
    const [w, h] = [Math.max(1, Math.round(part.width * scale)), Math.max(1, Math.round(part.height * scale))];
    if (w * h > MAX_PREVIEW_PIXELS) return null;
    let pipe = sharp(readable.path).autoOrient();
    if (ratio && !turned) pipe = sharp(await pipe.png({ compressionLevel: 0 }).toBuffer()).extract(part);
    pipe = pipe.toColourspace('srgb');
    // Smaller pictures have more detail in every pixel, so the pieces are cut out only after scaling
    if (w !== part.width || h !== part.height) pipe = pipe.resize(w, h, { fit: 'fill' });
    if (options.grayscale) pipe = pipe.grayscale();
    if (options.sharpen) pipe = pipe.sharpen();
    const { data, info } = await pipe.raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
    const channels = info.channels as Sample['channels'];
    const side = TILE * TILES;
    if (info.width * info.height <= side * side * 1.2 || info.width < side || info.height < side) {
      return { pixels: data, width: info.width, height: info.height, channels, share: (w * h) / (info.width * info.height) };
    }
    const pixels = Buffer.alloc(side * side * channels);
    for (let ty = 0; ty < TILES; ty++) {
      for (let tx = 0; tx < TILES; tx++) {
        const left = Math.round(((info.width - TILE) * tx) / (TILES - 1));
        const top = Math.round(((info.height - TILE) * ty) / (TILES - 1));
        for (let y = 0; y < TILE; y++) {
          const from = ((top + y) * info.width + left) * channels;
          data.copy(pixels, ((ty * TILE + y) * side + tx * TILE) * channels, from, from + TILE * channels);
        }
      }
    }
    return { pixels, width: side, height: side, channels, share: (w * h) / (side * side) };
  } finally {
    if (readable.cleanup) await fs.rm(readable.cleanup, { force: true });
  }
}

/**
 * About how many bytes a picture will take in other formats: pieces of it are encoded with the same settings and
 * counted for the whole. Formats that cannot be judged this way are left out.
 */
export async function estimateImageSizes(
  filePath: string,
  sourceFormat: string,
  targets: string[],
  options: ConversionOptions,
  tempDir: string,
  nativeVersion?: string
): Promise<Record<string, number>> {
  const wanted = targets.filter((t) => ESTIMATED.includes(t));
  if (wanted.length === 0 || sourceFormat === 'svg') return {};
  const { width, height, resizePercent, cropAspect, cropCustomRatio, cropGravity, rotate, grayscale, sharpen } = options;
  const key = JSON.stringify([filePath, nativeVersion, width, height, resizePercent, cropAspect, cropCustomRatio, cropGravity, rotate, grayscale, sharpen]);
  let sample = samples.get(key);
  if (!sample) {
    sample = takeSample(filePath, sourceFormat, options, tempDir);
    samples.set(key, sample);
    sample.catch(() => samples.delete(key));
    if (samples.size > KEPT) samples.delete(samples.keys().next().value!);
  }
  const taken = await sample;
  if (!taken) return {};
  const quality = Math.min(100, Math.max(1, options.quality ?? 85));
  const sizes = await Promise.all(
    wanted.map(async (target) => {
      const raw = sharp(taken.pixels, { raw: { width: taken.width, height: taken.height, channels: taken.channels } });
      const { length } = await encodeAs(raw, target, quality, options, { isPhoto: PHOTO_FORMATS.has(sourceFormat) }).toBuffer();
      const size = Math.round(length * taken.share);
      return [target, options.targetSizeKB ? Math.min(size, options.targetSizeKB * 1024) : size] as const;
    })
  );
  return Object.fromEntries(sizes);
}

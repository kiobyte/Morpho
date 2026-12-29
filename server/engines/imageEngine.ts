import { conversionNote } from '../../shared/conversionNotes.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp, { type Sharp } from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { optimize as optimizeSvg } from 'svgo';
import type {
  ConversionOptions,
  FileMetadata,
  WatermarkPosition,
} from '../../shared/types.js';
import { FFMPEG_IMAGES, FFMPEG_OUTPUTS, ANIMATION_OUTPUTS } from '../../shared/conversionTools.js';
import { cameraPhoto } from './cameraRaw.js';
import { computeCropRect, parseCropAspectRatio } from './cropRatio.js';
import { ConversionCancelledError, probeMediaMetadata, runFfmpeg } from './mediaEngine.js';
import { addOriginalJpegPage, pictureSizeInPoints, embedJpeg } from './pdfImagePage.js';
import { MissingToolError } from './missingTool.js';
import { steadyRate } from './mediaStreams.js';
import { ProbeError, readProbe } from './probe.js';
import { photoshopSize, photoshopToTiff } from './photoshop.js';
import { readTextFile, startOf } from './textDecoding.js';

// The cache goes by the name of a file: one that has been edited would give the old picture. On Windows it also keeps files locked
sharp.cache(false);

export interface ImageConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeHexColor(raw?: string): string {
  if (raw && /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(raw.trim())) {
    return raw.trim();
  }
  return '#ffffff';
}

function isLightHexColor(hex: string): boolean {
  const clean = hex.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const [r, g, b] = [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)); // sanitizeHexColor() ran before
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

function buildWatermarkSvg(
  width: number,
  height: number,
  rawText: string,
  options: {
    position?: WatermarkPosition;
    opacity?: number;
    sizePct?: number;
    color?: string;
  }
): Buffer {
  const cleanText = rawText.trim().slice(0, 120);
  const safeText = escapeXml(cleanText);
  const position: WatermarkPosition = options.position || 'bottom-right';
  const opacity = Math.min(1, Math.max(0.1, options.opacity ?? 0.48));
  const sizePct = Math.min(12, Math.max(2, options.sizePct ?? 4.5));
  const fill = sanitizeHexColor(options.color);
  const stroke = isLightHexColor(fill) ? '#000000' : '#ffffff';
  const strokeOpacity = Math.min(0.65, opacity * 0.72);
  const shortSide = Math.max(1, Math.min(width, height));
  const fontSize = Math.max(12, Math.min(180, Math.round((shortSide * sizePct) / 100)));
  const strokeWidth = Math.max(1, Math.round(fontSize * 0.08));
  const padX = Math.max(12, Math.round(width * 0.032));
  const padY = Math.max(12, Math.round(height * 0.036));
  const fontFamily = 'DejaVu Sans, Segoe UI, Microsoft YaHei, PingFang SC, Noto Sans CJK SC, sans-serif';

  if (position === 'tile') {
    // Estimate visual glyph units from unescaped text (CJK wide chars ≈ 1.05em, Latin ≈ 0.6em)
    let emUnits = 0;
    for (const ch of cleanText) {
      emUnits += ch.charCodeAt(0) > 0x2e80 ? 1.05 : 0.6;
    }
    const estTextWidth = Math.max(fontSize * 3, Math.round(emUnits * fontSize));
    const stepX = Math.max(fontSize * 5, estTextWidth + Math.round(fontSize * 2.6));
    const stepY = Math.max(fontSize * 3.5, Math.round(fontSize * 4.2));
    const nodes: string[] = [];
    let rowIdx = 0;
    for (let y = Math.round(stepY * 0.35); y <= height + stepY; y += stepY) {
      const rowOffset = rowIdx % 2 === 1 ? Math.round(stepX * 0.5) : 0;
      for (let x = -stepX + rowOffset; x <= width + stepX; x += stepX) {
        nodes.push(
          `<text x="${Math.round(x)}" y="${Math.round(y)}" transform="rotate(-28 ${Math.round(x)} ${Math.round(y)})" text-anchor="middle" dominant-baseline="middle" font-family="${fontFamily}" font-size="${fontSize}" font-weight="600" fill="${fill}" fill-opacity="${opacity.toFixed(2)}" stroke="${stroke}" stroke-opacity="${strokeOpacity.toFixed(2)}" stroke-width="${strokeWidth}" paint-order="stroke">${safeText}</text>`
        );
      }
      rowIdx++;
    }
    return Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${nodes.join('')}</svg>`,
      'utf-8'
    );
  }

  let x = width - padX;
  let y = height - padY;
  let anchor: 'start' | 'middle' | 'end' = 'end';
  let baseline: 'hanging' | 'middle' | 'alphabetic' = 'alphabetic';

  if (position === 'bottom-left') {
    x = padX;
    y = height - padY;
    anchor = 'start';
    baseline = 'alphabetic';
  } else if (position === 'top-right') {
    x = width - padX;
    y = padY + fontSize;
    anchor = 'end';
    baseline = 'alphabetic';
  } else if (position === 'top-left') {
    x = padX;
    y = padY + fontSize;
    anchor = 'start';
    baseline = 'alphabetic';
  } else if (position === 'center') {
    x = Math.round(width / 2);
    y = Math.round(height / 2);
    anchor = 'middle';
    baseline = 'middle';
  }

  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
      `<text x="${x}" y="${y}" text-anchor="${anchor}" dominant-baseline="${baseline}" font-family="${fontFamily}" font-size="${fontSize}" font-weight="600" fill="${fill}" fill-opacity="${opacity.toFixed(2)}" stroke="${stroke}" stroke-opacity="${strokeOpacity.toFixed(2)}" stroke-width="${strokeWidth}" paint-order="stroke">${safeText}</text>` +
      `</svg>`,
    'utf-8'
  );
}

const LOSSLESS_PNG = 100;

/** Pictures from these are photos nearly always. */
export const PHOTO_FORMATS = new Set(['jpg', 'webp', 'avif', 'heif', 'raw']);

/**
 * PNG is lossless true colour unless a quality below 100 asks for a palette of at most 256 colours. Photos get almost half
 * as large when each row is described by its neighbours, screenshots a little larger.
 */
function encodePng(pipe: Sharp, quality: number, isPhoto = false): Sharp {
  // sharp switches to a palette as soon as `quality` or `effort` is present, so they are only passed on purpose
  return quality >= LOSSLESS_PNG
    ? pipe.png({ compressionLevel: 9, palette: false, adaptiveFiltering: isPhoto })
    : pipe.png({ compressionLevel: 9, palette: true, quality });
}

/** Edited picture on its way to the encoder: one image, or the frames of an animation / pages of a TIFF. */
interface Picture {
  frames: Buffer[];
  width: number;
  height: number;
  delay?: number[];
  loop?: number;
  /** 16 bits per channel, for targets that can hold them. */
  deep: boolean;
  grayscale?: boolean;
  isPhoto?: boolean;
}

/** sharp works in 8 bits per channel unless told otherwise; `deep` keeps the 16 bits of scans, renders and RAW exports. */
function withDepth(pipe: Sharp, deep: boolean, grayscale = false): Sharp {
  return deep ? pipe.toColourspace(grayscale ? 'grey16' : 'rgb16') : pipe;
}

/** EXIF GPS tags can be present independently. Both byte orders are valid. */
function hasGpsLocation(exif: Buffer | undefined): boolean {
  if (!exif) return false;
  const tiff = exif.subarray(0, 4).toString('latin1') === 'Exif' ? exif.subarray(6) : exif;
  const order = tiff.subarray(0, 2).toString('latin1');
  if (tiff.length < 8 || (order !== 'II' && order !== 'MM')) return false;
  const little = order === 'II';
  const u16 = (at: number): number => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number): number => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  const valueOf = (directory: number, tag: number): number | undefined => {
    if (directory + 2 > tiff.length) return undefined;
    const count = u16(directory);
    for (let i = 0; i < count; i++) {
      const entry = directory + 2 + i * 12;
      if (entry + 12 > tiff.length) return undefined;
      if (u16(entry) === tag) return u32(entry + 8);
    }
    return undefined;
  };
  const gps = valueOf(u32(4), 0x8825);
  return gps !== undefined && [2, 4, 6, 20, 22].some((tag) => valueOf(gps, tag) !== undefined);
}

const GPS_NOTICE = '照片带有拍摄地点（GPS），结果中同样保留；分享前如需去掉，请打开“去掉拍摄信息”';

function openPicture(picture: Picture): Sharp {
  return picture.frames.length > 1
    ? sharp(picture.frames, { join: { animated: true, background: '#ffffff' } })
    : sharp(picture.frames[0]);
}

interface EncodingHints {
  delay?: number[];
  loop?: number;
  isPhoto?: boolean;
  /** Pixels per inch, when the picture says so. */
  density?: number;
}

function timing(picture: Picture): EncodingHints {
  return {
    ...(picture.delay?.length === picture.frames.length ? { delay: picture.delay } : {}),
    ...(picture.loop !== undefined ? { loop: picture.loop } : {}),
  };
}

/** The encoder settings of every format sharp writes by itself. */
export function encodeAs(pipe: Sharp, targetFormat: string, quality: number, options: ConversionOptions, hints: EncodingHints = {}): Sharp {
  const { isPhoto, density, ...frames } = hints;
  switch (targetFormat) {
    case 'jpg':
      return pipe.flatten({ background: options.background || '#ffffff' }).jpeg({ quality, mozjpeg: true });
    case 'png':
      return encodePng(pipe, options.pngPalette ? Math.min(quality, LOSSLESS_PNG - 1) : LOSSLESS_PNG, isPhoto);
    case 'webp':
      return pipe.webp({ quality, effort: 5, lossless: quality === 100, ...frames });
    case 'avif':
      return pipe.avif({ quality: Math.min(95, quality), effort: 3 }); // 4 takes eight times as long for the same picture
    case 'gif':
      return pipe.gif({ effort: 7, ...frames });
    case 'tiff':
      return pipe.tiff({ quality, compression: 'lzw', ...(density ? { xres: density / 25.4, yres: density / 25.4 } : {}) });
    default:
      return pipe;
  }
}

async function encodeRasterBufferAtQuality(
  picture: Picture,
  targetFormat: string,
  quality: number,
  options: ConversionOptions
): Promise<Buffer> {
  let pipe = openPicture(picture);
  if (!options.stripMetadata) {
    pipe = pipe.keepExif();
  }
  if (targetFormat === 'jpg') {
    return pipe.flatten({ background: options.background || '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
  }
  if (targetFormat === 'webp') {
    return pipe.webp({ quality, effort: 4, lossless: quality >= 100, ...timing(picture) }).toBuffer();
  }
  if (targetFormat === 'avif') {
    return pipe.avif({ quality: Math.min(95, quality), effort: 3 }).toBuffer();
  }
  return encodePng(quality >= LOSSLESS_PNG ? withDepth(pipe, picture.deep, picture.grayscale) : pipe, quality, picture.isPhoto).toBuffer();
}

function withKeptExif(pipe: Sharp, options: ConversionOptions): Sharp {
  return options.stripMetadata ? pipe : pipe.keepExif();
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ConversionCancelledError();
}

/** libvips uses every core for a single frame already, so a few at a time are enough to keep it busy. */
async function mapFrames<T, R>(
  items: T[],
  signal: AbortSignal | undefined,
  run: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      throwIfCancelled(signal);
      const index = next++;
      results[index] = await run(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
  return results;
}

/** Below these, blocks and smears show at first sight, and a smaller picture of better quality looks better. */
const LEAST_QUALITY: Record<string, number> = { jpg: 40, webp: 35, avif: 30, png: 40 };
/** For a picture that has to have a certain size, as many forms ask of a passport photo. */
const LEAST_QUALITY_AT_SIZE = 5;
const QUALITY_STEPS = 4;
const SCALE_STEPS = 6;

interface SizedPicture {
  buffer: Buffer;
  quality: number;
  width: number;
  height: number;
  iterations: number;
  downscaled: boolean;
}

/** The best quality that fits into `targetSizeKB`. When only a poor one would, the picture is made smaller instead. */
async function compressImageToTargetSize(
  picture: Picture,
  targetFormat: string,
  targetSizeKB: number,
  options: ConversionOptions,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<SizedPicture> {
  const targetBytes = Math.max(1024, Math.round(targetSizeKB * 1024));
  const most = Math.min(96, Math.max(10, options.quality ?? 92));
  const least = Math.min(most, LEAST_QUALITY[targetFormat] ?? 40);
  let iterations = 0;

  const encode = async (from: Picture, quality: number): Promise<SizedPicture> => {
    throwIfCancelled(signal);
    onProgress?.(50 + Math.min(35, ++iterations * 4), `正在试着压到 ${targetSizeKB} KB 以内`);
    const buffer = await encodeRasterBufferAtQuality(from, targetFormat, quality, options);
    return { buffer, quality, width: from.width, height: from.height, iterations, downscaled: from !== picture };
  };
  const fits = ({ buffer }: SizedPicture): boolean => buffer.length <= targetBytes;
  /** The best result between a quality that fits and one that does not. */
  const refine = async (from: Picture, fitting: SizedPicture, tooMuch: number): Promise<SizedPicture> => {
    let best = fitting;
    let [lo, hi] = [fitting.quality + 1, tooMuch - 1];
    for (let step = 0; step < QUALITY_STEPS && lo <= hi && best.buffer.length < targetBytes * 0.94; step++) {
      const probe = await encode(from, Math.round((lo + hi) / 2));
      if (fits(probe)) {
        best = probe;
        lo = probe.quality + 1;
      } else hi = probe.quality - 1;
    }
    return { ...best, iterations };
  };

  // Reducing PNG colours is lossy, so true colour wins whenever it already fits
  if (targetFormat === 'png') {
    const lossless = await encode(picture, LOSSLESS_PNG);
    if (fits(lossless)) return lossless;
  }
  const finest = await encode(picture, most);
  if (fits(finest)) return finest;
  let smallest = least < most ? await encode(picture, least) : finest;
  if (fits(smallest)) return refine(picture, smallest, most);
  if (options.width || options.height) {
    const poorest = await encode(picture, Math.min(least, LEAST_QUALITY_AT_SIZE));
    if (fits(poorest)) return refine(picture, poorest, least);
  }

  const quality = Math.min(most, least + 12);
  let scale = 1;
  let current = smallest;
  for (let step = 0; step < SCALE_STEPS; step++) {
    // The size goes with the number of pixels, or a little slower, as smaller pictures have more detail in each
    scale *= Math.min(0.9, Math.sqrt(targetBytes / current.buffer.length) * (current.quality < quality ? 0.86 : 0.94));
    const size = { width: Math.max(16, Math.round(picture.width * scale)), height: Math.max(16, Math.round(picture.height * scale)) };
    const resized = await mapFrames(picture.frames, signal, (frame) =>
      withDepth(withKeptExif(sharp(frame).resize({ ...size, fit: 'inside' }), options), picture.deep, picture.grayscale)
        .png({ compressionLevel: 1 })
        .toBuffer({ resolveWithObject: true })
    );
    const scaled: Picture = { ...picture, frames: resized.map((r) => r.data), width: resized[0].info.width, height: resized[0].info.height };
    current = await encode(scaled, quality);
    if (fits(current)) return refine(scaled, current, most + 1);
    if (current.buffer.length < smallest.buffer.length) smallest = current;
    if (size.width === 16 || size.height === 16) break;
  }
  return { ...smallest, iterations };
}

/**
 * Pack one or more PNG buffers into a valid multi-resolution Windows/Favicon .ico file.
 */
function buildIcoBuffer(pngEntries: Array<{ size: number; data: Buffer }>): Buffer {
  const count = pngEntries.length;
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type 1 = ICO
  header.writeUInt16LE(count, 4);

  const dirEntries: Buffer[] = [];
  let offset = 6 + count * 16;

  for (const entry of pngEntries) {
    const dir = Buffer.alloc(16);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 0);
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, 1);
    dir.writeUInt8(0, 2); // color palette
    dir.writeUInt8(0, 3); // reserved
    dir.writeUInt16LE(1, 4); // planes
    dir.writeUInt16LE(32, 6); // bpp
    dir.writeUInt32LE(entry.data.length, 8);
    dir.writeUInt32LE(offset, 12);
    dirEntries.push(dir);
    offset += entry.data.length;
  }

  return Buffer.concat([header, ...dirEntries, ...pngEntries.map((e) => e.data)]);
}

/** Below this, a photo in a camera original is only meant for the list of photos on the camera. */
const SMALL_PHOTO_PIXELS = 1_000_000;

interface ReadablePicture {
  path: string;
  /** To be deleted afterwards. */
  cleanup?: string;
  /** A camera original that has nothing but a small photo in it; how large that is. */
  smallPhoto?: string;
}

async function takeCameraPhoto(inputPath: string, outputPath: string): Promise<ReadablePicture> {
  const photo = await cameraPhoto(inputPath);
  if (!photo) throw new Error('这张相机原片里没有相机存好的照片，转不了。请先用相机厂家的软件导出 JPG');
  await fs.writeFile(outputPath, photo.jpeg);
  const isSmall = photo.width * photo.height < Math.max(SMALL_PHOTO_PIXELS, (photo.originalPixels ?? 0) * 0.5);
  return { path: outputPath, cleanup: outputPath, ...(isSmall ? { smallPhoto: `${photo.width} × ${photo.height}` } : {}) };
}

/** Limit the decoder itself, before it allocates a frame or writes a temporary PNG. */
export async function normalizeInputForSharp(
  inputPath: string,
  sourceFormat: string,
  tempDir: string,
  signal?: AbortSignal,
  limitInputPixels?: number
): Promise<ReadablePicture> {
  if (sourceFormat === 'psd' || sourceFormat === 'raw') {
    const decodedPath = path.join(tempDir, `decoded-${Date.now()}-${nanoid(6)}.${sourceFormat === 'psd' ? 'tif' : 'jpg'}`);
    try {
      if (sourceFormat === 'raw') return await takeCameraPhoto(inputPath, decodedPath);
      await photoshopToTiff(inputPath, decodedPath, limitInputPixels);
      return { path: decodedPath, cleanup: decodedPath };
    } catch (err) {
      await fs.rm(decodedPath, { force: true });
      throw err;
    }
  }
  if (FFMPEG_IMAGES.includes(sourceFormat)) {
    const decodedPath = path.join(tempDir, `decoded-${Date.now()}-${nanoid(6)}.png`);
    const limit = limitInputPixels ? ['-max_pixels', String(limitInputPixels)] : [];
    try {
      await runFfmpeg(['-y', ...limit, '-i', inputPath, '-frames:v', '1', decodedPath], undefined, undefined, signal);
      return { path: decodedPath, cleanup: decodedPath };
    } catch (err) {
      await fs.rm(decodedPath, { force: true });
      throw err;
    }
  }
  return { path: inputPath };
}

export async function probeImageMetadata(
  filePath: string,
  sourceFormat: string
): Promise<FileMetadata | undefined> {
  try {
    if (sourceFormat === 'bmp') {
      // The core header uses 16-bit dimensions. Newer headers have a signed height for top-down bitmaps.
      const file = await fs.open(filePath, 'r');
      try {
        const { buffer, bytesRead } = await file.read(Buffer.alloc(26), 0, 26, 0);
        if (bytesRead === 26 && buffer.toString('ascii', 0, 2) === 'BM') {
          const dib = buffer.readUInt32LE(14);
          if (dib === 12) return { format: 'BMP', width: buffer.readUInt16LE(18), height: buffer.readUInt16LE(20) };
          if (dib >= 40) return { format: 'BMP', width: buffer.readUInt32LE(18), height: Math.abs(buffer.readInt32LE(22)) };
        }
      } finally {
        await file.close();
      }
    }
    if (FFMPEG_IMAGES.includes(sourceFormat) && sourceFormat !== 'heif') {
      const meta = await probeMediaMetadata(filePath);
      return { format: sourceFormat.toUpperCase(), width: meta?.width, height: meta?.height };
    }
    if (sourceFormat === 'psd') return { ...(await photoshopSize(filePath)), format: 'PSD' };
    if (sourceFormat === 'raw') {
      const photo = await cameraPhoto(filePath);
      if (!photo) return { format: 'RAW' };
      const { autoOrient } = await sharp(photo.jpeg).metadata();
      return { ...autoOrient, format: 'RAW' };
    }
    const meta = await sharp(filePath, { animated: sourceFormat === 'gif' || sourceFormat === 'webp' }).metadata();
    return {
      width: meta.autoOrient.width ?? meta.width,
      height: meta.pageHeight ?? meta.autoOrient.height ?? meta.height,
      format: (meta.format || sourceFormat).toUpperCase(),
      colorSpace: meta.space,
      hasAlpha: meta.hasAlpha,
      pages: meta.pages,
    };
  } catch (err) {
    if (err instanceof ProbeError || err instanceof MissingToolError) throw err;
    return { format: sourceFormat.toUpperCase() };
  }
}

/** How much larger than its declared size an SVG is drawn, so that the result is sharp at the size asked for. */
function svgOversampling(natural: { width: number; height: number }, targetFormat: string, options: ConversionOptions): number {
  const { width, height } = natural;
  let scale = Math.max(1, (options.width ?? 0) / width, (options.height ?? 0) / height, (options.resizePercent ?? 0) / 100);
  if (targetFormat === 'ico') scale = Math.max(scale, 256 / Math.min(width, height));
  if (targetFormat === 'pdf') scale = Math.max(scale, 4); // the page keeps the declared size, only the drawing is finer
  const crop = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
  if (crop && scale > 1) scale *= Math.max(crop / (width / height), width / height / crop);
  return Math.max(1, Math.min(scale, 16_000 / Math.max(width, height)));
}

export async function convertImage(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<ImageConvertResult> {
  throwIfCancelled(signal);
  const quality = Math.min(100, Math.max(1, options.quality ?? 85));

  // Special case: SVG -> SVG optimization via SVGO
  if (sourceFormat === 'svg' && targetFormat === 'svg') {
    onProgress?.(30, '正在精简 SVG');
    const rawSvg = await readTextFile(inputPath);
    const result = optimizeSvg(rawSvg, {
      multipass: true,
      plugins: ['preset-default'],
    });
    await fs.writeFile(outputPath, result.data, 'utf-8');
    onProgress?.(100, 'SVGO 优化完成');
    return {
      outputPath,
      engineUsed: 'SVGO (multipass)',
      textPreview: startOf(result.data, 6_000),
      commandSummary: 'svgo --multipass preset-default',
    };
  }

  // Special case: GIF -> MP4 / WEBM / MOV / MKV / APNG via FFmpeg
  if (sourceFormat === 'gif' && ANIMATION_OUTPUTS.includes(targetFormat)) {
    onProgress?.(20, `正在把动图变成 ${targetFormat.toUpperCase()}`);
    if (targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'mkv') {
      // Its pictures stay for any time, often the last one longest, which FFmpeg 9 leaves out
      const { streams } = await readProbe(inputPath, 'streams', signal);
      const args = [
        '-y',
        '-i',
        inputPath,
        '-pix_fmt',
        'yuv420p',
        '-vf',
        `scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=${steadyRate(streams[0])}`,
        '-c:v',
        'libx264',
        '-crf',
        String(options.crf ?? 22),
      ];
      if (targetFormat === 'mp4' || targetFormat === 'mov') args.push('-movflags', 'faststart');
      args.push(outputPath);
      await runFfmpeg(args, undefined, undefined, signal);
    } else if (targetFormat === 'webm') {
      await runFfmpeg([
        '-y',
        '-i',
        inputPath,
        '-c:v',
        'libvpx-vp9',
        // FFmpeg 9 can negotiate gbrap from GIF, which libvpx rejects. Keep the alpha plane.
        '-pix_fmt',
        'yuva420p',
        // A GIF delay is in hundredths of a second. Keep unequal frame intervals.
        '-fps_mode',
        'passthrough',
        '-enc_time_base',
        '1:100',
        '-b:v',
        '0',
        '-crf',
        String(options.crf ?? 28),
        outputPath,
      ], undefined, undefined, signal);
    } else {
      await runFfmpeg(['-y', '-i', inputPath, '-plays', '0', '-f', 'apng', outputPath], undefined, undefined, signal);
    }
    onProgress?.(100, '视频动图封装完成');
    return {
      outputPath,
      engineUsed: 'FFmpeg',
      commandSummary: `ffmpeg -i input.gif -> output.${targetFormat}`,
    };
  }

  onProgress?.(15, '正在读取图片');
  const norm = await normalizeInputForSharp(inputPath, sourceFormat, tempDir, signal);

  try {
    const cropRatio = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
    const hasWatermark = Boolean(options.watermarkText?.trim());
    const hasTargetSize =
      Boolean(options.targetSizeKB && options.targetSizeKB > 0) &&
      ['jpg', 'webp', 'avif', 'png'].includes(targetFormat);
    const warnings: string[] = [];
    if (norm.smallPhoto) {
      warnings.push(`相机在原片里只存了一张小照片（${norm.smallPhoto}），结果就是这个大小。要原片的全部细节，请用相机厂家的软件导出`);
    }

    // Vector pictures have the size they declare; asking for a larger one draws them larger instead of blowing up pixels
    const oversampling = sourceFormat === 'svg' ? svgOversampling(await sharp(norm.path).metadata(), targetFormat, options) : 1;
    const density = oversampling > 1 ? 72 * oversampling : undefined;
    const origMeta = await sharp(norm.path, { density }).metadata();
    const deep = origMeta.depth === 'ushort' && ['png', 'tiff'].includes(targetFormat);
    const keptDepth = (pipe: Sharp): Sharp =>
      withDepth(pipe, deep, options.grayscale || origMeta.space === 'grey16');
    const hadGps = hasGpsLocation(origMeta.exif);
    // Re-read the final encoding, including the target-size path, before any result is published.
    const checkPhoto = async (output: string | Buffer) => {
      if (!options.stripMetadata && !hadGps) return;
      const written = await sharp(output).metadata();
      if (options.stripMetadata && (written.exif || written.xmp || written.iptc)) {
        throw new Error('结果仍包含拍摄信息，已停止保存。请检查图片或更换输出格式');
      }
      if (hasGpsLocation(written.exif)) warnings.push(GPS_NOTICE);
    };
    const isPhoto = PHOTO_FORMATS.has(sourceFormat);
    const isAnimatable = sourceFormat === 'gif' || sourceFormat === 'webp';
    const sourcePages = isAnimatable || sourceFormat === 'tiff' ? (origMeta.pages ?? 1) : 1;
    const keepsAllPages = isAnimatable
      ? targetFormat === 'gif' || targetFormat === 'webp'
      : targetFormat === 'tiff' || targetFormat === 'pdf';
    const pageCount = keepsAllPages ? sourcePages : 1;
    if (pageCount < sourcePages) {
      warnings.push(
        isAnimatable
          ? `这是 ${sourcePages} 帧的动图，${targetFormat.toUpperCase()} 只保存了第 1 帧；要保留动画请选 GIF 或 WEBP`
          : `源文件共 ${sourcePages} 页，${targetFormat.toUpperCase()} 只保存了第 1 页；要保留全部页请选 PDF 或 TIFF`
      );
    }

    const summaryTags: string[] = [];
    if (cropRatio) summaryTags.push(`crop=${options.cropAspect === 'custom' ? options.cropCustomRatio : options.cropAspect}`);
    if (hasWatermark) summaryTags.push(`wm=${options.watermarkPosition || 'bottom-right'}`);

    /** Applies every edit to one image. Animations and multi-page files go through here frame by frame. */
    const edit = async (source: Sharp): Promise<Sharp> => {
      const meta = await source.metadata();
      // Upright first: the EXIF orientation of phone photos has to be settled before anything counts in width and height
      let pipeline = source.autoOrient();
      if (options.rotate) pipeline = pipeline.rotate(options.rotate);
      if (options.flip) pipeline = pipeline.flip();
      if (options.flop) pipeline = pipeline.flop();

      const quarterTurn = options.rotate === 90 || options.rotate === 270;
      let effectiveW = quarterTurn ? meta.autoOrient.height : meta.autoOrient.width;
      if (cropRatio) {
        // Materialized, so that the crop counts in the pixels of the rotated picture
        const oriented = await keptDepth(withKeptExif(pipeline, options))
          .png({ compressionLevel: 1 })
          .toBuffer({ resolveWithObject: true });
        const rect = computeCropRect(oriented.info.width, oriented.info.height, cropRatio, options.cropGravity);
        pipeline = sharp(oriented.data).extract(rect);
        effectiveW = rect.width;
      }

      if (options.grayscale) pipeline = pipeline.grayscale();
      if (options.sharpen) pipeline = pipeline.sharpen();
      // Sharpening leaves fractions behind, which TIFF would store as they are, and hardly any viewer opens that. This rounds them
      if (options.sharpen && targetFormat === 'tiff' && !deep) pipeline = pipeline.linear(1, 0);

      let targetW = options.width && options.width > 0 ? Math.round(options.width) : undefined;
      const targetH = options.height && options.height > 0 ? Math.round(options.height) : undefined;
      if (!targetW && !targetH && options.resizePercent && options.resizePercent !== 100) {
        targetW = Math.max(1, Math.round((effectiveW * options.resizePercent) / 100 / oversampling));
      }
      if (targetW || targetH) {
        pipeline = pipeline.resize({ width: targetW, height: targetH, fit: options.fit || 'inside', withoutEnlargement: false });
      }

      // The watermark is drawn at the final size
      if (hasWatermark) {
        const resized = await keptDepth(withKeptExif(pipeline, options))
          .png({ compressionLevel: 1 })
          .toBuffer({ resolveWithObject: true });
        const watermark = buildWatermarkSvg(resized.info.width, resized.info.height, options.watermarkText!, {
          position: options.watermarkPosition,
          opacity: options.watermarkOpacity,
          sizePct: options.watermarkSize,
          color: options.watermarkColor,
        });
        pipeline = sharp(resized.data).composite([{ input: watermark, top: 0, left: 0 }]);
      }
      return keptDepth(withKeptExif(pipeline, options));
    };

    const editPages = async (): Promise<Picture> => {
      let finished = 0;
      const pages = await mapFrames(Array.from({ length: pageCount }), signal, async (_unused, page) => {
        const pipeline = await edit(sharp(norm.path, pageCount > 1 ? { page } : { density }));
        const rendered = await pipeline.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
        if (pageCount > 1) onProgress?.(20 + Math.round((++finished / pageCount) * 25), `已处理 ${finished}/${pageCount} 帧`);
        return rendered;
      });
      return {
        frames: pages.map((p) => p.data),
        width: Math.max(...pages.map((p) => p.info.width)),
        height: Math.max(...pages.map((p) => p.info.height)),
        delay: origMeta.delay,
        loop: origMeta.loop,
        deep,
        grayscale: options.grayscale || origMeta.space === 'grey16',
      };
    };

    if (targetFormat === 'pdf') {
      const pdfDoc = await PDFDocument.create();
      const isEdited =
        Boolean(cropRatio || hasWatermark || options.rotate || options.flip || options.flop) ||
        Boolean(options.grayscale || options.sharpen || options.width || options.height) ||
        Boolean(options.resizePercent && options.resizePercent !== 100);
      const keepsJpeg = sourceFormat === 'jpg' && !isEdited;
      // The JPEG goes into the PDF as it is, so nothing else would notice that half of it is missing
      if (keepsJpeg) await sharp(norm.path).resize(64, 64, { fit: 'inside' }).toBuffer();
      let size =
        keepsJpeg ? await addOriginalJpegPage(pdfDoc, await fs.readFile(norm.path), options) : null;
      if (size && hadGps && !options.stripMetadata) warnings.push(GPS_NOTICE);
      if (!size) {
        // Photos stay JPEG; as PNG they would grow about tenfold without looking any better
        const picture = await editPages();
        for (const frame of picture.frames) {
          const { isOpaque } = await sharp(frame).stats();
          const image =
            isPhoto && isOpaque
              ? await embedJpeg(pdfDoc, await sharp(frame).removeAlpha().jpeg({ quality: 92, mozjpeg: true }).toBuffer())
              : await pdfDoc.embedPng(await sharp(frame).png().toBuffer());
          size = pictureSizeInPoints(image.width / oversampling, image.height / oversampling, sourceFormat === 'svg' ? undefined : origMeta.density);
          pdfDoc.addPage([size.width, size.height]).drawImage(image, { x: 0, y: 0, ...size });
        }
        size ??= { width: picture.width, height: picture.height };
      }
      await fs.writeFile(outputPath, await pdfDoc.save());
      onProgress?.(100, 'PDF 页面封装完成');
      return {
        outputPath,
        warnings,
        engineUsed: 'Sharp + pdf-lib',
        metadata: { width: Math.round(size.width), height: Math.round(size.height), pages: pageCount, format: 'PDF' },
        commandSummary: `pdf-embed ${Math.round(size.width)}x${Math.round(size.height)}pt pages=${pageCount}${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    // libvips sees a multi-page image as one tall strip, so only edits that treat every row alike may use it directly
    const needsFrameByFrame = Boolean(
      cropRatio || hasWatermark || options.rotate || options.flip || options.flop || options.sharpen ||
        (origMeta.orientation ?? 1) > 1 || sourceFormat === 'tiff'
    );
    let picture: Picture | undefined;
    let pipeline: Sharp;
    if (hasTargetSize || (pageCount > 1 && needsFrameByFrame)) {
      picture = await editPages();
      pipeline = keptDepth(withKeptExif(openPicture(picture), options));
    } else {
      pipeline = await edit(sharp(norm.path, { animated: pageCount > 1, density }));
    }

    throwIfCancelled(signal);
    onProgress?.(45, `正在写成 ${targetFormat.toUpperCase()}`);

    // Output targets
    if (targetFormat === 'ico') {
      const sizes = options.icoSizes?.length ? options.icoSizes : [16, 32, 48, 64, 128];
      const baseBuf = await pipeline.png().toBuffer();
      const entries: Array<{ size: number; data: Buffer }> = [];
      for (const s of sizes) {
        throwIfCancelled(signal);
        const resized = await sharp(baseBuf)
          .resize(s, s, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
          .png()
          .toBuffer();
        entries.push({ size: s, data: resized });
      }
      const icoBuf = buildIcoBuffer(entries);
      await fs.writeFile(outputPath, icoBuf);
      onProgress?.(100, `已打包 ${sizes.length} 档尺寸 ICO`);
      return {
        outputPath,
        warnings,
        engineUsed: 'Sharp + Mutabo ICO Packer',
        metadata: { width: Math.max(...sizes), height: Math.max(...sizes), format: 'ICO' },
        commandSummary: `ico-pack sizes=[${sizes.join(',')}]${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    if (targetFormat === 'svg') {
      const note = conversionNote(sourceFormat, targetFormat);
      if (note) warnings.push(note);
      const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
      await checkPhoto(data);
      const b64 = data.toString('base64');
      const svgOut = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${info.width} ${info.height}" width="${info.width}" height="${info.height}">`,
        `  <title>Mutabo Embedded PNG (${info.width}x${info.height})</title>`,
        `  <image href="data:image/png;base64,${b64}" width="${info.width}" height="${info.height}" preserveAspectRatio="xMidYMid meet" />`,
        `</svg>`,
      ].join('\n');
      await fs.writeFile(outputPath, svgOut, 'utf-8');
      onProgress?.(100, 'SVG 已嵌入 PNG 位图');
      return {
        outputPath,
        warnings,
        engineUsed: 'Sharp + Mutabo SVG Wrapper',
        metadata: { width: info.width, height: info.height, format: 'SVG' },
        textPreview: startOf(svgOut, 2_000),
        commandSummary: `svg-wrap ${info.width}x${info.height}`,
      };
    }

    if (targetFormat === 'ascii') {
      const asciiWidth = Math.min(120, Math.max(48, options.width ? Math.round(options.width / 8) : 92));
      const { data, info } = await sharp(await pipeline.png({ compressionLevel: 1 }).toBuffer())
        .flatten({ background: '#ffffff' })
        .toColourspace('b-w')
        .resize({ width: asciiWidth, height: Math.round(asciiWidth * 0.48), fit: 'inside' })
        .raw({ depth: 'uchar' })
        .toBuffer({ resolveWithObject: true });
      const ramp = '@%#*+=-:. ';
      const rows: string[] = [];
      for (let y = 0; y < info.height; y++) {
        let row = '';
        for (let x = 0; x < info.width; x++) {
          const lum = data[(y * info.width + x) * info.channels];
          const idx = Math.min(ramp.length - 1, Math.floor((lum / 255) * ramp.length));
          row += ramp[idx];
        }
        rows.push(row);
      }
      const asciiArt = rows.join('\n');
      await fs.writeFile(outputPath, asciiArt, 'utf-8');
      onProgress?.(100, '字符画映射完成');
      return {
        outputPath,
        warnings,
        engineUsed: 'Sharp + Luminance Mapper',
        metadata: { width: info.width, height: info.height, lines: info.height, format: 'ASCII' },
        textPreview: asciiArt,
        commandSummary: `ascii-map ${info.width}x${info.height} chars`,
      };
    }

    if (FFMPEG_OUTPUTS.includes(targetFormat)) {
      const tmpPng = path.join(tempDir, `tmp-${Date.now()}-${nanoid(6)}.png`);
      // PPM has no transparency, and hardly any program looks at that of BMP: they would show the black behind it
      if (targetFormat === 'bmp' || targetFormat === 'ppm') pipeline = pipeline.flatten({ background: options.background || '#ffffff' });
      const drawn = await pipeline.png().toFile(tmpPng);
      try {
        // Every resolution level of JPEG 2000 halves the picture, and none can be less than a pixel
        const levels = Math.min(6, Math.floor(Math.log2(Math.max(1, Math.min(drawn.width, drawn.height)))) + 1);
        const extraArgs = targetFormat === 'jp2' ? ['-c:v', 'libopenjpeg', '-numresolution', String(levels)] : [];
        await runFfmpeg(['-y', '-i', tmpPng, ...extraArgs, outputPath], undefined, undefined, signal);
      } finally {
        await fs.unlink(tmpPng).catch(() => {});
      }
      onProgress?.(100, `${targetFormat.toUpperCase()} 编码完成`);
      return {
        outputPath,
        warnings,
        engineUsed: 'Sharp + FFmpeg',
        commandSummary: `sharp -> ffmpeg -> ${targetFormat}${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    // Target-size binary search compression (jpg / webp / avif / png)
    if (picture && hasTargetSize && options.targetSizeKB) {
      const searched = await compressImageToTargetSize(
        picture,
        targetFormat,
        options.targetSizeKB,
        options,
        onProgress,
        signal
      );
      await fs.writeFile(outputPath, searched.buffer);
      await checkPhoto(outputPath);
      const achievedKB = Math.ceil((searched.buffer.length / 1024) * 10) / 10;
      if (searched.buffer.length > options.targetSizeKB * 1024) {
        warnings.push(`已尽力压缩到 ${achievedKB} KB，仍大于目标 ${options.targetSizeKB} KB；请放宽目标，或先缩小尺寸`);
      }
      if (searched.downscaled) {
        warnings.push(`目标体积很小，只降画质会糊成一片，所以把尺寸从 ${picture.width}×${picture.height} 缩小为 ${searched.width}×${searched.height}`);
      }
      onProgress?.(
        100,
        `目标体积压缩完成 (${achievedKB} KB · Q${searched.quality} · ${searched.width}×${searched.height})`
      );
      return {
        outputPath,
        warnings,
        engineUsed: `Sharp Target-Size Search (Q${searched.quality})`,
        metadata: {
          width: searched.width,
          height: searched.height,
          format: targetFormat.toUpperCase(),
        },
        commandSummary: `sharp target<=${options.targetSizeKB}KB -> ${achievedKB}KB (q=${searched.quality}, ${searched.iterations} iters${searched.downscaled ? ', scaled' : ''})${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    // Native Sharp output formats
    pipeline = encodeAs(pipeline, targetFormat, quality, options, {
      ...(picture ? timing(picture) : {}),
      isPhoto,
      density: sourceFormat === 'svg' ? undefined : origMeta.density,
    });

    const info = await pipeline.toFile(outputPath);
    if (['jpg', 'webp', 'avif', 'png'].includes(targetFormat)) await checkPhoto(outputPath);
    onProgress?.(100, `Sharp 编码完成 (${info.width}×${info.pageHeight ?? info.height})`);

    return {
      outputPath,
      warnings,
      engineUsed: 'Sharp (libvips)',
      metadata: {
        width: info.width,
        height: info.pageHeight ?? info.height,
        ...(pageCount > 1 ? { pages: pageCount } : {}),
        format: targetFormat.toUpperCase(),
      },
      commandSummary: `sharp format=${targetFormat} q=${quality}${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
    };
  } finally {
    if (norm.cleanup) {
      await fs.unlink(norm.cleanup).catch(() => {});
    }
  }
}

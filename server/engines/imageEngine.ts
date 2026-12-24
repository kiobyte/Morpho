import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { optimize as optimizeSvg } from 'svgo';
import type {
  ConversionOptions,
  CropAspectPreset,
  CropGravity,
  FileMetadata,
  WatermarkPosition,
} from '../../shared/types.js';
import { runFfmpeg } from './mediaEngine.js';
import { readTextFile } from './textDecoding.js';

// Prevent libvips from holding OS file locks on Windows after reading/converting user images
if (process.platform === 'win32') {
  sharp.cache(false);
}

export interface ImageConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  commandSummary?: string;
}

const ASPECT_RATIO_PRESETS: Record<Exclude<CropAspectPreset, 'none' | 'custom'>, number> = {
  '1:1': 1,
  '4:3': 4 / 3,
  '3:2': 3 / 2,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '3:4': 3 / 4,
  '4:5': 4 / 5,
};

export function parseCropAspectRatio(
  aspect?: CropAspectPreset,
  customRatio?: string
): number | null {
  if (!aspect || aspect === 'none') return null;
  if (aspect !== 'custom') {
    return ASPECT_RATIO_PRESETS[aspect] ?? null;
  }
  const raw = (customRatio ?? '').trim();
  const match = raw.match(/^(\d+(?:\.\d+)?)\s*[:/xX×]\s*(\d+(?:\.\d+)?)$/);
  if (!match) return null;
  const w = Number.parseFloat(match[1]);
  const h = Number.parseFloat(match[2]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  const ratio = w / h;
  if (ratio < 0.1 || ratio > 10) return null;
  return ratio;
}

function computeCropRect(
  width: number,
  height: number,
  targetRatio: number,
  gravity: CropGravity = 'center'
): { left: number; top: number; width: number; height: number } {
  const currentRatio = width / height;
  let cropW = width;
  let cropH = height;

  if (currentRatio > targetRatio) {
    cropH = height;
    cropW = Math.max(1, Math.min(width, Math.round(height * targetRatio)));
  } else {
    cropW = width;
    cropH = Math.max(1, Math.min(height, Math.round(width / targetRatio)));
  }

  let left = Math.floor((width - cropW) / 2);
  let top = Math.floor((height - cropH) / 2);

  if (gravity === 'top') top = 0;
  else if (gravity === 'bottom') top = Math.max(0, height - cropH);
  else if (gravity === 'left') left = 0;
  else if (gravity === 'right') left = Math.max(0, width - cropW);

  return { left, top, width: cropW, height: cropH };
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
  const r = Number.parseInt(full.slice(0, 2), 16) || 255;
  const g = Number.parseInt(full.slice(2, 4), 16) || 255;
  const b = Number.parseInt(full.slice(4, 6), 16) || 255;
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

/** PNG is lossless true colour unless a quality below 100 asks for a palette of at most 256 colours. */
function encodePng(pipe: sharp.Sharp, quality: number): sharp.Sharp {
  // sharp switches to a palette as soon as `quality` or `effort` is present, so they are only passed on purpose
  return quality >= LOSSLESS_PNG
    ? pipe.png({ compressionLevel: 9, palette: false })
    : pipe.png({ compressionLevel: 9, palette: true, quality });
}

async function encodeRasterBufferAtQuality(
  baseBuf: Buffer,
  targetFormat: string,
  quality: number,
  options: ConversionOptions
): Promise<Buffer> {
  let pipe = sharp(baseBuf);
  if (!options.stripMetadata) {
    pipe = pipe.keepExif();
  }
  if (targetFormat === 'jpg') {
    return pipe.flatten({ background: options.background || '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
  }
  if (targetFormat === 'webp') {
    return pipe.webp({ quality, effort: 4, lossless: quality >= 100 }).toBuffer();
  }
  if (targetFormat === 'avif') {
    return pipe.avif({ quality: Math.min(95, quality), effort: 3 }).toBuffer();
  }
  return encodePng(pipe, quality).toBuffer();
}

async function compressImageToTargetSize(
  baseBuf: Buffer,
  baseW: number,
  baseH: number,
  targetFormat: string,
  targetSizeKB: number,
  options: ConversionOptions,
  onProgress?: (pct: number, msg: string) => void
): Promise<{
  buffer: Buffer;
  quality: number;
  width: number;
  height: number;
  iterations: number;
  downscaled: boolean;
}> {
  const targetBytes = Math.max(4 * 1024, Math.round(targetSizeKB * 1024));
  const maxQ = Math.min(96, Math.max(10, options.quality ?? 92));
  const minQ = 5;
  let iterations = 0;

  if (targetFormat === 'png') {
    // Reducing PNG colours is lossy, so true colour wins whenever it already fits
    iterations++;
    const lossless = await encodeRasterBufferAtQuality(baseBuf, 'png', LOSSLESS_PNG, options);
    if (lossless.length <= targetBytes) {
      return { buffer: lossless, quality: 100, width: baseW, height: baseH, iterations, downscaled: false };
    }
  }

  // Quick check at starting high quality: if already within target size, zero quality lost
  iterations++;
  const firstBuf = await encodeRasterBufferAtQuality(baseBuf, targetFormat, maxQ, options);
  if (firstBuf.length <= targetBytes) {
    return { buffer: firstBuf, quality: maxQ, width: baseW, height: baseH, iterations, downscaled: false };
  }

  let lo = minQ;
  let hi = maxQ - 1;
  let bestUnder: { buffer: Buffer; quality: number } | null = null;
  let smallestOver: { buffer: Buffer; quality: number } = { buffer: firstBuf, quality: maxQ };

  // 5–6 binary search iterations converge within ~1-2 quality points of optimal size
  const maxSteps = targetFormat === 'png' ? 4 : 6;
  for (let step = 0; step < maxSteps && lo <= hi; step++) {
    const mid = Math.floor((lo + hi) / 2);
    iterations++;
    onProgress?.(
      50 + Math.round(((step + 1) / maxSteps) * 35),
      `目标体积寻优 (${step + 1}/${maxSteps} · Q${mid} · 目标 ≤ ${targetSizeKB} KB)`
    );
    const probe = await encodeRasterBufferAtQuality(baseBuf, targetFormat, mid, options);
    if (probe.length <= targetBytes) {
      bestUnder = { buffer: probe, quality: mid };
      lo = mid + 1;
    } else {
      if (probe.length < smallestOver.buffer.length) {
        smallestOver = { buffer: probe, quality: mid };
      }
      // PNG palette quantization has a tight size floor on high-entropy images; bail early into downscale if far over budget
      if (targetFormat === 'png' && mid <= 55 && probe.length > targetBytes * 1.65) {
        break;
      }
      hi = mid - 1;
    }
  }

  if (bestUnder) {
    return {
      buffer: bestUnder.buffer,
      quality: bestUnder.quality,
      width: baseW,
      height: baseH,
      iterations,
      downscaled: false,
    };
  }

  // Graceful fallback: if even minQ exceeds targetBytes (e.g. giant noisy 4K image -> 50 KB),
  // adaptively downscale dimensions up to 2 passes so we genuinely satisfy the byte budget.
  let curW = baseW;
  let curH = baseH;
  let curBest = smallestOver;

  for (let pass = 0; pass < 2; pass++) {
    const ratio = Math.sqrt(targetBytes / Math.max(targetBytes + 1, curBest.buffer.length)) * 0.88;
    const scale = Math.min(0.85, Math.max(0.18, ratio));
    const nextW = Math.max(32, Math.round(curW * scale));
    const nextH = Math.max(32, Math.round(curH * scale));
    if (nextW === curW && nextH === curH) break;

    const scaled = await sharp(baseBuf)
      .resize({ width: nextW, height: nextH, fit: 'inside' })
      .png({ compressionLevel: 1 })
      .toBuffer({ resolveWithObject: true });

    const qList = targetFormat === 'png' ? [70, 35] : [62, 38, 18];
    for (const qTry of qList) {
      iterations++;
      const probe = await encodeRasterBufferAtQuality(scaled.data, targetFormat, qTry, options);
      if (probe.length <= targetBytes) {
        return {
          buffer: probe,
          quality: qTry,
          width: scaled.info.width,
          height: scaled.info.height,
          iterations,
          downscaled: true,
        };
      }
      if (probe.length < curBest.buffer.length) {
        curBest = { buffer: probe, quality: qTry };
        curW = scaled.info.width;
        curH = scaled.info.height;
      }
    }
  }

  return {
    buffer: curBest.buffer,
    quality: curBest.quality,
    width: curW,
    height: curH,
    iterations,
    downscaled: curW !== baseW || curH !== baseH,
  };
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

/**
 * Extract largest PNG/bitmap from an ICO or fall back to FFmpeg decoding.
 */
async function normalizeInputForSharp(
  inputPath: string,
  sourceFormat: string,
  tempDir: string
): Promise<{ path: string; cleanup?: string }> {
  if (['bmp', 'ico', 'tga', 'ppm', 'heif', 'qoi', 'jp2'].includes(sourceFormat)) {
    const decodedPath = path.join(tempDir, `decoded-${Date.now()}-${nanoid(6)}.png`);
    await runFfmpeg(['-y', '-i', inputPath, '-frames:v', '1', decodedPath]);
    return { path: decodedPath, cleanup: decodedPath };
  }
  return { path: inputPath };
}

export async function probeImageMetadata(
  filePath: string,
  sourceFormat: string
): Promise<FileMetadata | undefined> {
  try {
    if (['bmp', 'ico', 'tga', 'ppm', 'qoi', 'jp2'].includes(sourceFormat)) {
      return { format: sourceFormat.toUpperCase() };
    }
    const meta = await sharp(filePath, { animated: sourceFormat === 'gif' || sourceFormat === 'webp' }).metadata();
    return {
      width: meta.width,
      height: meta.height,
      format: (meta.format || sourceFormat).toUpperCase(),
      colorSpace: meta.space,
      hasAlpha: meta.hasAlpha,
      pages: meta.pages,
    };
  } catch {
    return { format: sourceFormat.toUpperCase() };
  }
}

export async function convertImage(
  inputPath: string,
  sourceFormat: string,
  targetFormat: string,
  outputPath: string,
  options: ConversionOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void
): Promise<ImageConvertResult> {
  const quality = Math.min(100, Math.max(1, options.quality ?? 85));

  // Special case: SVG -> SVG optimization via SVGO
  if (sourceFormat === 'svg' && targetFormat === 'svg') {
    onProgress?.(30, 'SVGO 正在解析并精简矢量路径');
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
      textPreview: result.data.slice(0, 6000),
      commandSummary: 'svgo --multipass preset-default',
    };
  }

  // Special case: GIF -> MP4 / WEBM / MOV / MKV / APNG via FFmpeg
  if (sourceFormat === 'gif' && ['mp4', 'webm', 'mov', 'mkv', 'apng'].includes(targetFormat)) {
    onProgress?.(20, `FFmpeg 正在将动图转为 ${targetFormat.toUpperCase()}`);
    if (targetFormat === 'mp4' || targetFormat === 'mov' || targetFormat === 'mkv') {
      const args = [
        '-y',
        '-i',
        inputPath,
        '-pix_fmt',
        'yuv420p',
        '-vf',
        'scale=trunc(iw/2)*2:trunc(ih/2)*2',
        '-c:v',
        'libx264',
        '-crf',
        String(options.crf ?? 22),
      ];
      if (targetFormat === 'mp4' || targetFormat === 'mov') args.push('-movflags', 'faststart');
      args.push(outputPath);
      await runFfmpeg(args);
    } else if (targetFormat === 'webm') {
      await runFfmpeg([
        '-y',
        '-i',
        inputPath,
        '-c:v',
        'libvpx-vp9',
        '-b:v',
        '0',
        '-crf',
        String(options.crf ?? 28),
        outputPath,
      ]);
    } else {
      await runFfmpeg(['-y', '-i', inputPath, '-plays', '0', '-f', 'apng', outputPath]);
    }
    onProgress?.(100, '视频动图封装完成');
    return {
      outputPath,
      engineUsed: 'FFmpeg',
      commandSummary: `ffmpeg -i input.gif -> output.${targetFormat}`,
    };
  }

  onProgress?.(15, '读取源图像并初始化像素管线');
  const norm = await normalizeInputForSharp(inputPath, sourceFormat, tempDir);

  try {
    const cropRatio = parseCropAspectRatio(options.cropAspect, options.cropCustomRatio);
    const hasWatermark = Boolean(options.watermarkText && options.watermarkText.trim().length > 0);
    const hasTargetSize =
      Boolean(options.targetSizeKB && options.targetSizeKB > 0) &&
      ['jpg', 'webp', 'avif', 'png'].includes(targetFormat);

    const isAnimatedInput =
      (sourceFormat === 'gif' || sourceFormat === 'webp') &&
      (targetFormat === 'gif' || targetFormat === 'webp') &&
      !cropRatio &&
      !hasWatermark &&
      !hasTargetSize;

    let pipeline = sharp(norm.path, {
      animated: isAnimatedInput,
      density: sourceFormat === 'svg' ? 288 : undefined,
    });

    const origMeta = await pipeline.metadata();

    // Geometry transforms
    if (options.rotate) {
      pipeline = pipeline.rotate(options.rotate);
    } else {
      pipeline = pipeline.rotate(); // auto-orient from EXIF
    }
    if (options.flip) pipeline = pipeline.flip();
    if (options.flop) pipeline = pipeline.flop();

    // Aspect-ratio crop (materialize oriented buffer first so extract coordinates are exact after rotation!)
    let effectiveW: number | undefined;
    if (cropRatio) {
      onProgress?.(25, `正在按比例裁剪图像 (${options.cropAspect === 'custom' ? options.cropCustomRatio : options.cropAspect})`);
      const oriented = await pipeline.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      const rect = computeCropRect(oriented.info.width, oriented.info.height, cropRatio, options.cropGravity);
      pipeline = sharp(oriented.data).extract(rect);
      effectiveW = rect.width;
    } else {
      const rotated90 = options.rotate === 90 || options.rotate === 270;
      effectiveW = rotated90 ? origMeta.height : origMeta.width;
    }

    if (options.grayscale) pipeline = pipeline.grayscale();
    if (options.sharpen) pipeline = pipeline.sharpen();

    // Resizing (account for post-rotation & post-crop effective width)
    let targetW = options.width && options.width > 0 ? Math.round(options.width) : undefined;
    let targetH = options.height && options.height > 0 ? Math.round(options.height) : undefined;

    if (!targetW && !targetH && options.resizePercent && options.resizePercent !== 100 && effectiveW) {
      targetW = Math.max(1, Math.round((effectiveW * options.resizePercent) / 100));
    }

    if (targetW || targetH) {
      pipeline = pipeline.resize({
        width: targetW,
        height: targetH,
        fit: options.fit || 'inside',
        withoutEnlargement: false,
      });
    }

    // SVG Text Watermark overlay (rendered at exact final post-crop/post-resize dimensions)
    if (hasWatermark) {
      onProgress?.(36, '正在叠加矢量文字水印');
      const preWm = await pipeline.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      const wmSvg = buildWatermarkSvg(preWm.info.width, preWm.info.height, options.watermarkText!, {
        position: options.watermarkPosition,
        opacity: options.watermarkOpacity,
        sizePct: options.watermarkSize,
        color: options.watermarkColor,
      });
      pipeline = sharp(preWm.data).composite([{ input: wmSvg, top: 0, left: 0 }]);
    }

    if (!options.stripMetadata) {
      pipeline = pipeline.keepExif();
    }

    const summaryTags: string[] = [];
    if (cropRatio) summaryTags.push(`crop=${options.cropAspect === 'custom' ? options.cropCustomRatio : options.cropAspect}`);
    if (hasWatermark) summaryTags.push(`wm=${options.watermarkPosition || 'bottom-right'}`);

    onProgress?.(45, `正在渲染 ${targetFormat.toUpperCase()} 目标编码`);

    // Output targets
    if (targetFormat === 'ico') {
      const sizes = options.icoSizes?.length ? options.icoSizes : [16, 32, 48, 64, 128];
      const baseBuf = await pipeline.png().toBuffer();
      const entries: Array<{ size: number; data: Buffer }> = [];
      for (const s of sizes) {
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
        engineUsed: 'Sharp + Morpho ICO Packer',
        metadata: { width: Math.max(...sizes), height: Math.max(...sizes), format: 'ICO' },
        commandSummary: `ico-pack sizes=[${sizes.join(',')}]${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    if (targetFormat === 'pdf') {
      const pngBuf = await pipeline.png().toBuffer();
      const pngMeta = await sharp(pngBuf).metadata();
      const w = pngMeta.width || 800;
      const h = pngMeta.height || 600;
      const pdfDoc = await PDFDocument.create();
      const embedded = await pdfDoc.embedPng(pngBuf);
      const page = pdfDoc.addPage([w, h]);
      page.drawImage(embedded, { x: 0, y: 0, width: w, height: h });
      const pdfBytes = await pdfDoc.save();
      await fs.writeFile(outputPath, pdfBytes);
      onProgress?.(100, 'PDF 页面封装完成');
      return {
        outputPath,
        engineUsed: 'Sharp + pdf-lib',
        metadata: { width: w, height: h, pages: 1, format: 'PDF' },
        commandSummary: `pdf-embed ${w}x${h}pt${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    if (targetFormat === 'svg') {
      // Create crisp quantized pixel/mosaic vector trace for small icons OR clean responsive SVG container with embedded lossless PNG
      const { data, info } = await pipeline.png().toBuffer({ resolveWithObject: true });
      const b64 = data.toString('base64');
      const svgOut = [
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${info.width} ${info.height}" width="${info.width}" height="${info.height}">`,
        `  <title>Morpho Vector Container (${info.width}x${info.height})</title>`,
        `  <image href="data:image/png;base64,${b64}" width="${info.width}" height="${info.height}" preserveAspectRatio="xMidYMid meet" />`,
        `</svg>`,
      ].join('\n');
      await fs.writeFile(outputPath, svgOut, 'utf-8');
      onProgress?.(100, 'SVG 矢量容器封装完成');
      return {
        outputPath,
        engineUsed: 'Sharp + Morpho SVG Wrapper',
        metadata: { width: info.width, height: info.height, format: 'SVG' },
        textPreview: svgOut.slice(0, 2000),
        commandSummary: `svg-wrap ${info.width}x${info.height}`,
      };
    }

    if (targetFormat === 'ascii') {
      const asciiWidth = Math.min(120, Math.max(48, options.width ? Math.round(options.width / 8) : 92));
      const { data, info } = await pipeline
        .grayscale()
        .resize({ width: asciiWidth, height: Math.round(asciiWidth * 0.48), fit: 'inside' })
        .raw()
        .toBuffer({ resolveWithObject: true });
      const ramp = '@%#*+=-:. ';
      const rows: string[] = [];
      for (let y = 0; y < info.height; y++) {
        let row = '';
        for (let x = 0; x < info.width; x++) {
          const lum = data[y * info.width + x];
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
        engineUsed: 'Sharp + Luminance Mapper',
        metadata: { width: info.width, height: info.height, lines: info.height, format: 'ASCII' },
        textPreview: asciiArt,
        commandSummary: `ascii-map ${info.width}x${info.height} chars`,
      };
    }

    if (['bmp', 'tga', 'ppm', 'qoi', 'jp2'].includes(targetFormat)) {
      const tmpPng = path.join(tempDir, `tmp-${Date.now()}-${nanoid(6)}.png`);
      await pipeline.png().toFile(tmpPng);
      try {
        const extraArgs = targetFormat === 'jp2' ? ['-c:v', 'libopenjpeg'] : [];
        await runFfmpeg(['-y', '-i', tmpPng, ...extraArgs, outputPath]);
      } finally {
        await fs.unlink(tmpPng).catch(() => {});
      }
      onProgress?.(100, `${targetFormat.toUpperCase()} 编码完成`);
      return {
        outputPath,
        engineUsed: 'Sharp + FFmpeg',
        commandSummary: `sharp -> ffmpeg -> ${targetFormat}${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
      };
    }

    // Target-size binary search compression (jpg / webp / avif / png)
    if (hasTargetSize && options.targetSizeKB) {
      const prepared = await pipeline.png({ compressionLevel: 1 }).toBuffer({ resolveWithObject: true });
      const searched = await compressImageToTargetSize(
        prepared.data,
        prepared.info.width,
        prepared.info.height,
        targetFormat,
        options.targetSizeKB,
        options,
        onProgress
      );
      await fs.writeFile(outputPath, searched.buffer);
      const achievedKB = Math.round((searched.buffer.length / 1024) * 10) / 10;
      onProgress?.(
        100,
        `目标体积压缩完成 (${achievedKB} KB · Q${searched.quality} · ${searched.width}×${searched.height})`
      );
      return {
        outputPath,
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
    if (targetFormat === 'jpg') {
      pipeline = pipeline
        .flatten({ background: options.background || '#ffffff' })
        .jpeg({ quality, mozjpeg: true });
    } else if (targetFormat === 'png') {
      pipeline = encodePng(pipeline, options.pngPalette ? Math.min(quality, LOSSLESS_PNG - 1) : LOSSLESS_PNG);
    } else if (targetFormat === 'webp') {
      pipeline = pipeline.webp({ quality, effort: 5, lossless: quality === 100 });
    } else if (targetFormat === 'avif') {
      pipeline = pipeline.avif({ quality: Math.min(95, quality), effort: 4 });
    } else if (targetFormat === 'gif') {
      pipeline = pipeline.gif({ effort: 7 });
    } else if (targetFormat === 'tiff') {
      pipeline = pipeline.tiff({ quality, compression: 'lzw' });
    }

    const info = await pipeline.toFile(outputPath);
    onProgress?.(100, `Sharp 编码完成 (${info.width}×${info.height})`);

    return {
      outputPath,
      engineUsed: 'Sharp (libvips)',
      metadata: {
        width: info.width,
        height: info.height,
        format: targetFormat.toUpperCase(),
      },
      commandSummary: `sharp format=${targetFormat} q=${quality}${targetW ? ` w=${targetW}` : ''}${summaryTags.length ? ' ' + summaryTags.join(' ') : ''}`,
    };
  } finally {
    if (norm.cleanup) {
      await fs.unlink(norm.cleanup).catch(() => {});
    }
  }
}

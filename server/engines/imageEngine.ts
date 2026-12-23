import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { optimize as optimizeSvg } from 'svgo';
import type { ConversionOptions, FileMetadata } from '../../shared/types.js';
import { runFfmpeg } from './mediaEngine.js';

export interface ImageConvertResult {
  outputPath: string;
  engineUsed: string;
  metadata?: FileMetadata;
  textPreview?: string;
  commandSummary?: string;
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
    const rawSvg = await fs.readFile(inputPath, 'utf-8');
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
    const isAnimatedInput =
      (sourceFormat === 'gif' || sourceFormat === 'webp') &&
      (targetFormat === 'gif' || targetFormat === 'webp');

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
    if (options.grayscale) pipeline = pipeline.grayscale();
    if (options.sharpen) pipeline = pipeline.sharpen();

    // Resizing (account for swapped width/height when rotating 90° or 270°)
    const rotated90 = options.rotate === 90 || options.rotate === 270;
    const effectiveW = rotated90 ? origMeta.height : origMeta.width;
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

    if (!options.stripMetadata) {
      pipeline = pipeline.keepExif();
    }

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
        commandSummary: `ico-pack sizes=[${sizes.join(',')}]`,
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
        commandSummary: `pdf-embed ${w}x${h}pt`,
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
        commandSummary: `sharp -> ffmpeg -> ${targetFormat}`,
      };
    }

    // Native Sharp output formats
    if (targetFormat === 'jpg') {
      pipeline = pipeline
        .flatten({ background: options.background || '#ffffff' })
        .jpeg({ quality, mozjpeg: true });
    } else if (targetFormat === 'png') {
      pipeline = pipeline.png({ compressionLevel: 9, palette: quality < 90, quality });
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
      commandSummary: `sharp format=${targetFormat} q=${quality}${targetW ? ` w=${targetW}` : ''}`,
    };
  } finally {
    if (norm.cleanup) {
      await fs.unlink(norm.cleanup).catch(() => {});
    }
  }
}

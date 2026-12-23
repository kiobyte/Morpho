import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import JSZip from 'jszip';
import type {
  ArchiveEntryInfo,
  FileMetadata,
  PdfCompressPreset,
  PdfImageEncoding,
  PdfImagePageSize,
  PdfSplitMode,
} from '../../shared/types.js';
import { parsePdfPageRange } from '../../shared/pdfRange.js';
import { ConversionCancelledError, runFfmpeg } from './mediaEngine.js';

export interface PdfToolboxResult {
  outputPath: string;
  outputFormat: 'pdf' | 'zip';
  mimeType: string;
  engineUsed: string;
  metadata?: FileMetadata;
  archiveEntries?: ArchiveEntryInfo[];
  commandSummary?: string;
}

export interface PdfMergeInput {
  filePath: string;
  originalName: string;
}

export interface PdfImageInput {
  filePath: string;
  originalName: string;
  sourceFormat: string;
}

export interface ImagesToPdfOptions {
  pageSize?: PdfImagePageSize;
  margin?: number;
  quality?: number;
  imageEncoding?: PdfImageEncoding;
}

export interface SplitPdfOptions {
  pageRange?: string;
  splitMode?: PdfSplitMode;
}

export interface CompressPdfOptions {
  preset?: PdfCompressPreset;
  dpi?: number;
  quality?: number;
  grayscale?: boolean;
}

const FFMPEG_DECODE_IMAGE_FORMATS = new Set(['bmp', 'ico', 'tga', 'ppm', 'heif', 'qoi', 'jp2']);

const COMPRESS_PRESETS: Record<Exclude<PdfCompressPreset, 'custom'>, { dpi: number; quality: number }> = {
  screen: { dpi: 96, quality: 55 },
  ebook: { dpi: 132, quality: 68 },
  balanced: { dpi: 144, quality: 72 },
  print: { dpi: 200, quality: 85 },
};

const MAX_RASTER_DIM = 4096;

function assertNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ConversionCancelledError();
}

/**
 * Load a PDF into pdf-lib, falling back to MuPDF structural re-save when encountering
 * exotic xref/object-stream variants that pdf-lib struggles to parse directly.
 */
async function loadPdfDocumentSafe(bytes: Buffer | Uint8Array): Promise<PDFDocument> {
  try {
    return await PDFDocument.load(bytes, { ignoreEncryption: true });
  } catch (primaryErr) {
    const mupdf = await import('mupdf');
    const doc = mupdf.Document.openDocument(bytes, 'application/pdf');
    try {
      const pdfDoc = doc.asPDF();
      if (!pdfDoc) throw primaryErr;
      const buf = pdfDoc.saveToBuffer('compress,garbage=2');
      try {
        const normalized = Buffer.from(buf.asUint8Array());
        return await PDFDocument.load(normalized, { ignoreEncryption: true });
      } finally {
        buf.destroy();
      }
    } finally {
      doc.destroy();
    }
  }
}

/**
 * 1. Merge multiple PDFs into a single multi-page PDF in exact input order.
 */
export async function mergePdfs(
  inputs: PdfMergeInput[],
  outputPath: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<PdfToolboxResult> {
  if (inputs.length < 2) {
    throw new Error('合并 PDF 至少需要 2 份 PDF 文件');
  }
  assertNotCancelled(signal);
  onProgress?.(10, `正在初始化合并管线 (${inputs.length} 份 PDF)`);

  const mergedDoc = await PDFDocument.create();
  let totalPages = 0;

  for (let i = 0; i < inputs.length; i++) {
    assertNotCancelled(signal);
    const item = inputs[i];
    const bytes = await fs.readFile(item.filePath);
    const srcDoc = await loadPdfDocumentSafe(bytes);
    const indices = srcDoc.getPageIndices();
    const copiedPages = await mergedDoc.copyPages(srcDoc, indices);
    for (const page of copiedPages) {
      mergedDoc.addPage(page);
    }
    totalPages += copiedPages.length;
    onProgress?.(
      12 + Math.round(((i + 1) / inputs.length) * 76),
      `已合并第 ${i + 1}/${inputs.length} 份 (${item.originalName} · ${copiedPages.length} 页)`
    );
  }

  assertNotCancelled(signal);
  onProgress?.(92, `正在写入合并后的 ${totalPages} 页 PDF`);
  const outBytes = await mergedDoc.save({ useObjectStreams: true });
  await fs.writeFile(outputPath, outBytes);

  onProgress?.(100, `PDF 合并完成 (${inputs.length} 份 → ${totalPages} 页)`);
  return {
    outputPath,
    outputFormat: 'pdf',
    mimeType: 'application/pdf',
    engineUsed: 'pdf-lib PDF Merger',
    metadata: {
      pages: totalPages,
      entries: inputs.length,
      format: 'PDF',
    },
    commandSummary: `pdf-merge inputs=${inputs.length} pages=${totalPages}`,
  };
}

/**
 * 2. Combine multiple images into a single multi-page PDF in exact queue order.
 * Supports all Morpho input image formats (PNG/JPG/WebP/AVIF/GIF/TIFF/SVG + FFmpeg-decoded formats).
 */
export async function imagesToPdf(
  inputs: PdfImageInput[],
  outputPath: string,
  options: ImagesToPdfOptions,
  tempDir: string,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<PdfToolboxResult> {
  if (inputs.length < 1) {
    throw new Error('请至少选择 1 张图片以生成 PDF');
  }
  assertNotCancelled(signal);

  const pageSize: PdfImagePageSize = options.pageSize || 'original';
  const margin = Math.max(0, Math.min(120, Math.round(options.margin ?? 24)));
  const quality = Math.min(100, Math.max(20, Math.round(options.quality ?? 88)));
  const imageEncoding: PdfImageEncoding = options.imageEncoding || 'auto';

  onProgress?.(10, `正在装配 ${inputs.length} 张图像至 PDF (${pageSize})`);

  const pdfDoc = await PDFDocument.create();

  for (let i = 0; i < inputs.length; i++) {
    assertNotCancelled(signal);
    const imgInput = inputs[i];
    let decodeTempPath: string | undefined;

    try {
      let srcPath = imgInput.filePath;
      if (FFMPEG_DECODE_IMAGE_FORMATS.has(imgInput.sourceFormat)) {
        decodeTempPath = path.join(tempDir, `img2pdf-${Date.now()}-${nanoid(6)}.png`);
        await runFfmpeg(['-y', '-i', imgInput.filePath, '-frames:v', '1', decodeTempPath], undefined, undefined, signal);
        srcPath = decodeTempPath;
      }

      const pipeline = sharp(srcPath, {
        density: imgInput.sourceFormat === 'svg' ? 216 : undefined,
      }).rotate(); // auto-orient EXIF

      const usePng =
        imageEncoding === 'png' ||
        (imageEncoding === 'auto' && quality >= 98 && ['png', 'svg'].includes(imgInput.sourceFormat));

      let embedded;
      let imgW: number;
      let imgH: number;

      if (usePng) {
        const { data, info } = await pipeline.png({ compressionLevel: 7 }).toBuffer({ resolveWithObject: true });
        imgW = info.width || 800;
        imgH = info.height || 600;
        embedded = await pdfDoc.embedPng(data);
      } else {
        const { data, info } = await pipeline
          .flatten({ background: '#ffffff' })
          .jpeg({ quality, mozjpeg: true })
          .toBuffer({ resolveWithObject: true });
        imgW = info.width || 800;
        imgH = info.height || 600;
        embedded = await pdfDoc.embedJpg(data);
      }

      if (pageSize === 'original') {
        const page = pdfDoc.addPage([imgW, imgH]);
        page.drawImage(embedded, { x: 0, y: 0, width: imgW, height: imgH });
      } else {
        const [pageW, pageH] = pageSize === 'Letter' ? [612, 792] : [595.28, 841.89];
        const page = pdfDoc.addPage([pageW, pageH]);
        const availW = Math.max(32, pageW - margin * 2);
        const availH = Math.max(32, pageH - margin * 2);
        const scale = Math.min(availW / imgW, availH / imgH);
        const drawW = imgW * scale;
        const drawH = imgH * scale;
        const x = (pageW - drawW) / 2;
        const y = (pageH - drawH) / 2;
        page.drawImage(embedded, { x, y, width: drawW, height: drawH });
      }
    } finally {
      if (decodeTempPath) {
        await fs.unlink(decodeTempPath).catch(() => {});
      }
    }

    onProgress?.(
      12 + Math.round(((i + 1) / inputs.length) * 78),
      `已嵌入第 ${i + 1}/${inputs.length} 张图像 (${imgInput.originalName})`
    );
  }

  assertNotCancelled(signal);
  onProgress?.(94, `正在封装 ${inputs.length} 页 PDF 文档`);
  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  await fs.writeFile(outputPath, outBytes);

  onProgress?.(100, `多图合并 PDF 完成 (${inputs.length} 页)`);
  return {
    outputPath,
    outputFormat: 'pdf',
    mimeType: 'application/pdf',
    engineUsed: 'Sharp + pdf-lib',
    metadata: {
      pages: inputs.length,
      entries: inputs.length,
      format: 'PDF',
    },
    commandSummary: `images-to-pdf count=${inputs.length} pageSize=${pageSize} enc=${imageEncoding} q=${quality}`,
  };
}

/**
 * 3. Split a PDF by page range expression (e.g. "1-3, 5, 8-10"):
 *  - 'extract': combine selected pages into a new PDF
 *  - 'burst': export each selected page as an individual PDF inside a ZIP archive
 *  - 'ranges': export each comma-separated range segment as a separate PDF inside a ZIP archive
 */
export async function splitPdf(
  inputPath: string,
  originalName: string,
  outputPath: string,
  options: SplitPdfOptions,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<PdfToolboxResult> {
  assertNotCancelled(signal);
  const splitMode: PdfSplitMode = options.splitMode || 'extract';
  onProgress?.(12, '正在解析 PDF 页面结构');

  const srcBytes = await fs.readFile(inputPath);
  const srcDoc = await loadPdfDocumentSafe(srcBytes);
  const totalPages = srcDoc.getPageCount();
  if (totalPages < 1) {
    throw new Error('源 PDF 不包含任何有效页面');
  }

  const parsed = parsePdfPageRange(options.pageRange, totalPages);
  if (!parsed.ok) {
    throw new RangeValidationError(parsed.error);
  }

  const { pages, zeroBasedIndices, segments } = parsed.value;
  const stem = originalName.replace(/\.pdf$/i, '') || 'document';

  if (splitMode === 'extract') {
    assertNotCancelled(signal);
    onProgress?.(45, `正在提取 ${pages.length}/${totalPages} 页至新 PDF`);
    const outDoc = await PDFDocument.create();
    const copied = await outDoc.copyPages(srcDoc, zeroBasedIndices);
    for (const page of copied) {
      outDoc.addPage(page);
    }
    const outBytes = await outDoc.save({ useObjectStreams: true });
    await fs.writeFile(outputPath, outBytes);

    onProgress?.(100, `已提取 ${pages.length} 页生成新 PDF`);
    return {
      outputPath,
      outputFormat: 'pdf',
      mimeType: 'application/pdf',
      engineUsed: 'pdf-lib Page Extractor',
      metadata: {
        pages: pages.length,
        format: 'PDF',
      },
      commandSummary: `pdf-split mode=extract range="${options.pageRange || 'all'}" (${pages.length}/${totalPages} pages)`,
    };
  }

  // ZIP-packaged split modes ('burst' or 'ranges')
  const zip = new JSZip();
  const archiveEntries: ArchiveEntryInfo[] = [];

  if (splitMode === 'burst') {
    const padWidth = Math.max(2, String(totalPages).length);
    for (let i = 0; i < pages.length; i++) {
      assertNotCancelled(signal);
      const pageNum = pages[i];
      const singleDoc = await PDFDocument.create();
      const [copiedPage] = await singleDoc.copyPages(srcDoc, [pageNum - 1]);
      singleDoc.addPage(copiedPage);
      const singleBytes = await singleDoc.save({ useObjectStreams: true });
      const entryName = `${stem}_page-${String(pageNum).padStart(padWidth, '0')}.pdf`;
      zip.file(entryName, singleBytes, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
      archiveEntries.push({ name: entryName, size: singleBytes.length, isDir: false });
      onProgress?.(
        18 + Math.round(((i + 1) / pages.length) * 68),
        `正在拆分第 ${pageNum} 页 (${i + 1}/${pages.length})`
      );
    }
  } else {
    // 'ranges': each comma-separated segment becomes its own PDF inside ZIP
    const padWidth = Math.max(2, String(segments.length).length);
    for (let i = 0; i < segments.length; i++) {
      assertNotCancelled(signal);
      const seg = segments[i];
      const partDoc = await PDFDocument.create();
      const copiedPages = await partDoc.copyPages(
        srcDoc,
        seg.pages.map((p) => p - 1)
      );
      for (const page of copiedPages) {
        partDoc.addPage(page);
      }
      const partBytes = await partDoc.save({ useObjectStreams: true });
      const entryName = `${stem}_part-${String(i + 1).padStart(padWidth, '0')}_${seg.label}.pdf`;
      zip.file(entryName, partBytes, { compression: 'DEFLATE', compressionOptions: { level: 6 } });
      archiveEntries.push({ name: entryName, size: partBytes.length, isDir: false });
      onProgress?.(
        18 + Math.round(((i + 1) / segments.length) * 68),
        `正在导出分段 ${i + 1}/${segments.length} (${seg.label})`
      );
    }
  }

  assertNotCancelled(signal);
  onProgress?.(92, `正在打包 ${archiveEntries.length} 份拆分 PDF 至 ZIP`);
  const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
  await fs.writeFile(outputPath, zipBuf);

  onProgress?.(100, `已拆分为 ${archiveEntries.length} 份独立 PDF 并打包 ZIP`);
  return {
    outputPath,
    outputFormat: 'zip',
    mimeType: 'application/zip',
    engineUsed: 'pdf-lib + JSZip Splitter',
    metadata: {
      pages: pages.length,
      entries: archiveEntries.length,
      format: 'ZIP',
    },
    archiveEntries,
    commandSummary: `pdf-split mode=${splitMode} range="${options.pageRange || 'all'}" files=${archiveEntries.length}`,
  };
}

/**
 * 4. Compress a PDF using MuPDF WASM resampling + Sharp MozJPEG (with automatic
 * MuPDF lossless structural deflate comparison so tiny vector-only PDFs never bloat).
 */
export async function compressPdf(
  inputPath: string,
  outputPath: string,
  options: CompressPdfOptions,
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<PdfToolboxResult> {
  assertNotCancelled(signal);

  const preset = options.preset && options.preset !== 'custom' ? options.preset : 'balanced';
  const presetDefaults = COMPRESS_PRESETS[preset] || COMPRESS_PRESETS.balanced;
  const dpi = Math.min(300, Math.max(50, Math.round(options.dpi ?? presetDefaults.dpi)));
  const quality = Math.min(95, Math.max(15, Math.round(options.quality ?? presetDefaults.quality)));
  const grayscale = Boolean(options.grayscale);

  onProgress?.(10, `正在加载 PDF 进行压缩重采样 (${dpi} DPI · Q${quality})`);

  const srcBytes = await fs.readFile(inputPath);
  const mupdf = await import('mupdf');
  const doc = mupdf.Document.openDocument(srcBytes, 'application/pdf');

  let totalPages = 0;
  let losslessCandidate: Buffer | null = null;
  const rasterOutDoc = await PDFDocument.create();

  try {
    totalPages = doc.countPages();
    if (totalPages < 1) {
      throw new Error('源 PDF 不包含任何有效页面');
    }

    // Attempt MuPDF structural lossless deflate/garbage collection for size comparison (skipped if grayscale requested)
    if (!grayscale) {
      try {
        const pdfDoc = doc.asPDF();
        if (pdfDoc) {
          const buf = pdfDoc.saveToBuffer('compress,compress-images,compress-fonts,garbage=4');
          try {
            losslessCandidate = Buffer.from(buf.asUint8Array());
          } finally {
            buf.destroy();
          }
        }
      } catch {
        losslessCandidate = null;
      }
    }

    const baseScale = dpi / 72;
    const colorSpace = grayscale ? mupdf.ColorSpace.DeviceGray : mupdf.ColorSpace.DeviceRGB;
    const expectedChannels: 1 | 3 = grayscale ? 1 : 3;

    for (let i = 0; i < totalPages; i++) {
      assertNotCancelled(signal);
      const page = doc.loadPage(i);
      try {
        const bounds = page.getBounds();
        const pageW = Math.max(1, bounds[2] - bounds[0]) || 595.28;
        const pageH = Math.max(1, bounds[3] - bounds[1]) || 841.89;

        // Guard against extreme poster dimensions causing WASM OOM
        const maxSideAtScale = Math.max(pageW, pageH) * baseScale;
        const effScale = maxSideAtScale > MAX_RASTER_DIM ? MAX_RASTER_DIM / Math.max(pageW, pageH) : baseScale;

        const pixmap = page.toPixmap(mupdf.Matrix.scale(effScale, effScale), colorSpace, false, true);
        let jpgBuf: Buffer;
        try {
          const pw = pixmap.getWidth();
          const ph = pixmap.getHeight();
          const stride = pixmap.getStride();
          if (pw > 0 && ph > 0 && stride === pw * expectedChannels) {
            const rawPixels = Buffer.from(pixmap.getPixels());
            jpgBuf = await sharp(rawPixels, {
              raw: { width: pw, height: ph, channels: expectedChannels },
            })
              .jpeg({ quality, mozjpeg: true })
              .toBuffer();
          } else {
            // Safe fallback via PNG if stride has row padding
            const pngBuf = Buffer.from(pixmap.asPNG());
            let pipe = sharp(pngBuf);
            if (grayscale) pipe = pipe.grayscale();
            jpgBuf = await pipe.flatten({ background: '#ffffff' }).jpeg({ quality, mozjpeg: true }).toBuffer();
          }
        } finally {
          pixmap.destroy();
        }

        const embedded = await rasterOutDoc.embedJpg(jpgBuf);
        const outPage = rasterOutDoc.addPage([pageW, pageH]);
        outPage.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
      } finally {
        page.destroy();
      }

      onProgress?.(
        15 + Math.round(((i + 1) / totalPages) * 75),
        `正在重采样压缩第 ${i + 1}/${totalPages} 页 (${dpi} DPI)`
      );
    }
  } finally {
    doc.destroy();
  }

  assertNotCancelled(signal);
  onProgress?.(94, '正在封装压缩后的 PDF 文档');
  const rasterBytes = Buffer.from(await rasterOutDoc.save({ useObjectStreams: true }));

  // Pick the smaller output between rasterized MozJPEG and lossless MuPDF structural deflate (unless grayscale was explicitly requested)
  const useLossless = !grayscale && losslessCandidate !== null && losslessCandidate.length < rasterBytes.length;
  const finalBytes = useLossless ? losslessCandidate! : rasterBytes;

  await fs.writeFile(outputPath, finalBytes);

  const strategyLabel = useLossless
    ? 'MuPDF Structural Deflate'
    : `MuPDF + MozJPEG (${dpi} DPI · Q${quality}${grayscale ? ' · Gray' : ''})`;

  onProgress?.(100, `PDF 压缩完成 (${totalPages} 页)`);
  return {
    outputPath,
    outputFormat: 'pdf',
    mimeType: 'application/pdf',
    engineUsed: strategyLabel,
    metadata: {
      pages: totalPages,
      format: 'PDF',
    },
    commandSummary: useLossless
      ? `pdf-compress lossless garbage=4 pages=${totalPages}`
      : `pdf-compress dpi=${dpi} q=${quality}${grayscale ? ' grayscale=1' : ''} pages=${totalPages}`,
  };
}

export class RangeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeValidationError';
  }
}

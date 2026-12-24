import fs from 'node:fs/promises';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { nanoid } from 'nanoid';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFObject, PDFRawStream, PDFRef, PDFStream } from 'pdf-lib';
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
import { PdfPasswordRequiredError, withPdfDocument } from './pdfiumEngine.js';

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
 * Load a PDF into pdf-lib for page-level editing. pdf-lib cannot decrypt, so encrypted files (and files whose
 * structure it cannot parse) are first rewritten by PDFium. Files that need a password to open are rejected.
 */
async function loadPdfForEditing(bytes: Uint8Array): Promise<PDFDocument> {
  try {
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    if (!doc.isEncrypted && doc.getPageCount() > 0) return doc;
  } catch {
    // Unusual structure: let PDFium repair it below
  }
  const normalized = await withPdfDocument(bytes, (doc) => doc.saveDecrypted());
  return PDFDocument.load(normalized, { updateMetadata: false });
}

/** Lossless shrink: drops unreachable objects, deflates raw streams and packs objects into object streams. */
async function rebuildPdfLossless(bytes: Uint8Array): Promise<Buffer> {
  const doc = await loadPdfForEditing(bytes);
  const { context } = doc;
  const reachable = new Set<PDFRef>();
  const pending: PDFObject[] = [context.trailerInfo.Root, context.trailerInfo.Info].filter(
    (o): o is PDFObject => o !== undefined
  );
  while (pending.length > 0) {
    const obj = pending.pop()!;
    if (obj instanceof PDFRef) {
      if (reachable.has(obj)) continue;
      reachable.add(obj);
      const target = context.lookup(obj);
      if (target) pending.push(target);
    } else if (obj instanceof PDFArray) {
      pending.push(...obj.asArray());
    } else if (obj instanceof PDFDict) {
      pending.push(...obj.values());
    } else if (obj instanceof PDFStream) {
      pending.push(obj.dict);
    }
  }

  const filterKey = PDFName.of('Filter');
  for (const [ref, obj] of context.enumerateIndirectObjects()) {
    if (!reachable.has(ref)) {
      context.delete(ref);
    } else if (
      obj instanceof PDFRawStream &&
      !obj.dict.has(filterKey) &&
      obj.dict.get(PDFName.of('Type')) !== PDFName.of('Metadata')
    ) {
      const deflated = deflateSync(obj.contents, { level: 9 });
      if (deflated.length < obj.contents.length) {
        obj.dict.set(filterKey, PDFName.of('FlateDecode'));
        obj.dict.delete(PDFName.of('DecodeParms'));
        context.assign(ref, PDFRawStream.of(obj.dict, deflated));
      }
    }
  }
  return Buffer.from(await doc.save({ useObjectStreams: true, updateFieldAppearances: false, addDefaultPage: false }));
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
    const srcDoc = await loadPdfForEditing(bytes).catch((err) => {
      throw err instanceof PdfPasswordRequiredError ? new PdfPasswordRequiredError(item.originalName) : err;
    });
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
  const srcDoc = await loadPdfForEditing(srcBytes);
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
 * 4. Compress a PDF by re-rendering pages with PDFium + Sharp MozJPEG, automatically falling back to a
 * lossless structural rebuild when that is smaller, so tiny vector-only PDFs never bloat.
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
  const rasterOutDoc = await PDFDocument.create();
  let losslessCandidate: Buffer | null = null;

  const totalPages = await withPdfDocument(srcBytes, async (doc) => {
    if (doc.pageCount < 1) throw new Error('源 PDF 不包含任何有效页面');

    // Structural rebuild for size comparison (skipped when grayscale is explicitly requested)
    if (!grayscale) losslessCandidate = await rebuildPdfLossless(srcBytes).catch(() => null);

    const baseScale = dpi / 72;
    for (let i = 0; i < doc.pageCount; i++) {
      assertNotCancelled(signal);
      const { width: pageW, height: pageH } = doc.getPageSize(i);

      // Guard against extreme poster dimensions causing WASM OOM
      const scale = Math.min(baseScale, MAX_RASTER_DIM / Math.max(pageW, pageH, 1));
      const { data, width, height, channels } = doc.renderPage(i, scale, { grayscale });
      const jpg = await sharp(data, { raw: { width, height, channels } })
        .toColourspace(grayscale ? 'b-w' : 'srgb')
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();

      const embedded = await rasterOutDoc.embedJpg(jpg);
      rasterOutDoc.addPage([pageW, pageH]).drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
      onProgress?.(
        15 + Math.round(((i + 1) / doc.pageCount) * 75),
        `正在重采样压缩第 ${i + 1}/${doc.pageCount} 页 (${dpi} DPI)`
      );
    }
    return doc.pageCount;
  });

  assertNotCancelled(signal);
  onProgress?.(94, '正在封装压缩后的 PDF 文档');
  const rasterBytes = Buffer.from(await rasterOutDoc.save({ useObjectStreams: true }));

  // Keep whichever is smaller: re-rendered MozJPEG pages or the lossless structural rebuild
  const lossless = losslessCandidate as Buffer | null;
  const useLossless = lossless !== null && lossless.length < rasterBytes.length;
  const finalBytes = useLossless ? lossless : rasterBytes;

  await fs.writeFile(outputPath, finalBytes);

  const strategyLabel = useLossless
    ? 'Lossless Structural Rebuild'
    : `PDFium + MozJPEG (${dpi} DPI · Q${quality}${grayscale ? ' · Gray' : ''})`;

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
      ? `pdf-compress lossless pages=${totalPages}`
      : `pdf-compress dpi=${dpi} q=${quality}${grayscale ? ' grayscale=1' : ''} pages=${totalPages}`,
  };
}

export class RangeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeValidationError';
  }
}

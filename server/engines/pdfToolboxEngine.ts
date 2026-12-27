import fs from 'node:fs/promises';
import path from 'node:path';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { nanoid } from 'nanoid';
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib';
import sharp, { type Sharp } from 'sharp';
import JSZip from 'jszip';
import type {
  ArchiveEntryInfo,
  FileMetadata,
  PdfCompressPreset,
  PdfImageEncoding,
  PdfImagePageSize,
  PdfSplitMode,
} from '../../shared/types.js';
import { zipDate } from './archiveEngine.js';
import { parsePdfPageRange } from '../../shared/pdfRange.js';
import { embedJpeg, embedOriginalJpeg, pictureSizeInPoints, type OriginalJpeg } from './pdfImagePage.js';
import { ConversionCancelledError, runFfmpeg } from './mediaEngine.js';
import { compressImagesInPlace } from './pdfImageCompressor.js';
import { plainFailure } from './plainFailure.js';
import { isSigned, PdfPageCollector, dropUnreachableObjects } from './pdfPageCopy.js';
import { PdfPasswordRequiredError, withPdfDocument } from './pdfiumEngine.js';

export interface PdfToolboxResult {
  outputPath: string;
  outputFormat: 'pdf' | 'zip';
  mimeType: string;
  engineUsed: string;
  metadata?: FileMetadata;
  archiveEntries?: ArchiveEntryInfo[];
  warnings?: string[];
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
  /** Turn every page into one picture. Smallest for complex pages, but text can no longer be selected or searched. */
  rasterize?: boolean;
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

/** Lets the window and other requests have a turn during long work, one of which may be the request to cancel it. */
async function pause(signal?: AbortSignal): Promise<void> {
  await nextTurn();
  assertNotCancelled(signal);
}

const signedNotice = (what: string): string => `${what}带有数字签名，内容一改动签名就会失效；需要有效签名时请用原文件`;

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
async function saveCompact(doc: PDFDocument): Promise<Buffer> {
  dropUnreachableObjects(doc);
  const filterKey = PDFName.of('Filter');
  for (const [ref, obj] of doc.context.enumerateIndirectObjects()) {
    if (
      obj instanceof PDFRawStream &&
      !obj.dict.has(filterKey) &&
      obj.dict.get(PDFName.of('Type')) !== PDFName.of('Metadata')
    ) {
      const deflated = deflateSync(obj.contents, { level: 9 });
      if (deflated.length < obj.contents.length) {
        obj.dict.set(filterKey, PDFName.of('FlateDecode'));
        obj.dict.delete(PDFName.of('DecodeParms'));
        doc.context.assign(ref, PDFRawStream.of(obj.dict, deflated));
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

  const merged = await PdfPageCollector.create();
  const signed: string[] = [];
  let totalPages = 0;

  for (let i = 0; i < inputs.length; i++) {
    assertNotCancelled(signal);
    const item = inputs[i];
    const bytes = await fs.readFile(item.filePath);
    const srcDoc = await loadPdfForEditing(bytes).catch((err) => {
      throw err instanceof PdfPasswordRequiredError ? new PdfPasswordRequiredError(item.originalName) : err;
    });
    if (isSigned(srcDoc)) signed.push(item.originalName);
    const indices = srcDoc.getPageIndices();
    await merged.addPages(srcDoc, indices, () => pause(signal));
    totalPages += indices.length;
    onProgress?.(
      12 + Math.round(((i + 1) / inputs.length) * 76),
      `已合并第 ${i + 1}/${inputs.length} 份 (${item.originalName} · ${indices.length} 页)`
    );
  }

  assertNotCancelled(signal);
  onProgress?.(92, `正在写入合并后的 ${totalPages} 页 PDF`);
  const outBytes = await merged.save();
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
    warnings: signed.length > 0 ? [signedNotice(signed.join('、'))] : undefined,
    commandSummary: `pdf-merge inputs=${inputs.length} pages=${totalPages}`,
  };
}

/** From this quality on, photos go into a PDF as they are. */
const ORIGINAL_JPEG_QUALITY = 85;

/** The picture goes into the PDF as it is, so nothing else would notice that half of it is missing. */
async function readWholeJpeg(filePath: string): Promise<Buffer> {
  await sharp(filePath).resize(64, 64, { fit: 'inside' }).toBuffer();
  return fs.readFile(filePath);
}

async function embedEncoded(doc: PDFDocument, pipeline: Sharp, encoding: 'png' | number): Promise<Omit<OriginalJpeg, 'density'>> {
  const { data, info } = await (encoding === 'png'
    ? pipeline.png({ compressionLevel: 7 })
    : pipeline.flatten({ background: '#ffffff' }).jpeg({ quality: encoding, mozjpeg: true })
  ).toBuffer({ resolveWithObject: true });
  const image = await (encoding === 'png' ? doc.embedPng(data) : embedJpeg(doc, data));
  return { width: info.width, height: info.height, draw: (page, box) => page.drawImage(image, box) };
}

/**
 * 2. Combine multiple images into a single multi-page PDF in exact queue order.
 * Supports all Mutabo input image formats (PNG/JPG/WebP/AVIF/GIF/TIFF/SVG + FFmpeg-decoded formats).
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
  const warnings: string[] = [];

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

      const oversampling = imgInput.sourceFormat === 'svg' ? 3 : 1;
      const density = oversampling > 1 ? 72 * oversampling : undefined;
      const imageMeta = await sharp(srcPath, { density }).metadata();
      const frames = imageMeta.pages ?? 1;
      const pageCount = imgInput.sourceFormat === 'tiff' ? frames : 1;
      if (frames > 1 && (imgInput.sourceFormat === 'gif' || imgInput.sourceFormat === 'webp')) {
        warnings.push(`${imgInput.originalName} 是动图，PDF 中只放入了第 1 帧`);
      }

      const usePng =
        imageEncoding === 'png' ||
        (imageEncoding === 'auto' && quality >= 98 && ['png', 'svg'].includes(imgInput.sourceFormat));

      for (let sourcePage = 0; sourcePage < pageCount; sourcePage++) {
        assertNotCancelled(signal);
        // Encoding a photo again takes seconds and costs quality; only a smaller file is worth that
        const original =
          imgInput.sourceFormat === 'jpg' && (usePng || quality >= ORIGINAL_JPEG_QUALITY)
            ? await embedOriginalJpeg(pdfDoc, await readWholeJpeg(srcPath), { stripMetadata: true })
            : null;
        const picture = original ?? (await embedEncoded(pdfDoc, sharp(srcPath, { density, page: sourcePage }).autoOrient(), usePng ? 'png' : quality));

        if (pageSize === 'original') {
          const size = pictureSizeInPoints(picture.width / oversampling, picture.height / oversampling, oversampling > 1 ? undefined : imageMeta.density);
          picture.draw(pdfDoc.addPage([size.width, size.height]), { x: 0, y: 0, ...size });
        } else {
          const [pageW, pageH] = pageSize === 'Letter' ? [612, 792] : [595.28, 841.89];
          const availW = Math.max(32, pageW - margin * 2);
          const availH = Math.max(32, pageH - margin * 2);
          const scale = Math.min(availW / picture.width, availH / picture.height);
          const [width, height] = [picture.width * scale, picture.height * scale];
          picture.draw(pdfDoc.addPage([pageW, pageH]), { x: (pageW - width) / 2, y: (pageH - height) / 2, width, height });
        }
      }
    } catch (err) {
      const plain = plainFailure(err);
      throw plain === err ? err : new Error(`「${imgInput.originalName}」已损坏或不完整，打不开`, { cause: err });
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
  onProgress?.(94, `正在封装 ${pdfDoc.getPageCount()} 页 PDF 文档`);
  const outBytes = await pdfDoc.save({ useObjectStreams: true });
  await fs.writeFile(outputPath, outBytes);

  onProgress?.(100, `多图合并 PDF 完成 (${pdfDoc.getPageCount()} 页)`);
  return {
    outputPath,
    outputFormat: 'pdf',
    mimeType: 'application/pdf',
    engineUsed: 'Sharp + pdf-lib',
    metadata: {
      pages: pdfDoc.getPageCount(),
      entries: inputs.length,
      format: 'PDF',
    },
    warnings,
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
  const warnings = isSigned(srcDoc) ? [signedNotice('原文件')] : undefined;

  if (splitMode === 'extract') {
    assertNotCancelled(signal);
    onProgress?.(45, `正在提取 ${pages.length}/${totalPages} 页至新 PDF`);
    const extracted = await PdfPageCollector.create();
    await extracted.addPages(srcDoc, zeroBasedIndices, () => pause(signal));
    const outBytes = await extracted.save();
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
      warnings,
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
      const single = await PdfPageCollector.create();
      await single.addPages(srcDoc, [pageNum - 1], () => pause(signal));
      const singleBytes = await single.save();
      const entryName = `${stem}_page-${String(pageNum).padStart(padWidth, '0')}.pdf`;
      zip.file(entryName, singleBytes, { date: zipDate(), compression: 'DEFLATE', compressionOptions: { level: 6 } });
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
      const part = await PdfPageCollector.create();
      await part.addPages(
        srcDoc,
        seg.pages.map((p) => p - 1),
        () => pause(signal)
      );
      const partBytes = await part.save();
      const entryName = `${stem}_part-${String(i + 1).padStart(padWidth, '0')}_${seg.label}.pdf`;
      zip.file(entryName, partBytes, { date: zipDate(), compression: 'DEFLATE', compressionOptions: { level: 6 } });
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
    warnings,
    commandSummary: `pdf-split mode=${splitMode} range="${options.pageRange || 'all'}" files=${archiveEntries.length}`,
  };
}

/**
 * 4. Compress a PDF. By default only the pictures inside it are recompressed, so text, links and forms stay usable;
 * `rasterize` re-renders whole pages instead. A document that cannot be made smaller is returned unchanged.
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
  const settings = `${dpi} DPI · Q${quality}${grayscale ? ' · Gray' : ''}`;

  onProgress?.(10, `正在加载 PDF (${settings})`);
  const srcBytes = await fs.readFile(inputPath);
  const doc = await loadPdfForEditing(srcBytes);
  const totalPages = doc.getPageCount();
  if (totalPages < 1) throw new Error('源 PDF 不包含任何有效页面');

  const pictures = await compressImagesInPlace(
    doc,
    { dpi, quality, grayscale },
    (done, total) => onProgress?.(15 + Math.round((done / total) * (options.rasterize ? 30 : 75)), `正在压缩第 ${done + 1}/${total} 张图片`),
    () => assertNotCancelled(signal)
  );
  let result = await saveCompact(doc);
  let engineUsed = pictures.changed > 0 ? `Image Recompression (${settings})` : 'Lossless Structural Rebuild';

  if (options.rasterize) {
    const raster = await rasterizePages(srcBytes, { dpi, quality, grayscale }, onProgress, signal);
    if (grayscale || raster.length < result.length) {
      result = raster;
      Object.assign(pictures, { untouched: 0, untouchedBytes: 0 });
      engineUsed = `PDFium + MozJPEG (${settings})`;
    }
  }

  assertNotCancelled(signal);
  onProgress?.(94, '正在校验并写入压缩后的 PDF');
  const intact = await withPdfDocument(result, (check) => check.pageCount === totalPages).catch(() => false);
  if (!intact) throw new Error('压缩后的 PDF 校验失败，源文件未改动');
  const mustKeep = grayscale || result.length < srcBytes.length;
  if (!mustKeep) engineUsed = 'Unchanged (already compact)';
  await fs.writeFile(outputPath, mustKeep ? result : srcBytes);

  const warnings: string[] = [];
  if (!mustKeep) warnings.push('这份 PDF 已经足够紧凑，没有可压缩的空间，输出与源文件相同');
  if (pictures.untouched > 0 && grayscale) {
    warnings.push(`有 ${pictures.untouched} 张图片用的是印刷颜色或特殊格式，没有变成黑白；打开“整页变成图片”就能全部变黑白`);
  } else if (pictures.untouchedBytes > result.length / 5) {
    warnings.push(`有 ${pictures.untouched} 张图片用的是印刷颜色或特殊格式，保持了原样；想再小一些，可以打开“整页变成图片”`);
  }
  if (mustKeep && isSigned(doc)) warnings.push(signedNotice('原文件'));

  onProgress?.(100, `PDF 压缩完成 (${totalPages} 页)`);
  return {
    outputPath,
    outputFormat: 'pdf',
    mimeType: 'application/pdf',
    engineUsed,
    metadata: {
      pages: totalPages,
      format: 'PDF',
    },
    warnings,
    commandSummary: `pdf-compress dpi=${dpi} q=${quality}${grayscale ? ' grayscale=1' : ''}${options.rasterize ? ' rasterize=1' : ''} images=${pictures.changed} pages=${totalPages}`,
  };
}

async function rasterizePages(
  srcBytes: Uint8Array,
  { dpi, quality, grayscale }: { dpi: number; quality: number; grayscale: boolean },
  onProgress?: (pct: number, msg: string) => void,
  signal?: AbortSignal
): Promise<Buffer> {
  const out = await PDFDocument.create();
  await withPdfDocument(srcBytes, async (doc) => {
    for (let i = 0; i < doc.pageCount; i++) {
      assertNotCancelled(signal);
      const { width: pageW, height: pageH } = doc.getPageSize(i);
      // Guard against extreme poster dimensions causing WASM OOM
      const scale = Math.min(dpi / 72, MAX_RASTER_DIM / Math.max(pageW, pageH, 1));
      const { data, width, height, channels } = doc.renderPage(i, scale, { grayscale });
      const jpg = await sharp(data, { raw: { width, height, channels } })
        .toColourspace(grayscale ? 'b-w' : 'srgb')
        .jpeg({ quality, mozjpeg: true })
        .toBuffer();
      out.addPage([pageW, pageH]).drawImage(await embedJpeg(out, jpg), { x: 0, y: 0, width: pageW, height: pageH });
      onProgress?.(45 + Math.round(((i + 1) / doc.pageCount) * 45), `正在重绘第 ${i + 1}/${doc.pageCount} 页 (${dpi} DPI)`);
    }
  });
  return Buffer.from(await out.save({ useObjectStreams: true }));
}

export class RangeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RangeValidationError';
  }
}

import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import type {
  ArchiveEntryInfo,
  ConversionOptions,
  ConversionResult,
  FileMetadata,
  FormatDetectionInfo,
} from '../../shared/types.js';
import { formatOutputFilename } from '../../shared/namingTemplate.js';
import { hasTextSnippet, MAX_PREVIEW_BYTES } from '../../shared/preview.js';
import {
  CONVERSION_MAP,
  FORMAT_BY_ID,
  getCategoryForFormat,
} from '../registry/formats.js';
import { sniffFileFormat } from '../registry/fileSniffer.js';
import { probeImageMetadata } from './imageEngine.js';
import { runImageJob } from './imageJob.js';
import { ConversionCancelledError, convertMedia, probeMediaMetadata } from './mediaEngine.js';
import { mergeMedia } from './mediaMerge.js';
import { MERGE_TARGETS, type MediaMergeOptions } from '../../shared/mediaLimits.js';
import { runDataJob } from './dataJob.js';
import { convertDocument } from './docEngine.js';
import { plainFailure, reasonOf } from './plainFailure.js';
import {
  verifyArchivePassword,
  convertArchive,
  inspectArchive,
  packSingleFileToArchive,
} from './archiveEngine.js';
import { countLines, readTextFile, readTextStart, startOf } from './textDecoding.js';
import { LockedFileError } from './lockedFile.js';
import { ocrImageToDocument } from './ocrEngine.js';
import { withPdfDocument } from './pdfiumEngine.js';
import { renameWhenFree } from './safeFiles.js';
import { mapAtOnce } from './mapAtOnce.js';
import { convertEncodingOrUtility } from './encodeEngine.js';
import {
  compressPdf,
  imagesToPdf,
  mergePdfs,
  RangeValidationError,
  splitPdf,
  type CompressPdfOptions,
  type ImagesToPdfOptions,
  type PdfToolboxResult,
  type SplitPdfOptions,
} from './pdfToolboxEngine.js';

export interface StoredUpload {
  id: string;
  filePath: string;
  nativeVersion?: string;
  originalName: string;
  sourceFormat: string;
  mimeType: string;
  size: number;
  detection?: FormatDetectionInfo;
  metadata?: FileMetadata;
  textSnippet?: string;
  /** Cannot be read before `unlock` was given the right password. */
  locked?: boolean;
  inspectionError?: string;
  /** Of an archive that was unlocked. It is never written down or sent anywhere. */
  password?: string;
  sensitive?: boolean;
  createdAt: number;
}

export interface StoredOutput {
  jobId: string;
  uploadId: string;
  outputPath: string;
  outputName: string;
  outputFormat: string;
  mimeType: string;
  result: ConversionResult;
  createdAt: number;
}

/** Names of copies of the user's PDFs without their password start with this. */
const OPENED = 'opened-';

/** Counting every line of a large file would take longer than adding it. */
const MAX_PROBED_TEXT_BYTES = 16 * 1024 * 1024;

export interface ProgressEvent {
  jobId: string;
  progress: number;
  stageMessage: string;
  status: 'converting' | 'done' | 'error';
  result?: ConversionResult;
  error?: string;
}

export class ConversionValidationError extends Error {
  public readonly statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'ConversionValidationError';
    this.statusCode = statusCode;
  }
}

// Native files stay on disk. Keep the identity and timestamps on the server, never in the preview URL.
export const sourceVersion = (st: BigIntStats): string => [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');

export async function checkSource(upload: StoredUpload, stat?: BigIntStats): Promise<void> {
  if (!upload.nativeVersion) return;
  const file = stat ?? await fs.stat(upload.filePath, { bigint: true }).catch(() => null);
  if (!file?.isFile()) throw new ConversionValidationError('源文件已失效，请重新添加', 404);
  if (sourceVersion(file) !== upload.nativeVersion) throw new ConversionValidationError('原文件已更改，请重新添加', 409);
}

export async function checkSources(uploads: StoredUpload[]): Promise<void> {
  await mapAtOnce(uploads.filter((u) => u.nativeVersion), 8, (upload) => checkSource(upload));
}

export class ConversionManager {
  public readonly tempRoot: string;
  public readonly uploadsDir: string;
  public readonly outputsDir: string;
  // A path opened in place can also be inside the runtime directory. Unlocking or releasing it
  // must not let a later sweep delete the original, or its parent.
  private readonly nativeFiles = new Set<string>();
  private readonly unlocking = new Set<string>();
  public readonly uploads = new Map<string, StoredUpload>();
  public readonly outputs = new Map<string, StoredOutput>();
  public readonly activeJobs = new Map<string, AbortController>();
  public readonly events = new EventEmitter();

  constructor(baseDir: string) {
    this.tempRoot = path.join(baseDir, 'mutabo-runtime-tmp');
    this.uploadsDir = path.join(this.tempRoot, 'uploads');
    this.outputsDir = path.join(this.tempRoot, 'outputs');
  }

  async init(): Promise<void> {
    await fs.mkdir(this.uploadsDir, { recursive: true });
    await fs.mkdir(this.outputsDir, { recursive: true });
    // Prune stale temporary files left over from prior sessions (> 24h)
    await this.cleanupStaleTempFiles(24 * 60 * 60 * 1000);
    // Copies without their password do not wait that long when the app was ended by force
    for (const name of await fs.readdir(this.uploadsDir)) {
      const left = path.join(this.uploadsDir, name);
      if (name.startsWith(OPENED) && !this.nativeFiles.has(path.resolve(left))) await fs.rm(left, { force: true, maxRetries: 3 }).catch(() => {});
    }
  }

  async cleanupStaleTempFiles(maxAgeMs: number): Promise<void> {
    const cutoff = Date.now() - maxAgeMs;
    const known = new Set([
      ...this.nativeFiles,
      ...[...this.outputs.values()].map((o) => path.resolve(o.outputPath)),
      ...[...this.uploads.values()].map((u) => path.resolve(u.filePath)),
    ]);
    // A newly written thumbnail changes the directory timestamp, not the age of older pictures.
    const pictures = path.join(this.tempRoot, 'pictures');
    const dirs = [this.uploadsDir, this.outputsDir, this.tempRoot];
    if ((await fs.lstat(pictures).catch(() => null))?.isDirectory()) dirs.push(pictures);
    for (const dir of dirs) {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        if (dir === this.tempRoot && ['uploads', 'outputs', 'pictures'].includes(entry.name)) continue;
        if (dir === pictures && (!entry.isFile() || !/(-(wide|small)\.webp$|-full\.png$|^making-|^decoded-.*\.png$)/.test(entry.name))) continue;
        const full = path.join(dir, entry.name);
        if (known.has(path.resolve(full))) continue;
        if (entry.isDirectory() && [...this.nativeFiles].some(file => file.startsWith(path.resolve(full) + path.sep))) continue;
        const st = await fs.lstat(full).catch((err) => {
          if (err.code === 'ENOENT') return null;
          throw err;
        });
        if (st && st.mtimeMs < cutoff) {
          await fs.rm(full, { recursive: dir !== pictures, force: true, maxRetries: 5 });
        }
      }
    }
  }

  async probeFile(filePath: string, formatId: string): Promise<Pick<StoredUpload, 'metadata' | 'textSnippet' | 'locked' | 'inspectionError'>> {
    const cat = getCategoryForFormat(formatId);
    if (cat === 'image') {
      let metadata: FileMetadata | undefined;
      try {
        metadata = await probeImageMetadata(filePath, formatId);
      } catch (err) {
        return { metadata: { format: formatId.toUpperCase() }, inspectionError: reasonOf(plainFailure(err, formatId), '打不开这个文件') };
      }
      if (formatId === 'svg') {
        const text = await readTextStart(filePath, 16_004);
        const textSnippet = startOf(text, 4000);
        return { metadata: { ...metadata, snippetTruncated: text.length > textSnippet.length }, textSnippet };
      }
      return { metadata };
    }
    if (cat === 'video' || cat === 'audio') {
      try {
        const metadata = await probeMediaMetadata(filePath);
        return metadata ? { metadata } : { inspectionError: '无法读取媒体信息' };
      } catch (err) {
        return { inspectionError: reasonOf(plainFailure(err, formatId), '无法读取媒体信息') };
      }
    }
    if (formatId === 'pdf') {
      try {
        if ((await fs.stat(filePath)).size > MAX_PREVIEW_BYTES) return { metadata: { format: 'PDF' } };
        const pages = await withPdfDocument(await fs.readFile(filePath), (doc) => doc.pageCount);
        return { metadata: { pages: Math.max(1, pages), format: 'PDF' } };
      } catch (err) {
        if (err instanceof LockedFileError) return { metadata: { format: 'PDF' }, locked: true };
        return { metadata: { format: 'PDF' }, inspectionError: reasonOf(plainFailure(err, formatId), '打不开这个文件') };
      }
    }
    if (['zip', '7z', 'rar', 'iso', 'cab'].includes(formatId)) {
      const format = formatId.toUpperCase();
      try {
        const { entries, locked } = await inspectArchive(filePath, formatId);
        return { metadata: { entries, format }, locked };
      } catch (err) {
        return { metadata: { format }, inspectionError: reasonOf(plainFailure(err, formatId), '打不开这个文件') };
      }
    }
    if (hasTextSnippet(formatId)) {
      try {
        if ((await fs.stat(filePath)).size > MAX_PROBED_TEXT_BYTES) {
          return { metadata: { format: formatId.toUpperCase(), snippetTruncated: true }, textSnippet: startOf(await readTextStart(filePath, 32_000), 6000) };
        }
        const raw = await readTextFile(filePath);
        return {
          metadata: { lines: countLines(raw), chars: raw.length, format: formatId.toUpperCase() },
          textSnippet: startOf(raw, 6000),
        };
      } catch {
        return {};
      }
    }
    return { metadata: { format: formatId.toUpperCase() } };
  }

  async registerUpload(
    filePath: string,
    originalName: string,
    sourceFormat: string,
    mimeType: string,
    detection?: FormatDetectionInfo,
    nativeVersion?: string
  ): Promise<StoredUpload> {
    if (nativeVersion && this.isTemporary(filePath)) this.nativeFiles.add(path.resolve(filePath));
    const st = await fs.stat(filePath);
    const id = nanoid(12);
    const probed = await this.probeFile(filePath, sourceFormat);
    const record: StoredUpload = {
      id,
      filePath,
      nativeVersion,
      originalName,
      sourceFormat,
      mimeType: mimeType || FORMAT_BY_ID[sourceFormat]?.mimeTypes[0] || 'application/octet-stream',
      size: st.size,
      detection,
      ...probed,
      createdAt: Date.now(),
    };
    await checkSource(record);
    this.uploads.set(id, record);
    return record;
  }

  /**
   * Tries a password on a file, and says whether it was the right one. From then on the file is like any other: an archive
   * is opened with the password each time, and of a PDF there is a temporary copy that has none.
   */
  async unlock(uploadId: string, password: string, signal?: AbortSignal): Promise<StoredUpload | null> {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new ConversionValidationError('源文件已失效，请重新添加', 404);
    if (signal?.aborted) throw new ConversionCancelledError();
    if (!upload.locked) throw new ConversionValidationError('文件未锁定', 400);
    if (this.unlocking.has(uploadId)) throw new ConversionValidationError('正在验证这个文件的密码', 409);
    const requireCurrent = () => {
      if (signal?.aborted || this.uploads.get(uploadId) !== upload) throw new ConversionCancelledError();
    };
    this.unlocking.add(uploadId);
    try {
      await checkSource(upload);
      requireCurrent();
      if (upload.sourceFormat === 'pdf') {
        const source = upload.filePath;
        const { pages, bytes } = await withPdfDocument(await fs.readFile(source), (doc) => ({
          pages: doc.pageCount,
          bytes: doc.saveDecrypted(),
        }), password);
        requireCurrent();
        const copy = path.join(this.uploadsDir, `${OPENED}${nanoid(12)}.pdf`);
        const handle = await fs.open(copy, 'wx', 0o600);
        try {
          try {
            await handle.writeFile(bytes);
          } finally {
            await handle.close();
          }
          await checkSource(upload);
          requireCurrent();
          // The original on disk belongs to the user. Only retire a temporary upload at the commit point.
          if (!upload.nativeVersion && this.isTemporary(source)) {
            await this.removeTemporary(source);
            // The upload may have been released while the old file was being retired.
            if (this.uploads.get(uploadId) !== upload) throw new ConversionCancelledError();
          }
          delete upload.nativeVersion; // the opened PDF is a private snapshot owned by this session
          Object.assign(upload, { filePath: copy, createdAt: Date.now(), locked: false, metadata: { format: 'PDF', pages } });
        } catch (err) {
          await fs.rm(copy, { force: true, maxRetries: 3 });
          throw err;
        }
      } else {
        const verified = await verifyArchivePassword(upload.filePath, upload.sourceFormat, password, signal);
        await checkSource(upload);
        if (!verified) return null;
        requireCurrent();
        Object.assign(upload, { password, locked: false, metadata: { ...upload.metadata, entries: verified.entries } });
      }
      upload.sensitive = true;
      delete upload.inspectionError;
    } catch (err) {
      if (err instanceof LockedFileError) return null;
      throw err;
    } finally {
      this.unlocking.delete(uploadId);
    }
    return upload;
  }

  async registerOutputAsNewUpload(jobId: string): Promise<StoredUpload> {
    const out = this.outputs.get(jobId);
    if (!out) throw new Error('找不到对应的转换产物');
    const copyPath = path.join(this.uploadsDir, `chain-${nanoid()}${path.extname(out.outputPath)}`);
    await fs.copyFile(out.outputPath, copyPath);
    const sniffed = await sniffFileFormat(copyPath, out.outputName, out.mimeType);
    const upload = await this.registerUpload(copyPath, out.outputName, sniffed.formatId, out.mimeType, sniffed.detection);
    upload.sensitive = out.result.sensitive;
    return upload;
  }

  cancelJob(jobId: string): boolean {
    const controller = this.activeJobs.get(jobId);
    if (!controller || controller.signal.aborted) return false;
    // The owner keeps the ID until its worker and all temporary writes have stopped.
    controller.abort();
    return true;
  }

  async runConversion(
    uploadId: string,
    targetFormat: string,
    options: ConversionOptions = {},
    providedJobId?: string
  ): Promise<ConversionResult> {
    const upload = this.uploads.get(uploadId);
    if (!upload) throw new ConversionValidationError('源文件已失效，请重新添加', 404);

    const targetDef = FORMAT_BY_ID[targetFormat];
    if (!targetDef) throw new ConversionValidationError(`未知目标格式: ${targetFormat}`, 400);

    // Strictly enforce valid domain conversion matrix
    const allowedTargets = CONVERSION_MAP[upload.sourceFormat] || [];
    if (!allowedTargets.includes(targetFormat)) {
      throw new ConversionValidationError(
        `${upload.sourceFormat.toUpperCase()} 格式不支持转换为 ${targetFormat.toUpperCase()}`,
        400
      );
    }

    if (providedJobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(providedJobId)) {
      throw new ConversionValidationError('非法任务标识符 (jobId)', 400);
    }

    // PDF -> PDF self-route delegates directly to the PDF Toolbox (compress or page-range split)
    if (upload.sourceFormat === 'pdf' && targetFormat === 'pdf') {
      if (options.pdfOperation === 'split') {
        return this.runPdfSplit(
          uploadId,
          {
            pageRange: options.pdfPageRange,
            splitMode: options.pdfSplitMode,
            namingTemplate: options.namingTemplate,
            batchSeq: options.batchSeq,
          },
          providedJobId
        );
      }
      return this.runPdfCompress(
        uploadId,
        {
          preset: options.pdfCompressPreset,
          dpi: options.pdfCompressDpi,
          quality: options.pdfCompressQuality,
          grayscale: options.pdfCompressGrayscale,
          rasterize: options.pdfCompressRasterize,
          namingTemplate: options.namingTemplate,
          batchSeq: options.batchSeq,
        },
        providedJobId
      );
    }

    const jobId = providedJobId || nanoid(12);
    const started = Date.now();
    const safeDiskName = `${jobId}.${targetDef.ext}`;
    const resolvedOutputsRoot = path.resolve(this.outputsDir);
    let outputPath = path.resolve(resolvedOutputsRoot, safeDiskName);
    if (!outputPath.startsWith(resolvedOutputsRoot + path.sep)) {
      throw new ConversionValidationError('非法的输出路径', 400);
    }

    const emitProgress = (progress: number, stageMessage: string) => {
      this.events.emit(jobId, {
        jobId,
        progress,
        stageMessage,
        status: 'converting',
      } satisfies ProgressEvent);
    };

    const controller = new AbortController();
    if (this.activeJobs.has(jobId)) throw new ConversionValidationError('这次运行已经在进行中', 409);
    this.activeJobs.set(jobId, controller);

    try {
      await checkSource(upload);
      emitProgress(5, '正在准备');

      const srcCat = getCategoryForFormat(upload.sourceFormat);
      let engineUsed = targetDef.engine;
      let metadata: FileMetadata | undefined;
      let textPreview: string | undefined;
      let archiveEntries: ArchiveEntryInfo[] | undefined;
      let commandSummary: string | undefined;
      let warnings: string[] | undefined;
      let returnedFormat: string | undefined;
      let actualDef = targetDef;

      // Route 1: Universal Hash / Base64 / DataURI / Hex / CSS
      if (
        ['hash', 'base64', 'datauri', 'hex'].includes(targetFormat) ||
        ['base64', 'hex', 'css'].includes(upload.sourceFormat)
      ) {
        const res = await convertEncodingOrUtility(
          upload.filePath,
          upload.originalName,
          upload.sourceFormat,
          upload.mimeType,
          targetFormat,
          outputPath,
          options,
          emitProgress
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      }
      // Route 2: Archive-to-Archive OR Any-file-to-Archive
      else if (srcCat === 'archive') {
        const res = await convertArchive(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal,
          upload.originalName,
          upload.password
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        archiveEntries = res.archiveEntries;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      } else if (['zip', 'tar', 'targz', 'gz', '7z'].includes(targetFormat)) {
        const res = await packSingleFileToArchive(
          upload.filePath,
          upload.originalName,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        archiveEntries = res.archiveEntries;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      }
      // Route 3a: Image -> Offline OCR Document (TXT / MD / DOCX)
      else if (srcCat === 'image' && ['txt', 'md', 'docx'].includes(targetFormat)) {
        const res = await ocrImageToDocument(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      }
      // Route 3b: Images
      else if (srcCat === 'image') {
        const res = await runImageJob(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      }
      // Route 4: Video & Audio
      else if (srcCat === 'video' || srcCat === 'audio') {
        const res = await convertMedia(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
      }
      // Route 5: Structured Data & Spreadsheets
      else if (srcCat === 'data') {
        const res = await runDataJob(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal,
          upload.originalName
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
        archiveEntries = res.archiveEntries;
        returnedFormat = res.outputFormat;
      }
      // Route 6: Documents & Subtitles
      else {
        const res = await convertDocument(
          upload.filePath,
          upload.sourceFormat,
          targetFormat,
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          controller.signal,
          upload.originalName
        );
        engineUsed = res.engineUsed;
        metadata = res.metadata;
        textPreview = res.textPreview;
        archiveEntries = res.archiveEntries;
        commandSummary = res.commandSummary;
        warnings = res.warnings;
        returnedFormat = res.outputFormat;
      }
      if (returnedFormat && returnedFormat !== targetFormat) {
        actualDef = FORMAT_BY_ID[returnedFormat];
        const renamed = path.join(resolvedOutputsRoot, `${jobId}.${actualDef.ext}`);
        await renameWhenFree(outputPath, renamed);
        outputPath = renamed;
      }

      if (controller.signal.aborted) {
        throw new ConversionCancelledError();
      }

      await checkSource(upload);
      const outStat = await fs.stat(outputPath);
      if (controller.signal.aborted) throw new ConversionCancelledError();
      const expectsNonEmpty =
        ['image', 'video', 'audio', 'archive'].includes(actualDef.category) ||
        ['pdf', 'docx', 'xlsx'].includes(actualDef.id);
      if (expectsNonEmpty && outStat.size === 0) {
        throw new Error('转换结果文件为空，未生成有效文件');
      }
      const durationMs = Math.max(1, Date.now() - started);
      const sizeDeltaPercent =
        upload.size > 0
          ? Math.round(((outStat.size - upload.size) / upload.size) * 1000) / 10
          : 0;

      const outputName = formatOutputFilename(options.namingTemplate, {
        originalName: upload.originalName,
        targetExt: actualDef.ext,
        targetFormat: actualDef.id,
        sourceFormat: upload.sourceFormat,
        width: metadata?.width ?? upload.metadata?.width,
        height: metadata?.height ?? upload.metadata?.height,
        seq: options.batchSeq,
      });

      const mimeType = actualDef.mimeTypes[0] || 'application/octet-stream';
      const result: ConversionResult = {
        sensitive: upload.sensitive,
        jobId,
        outputName,
        outputFormat: actualDef.id,
        outputCategory: actualDef.category,
        outputSize: outStat.size,
        sourceSize: upload.size,
        sizeDeltaPercent,
        durationMs,
        engineUsed,
        downloadUrl: `/api/download/${jobId}`,
        previewUrl: `/api/preview/output/${jobId}`,
        mimeType,
        metadata,
        textPreview,
        archiveEntries,
        warnings,
        commandSummary,
      };

      this.outputs.set(jobId, {
        jobId,
        uploadId,
        outputPath,
        outputName,
        outputFormat: actualDef.id,
        mimeType,
        result,
        createdAt: Date.now(),
      });

      this.events.emit(jobId, {
        jobId,
        progress: 100,
        stageMessage: `完成 (${durationMs} ms)`,
        status: 'done',
        result,
      } satisfies ProgressEvent);

      return result;
    } catch (thrown) {
      const err = plainFailure(thrown, upload.sourceFormat);
      if (err instanceof LockedFileError) Object.assign(upload, { locked: true, password: undefined }); // it can be tried again
      await this.removeTemporary(outputPath);
      const msg = err instanceof Error ? err.message : String(err);
      this.events.emit(jobId, {
        jobId,
        progress: 0,
        stageMessage: err instanceof ConversionCancelledError ? '已取消' : '转换失败',
        status: 'error',
        error: msg,
      } satisfies ProgressEvent);
      throw err;
    } finally {
      this.activeJobs.delete(jobId);
    }
  }

  /** Uploads chosen from disk point to the user's own file, which is never ours to delete. */
  private isTemporary(filePath: string): boolean {
    return path.resolve(filePath).startsWith(path.resolve(this.tempRoot) + path.sep);
  }

  private async removeTemporary(filePath: string): Promise<void> {
    if (this.isTemporary(filePath) && !this.nativeFiles.has(path.resolve(filePath))) await fs.rm(filePath, { force: true, maxRetries: 5, retryDelay: 100 });
  }

  /** Forgets an upload and the job made from it, for callers that have stored the result elsewhere. */
  async release(uploadId: string, jobId?: string): Promise<void> {
    const upload = this.uploads.get(uploadId);
    const files = [!upload?.nativeVersion && upload?.filePath, jobId && this.outputs.get(jobId)?.outputPath];
    for (const file of files) if (file) await this.removeTemporary(file);
    this.uploads.delete(uploadId);
    if (jobId) this.outputs.delete(jobId);
  }

  /** Frees temporary files nobody has used for `maxAgeMs`; results that were saved to disk stay available from there. */
  async releaseOldFiles(maxAgeMs: number): Promise<void> {
    if (this.activeJobs.size > 0 || this.unlocking.size > 0) return; // their inputs and work folders may be older than the limit
    const cutoff = Date.now() - maxAgeMs;
    for (const output of [...this.outputs.values()]) {
      if (output.createdAt >= cutoff || !this.isTemporary(output.outputPath)) continue;
      const { savedPath } = output.result;
      await this.removeTemporary(output.outputPath);
      if (savedPath && existsSync(savedPath)) output.outputPath = savedPath;
      else this.outputs.delete(output.jobId);
    }
    const inUse = new Set([...this.outputs.values()].filter((o) => o.createdAt >= cutoff).map((o) => o.uploadId));
    for (const upload of [...this.uploads.values()]) {
      if (upload.nativeVersion || upload.createdAt >= cutoff || inUse.has(upload.id) || !this.isTemporary(upload.filePath)) continue;
      this.uploads.delete(upload.id);
      await this.removeTemporary(upload.filePath);
    }
    await this.cleanupStaleTempFiles(maxAgeMs);
  }

  /** Stops everything still running and removes this session's temporary files. */
  async dispose(): Promise<void> {
    for (const controller of this.activeJobs.values()) controller.abort();
    const files = [
      ...[...this.outputs.values()].map((o) => o.outputPath),
      ...[...this.uploads.values()].filter((u) => !u.nativeVersion).map((u) => u.filePath),
    ];
    await Promise.all(files.map((f) => this.removeTemporary(f)));
    this.outputs.clear();
    this.uploads.clear();
  }

  private sanitizeToolboxFilename(rawName: string | undefined, fallbackStem: string, ext: string): string {
    const base = path.basename((rawName || '').replace(/\0/g, '').trim());
    const stripped = base
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
      .replace(new RegExp(`\\.+${ext}$`, 'i'), '')
      .replace(/^\.+|\.+$/g, '')
      .trim()
      .slice(0, 120);
    const stem = stripped || fallbackStem.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 100) || 'mutabo-pdf';
    return `${stem}.${ext}`;
  }

  private async runToolboxJob(params: {
    sources: StoredUpload[];
    sourceSize: number;
    outputExt: string;
    outputName: string;
    providedJobId?: string;
    executor: (
      outputPath: string,
      emitProgress: (progress: number, stageMessage: string) => void,
      signal: AbortSignal
    ) => Promise<PdfToolboxResult>;
  }): Promise<ConversionResult> {
    const { sources, sourceSize, outputExt, outputName, providedJobId, executor } = params;

    if (providedJobId !== undefined && !/^[a-zA-Z0-9_-]{4,64}$/.test(providedJobId)) {
      throw new ConversionValidationError('非法任务标识符 (jobId)', 400);
    }

    const jobId = providedJobId || nanoid(12);
    const started = Date.now();
    const safeDiskName = `${jobId}.${outputExt}`;
    const resolvedOutputsRoot = path.resolve(this.outputsDir);
    const outputPath = path.resolve(resolvedOutputsRoot, safeDiskName);
    if (!outputPath.startsWith(resolvedOutputsRoot + path.sep)) {
      throw new ConversionValidationError('非法的输出路径', 400);
    }

    const emitProgress = (progress: number, stageMessage: string) => {
      this.events.emit(jobId, {
        jobId,
        progress,
        stageMessage,
        status: 'converting',
      } satisfies ProgressEvent);
    };

    const controller = new AbortController();
    if (this.activeJobs.has(jobId)) throw new ConversionValidationError('这次运行已经在进行中', 409);
    this.activeJobs.set(jobId, controller);

    try {
      await checkSources(sources);
      emitProgress(5, '正在准备');
      const res = await executor(outputPath, emitProgress, controller.signal);
      await checkSources(sources);

      if (controller.signal.aborted) {
        throw new ConversionCancelledError();
      }

      const outStat = await fs.stat(outputPath);
      if (controller.signal.aborted) throw new ConversionCancelledError();
      const durationMs = Math.max(1, Date.now() - started);
      const sizeDeltaPercent =
        sourceSize > 0
          ? Math.round(((outStat.size - sourceSize) / sourceSize) * 1000) / 10
          : 0;

      const outputCategory = getCategoryForFormat(res.outputFormat);
      const result: ConversionResult = {
        sensitive: sources.some((source) => source.sensitive) || undefined,
        jobId,
        outputName,
        outputFormat: res.outputFormat,
        outputCategory,
        outputSize: outStat.size,
        sourceSize,
        sizeDeltaPercent,
        durationMs,
        engineUsed: res.engineUsed,
        downloadUrl: `/api/download/${jobId}`,
        previewUrl: `/api/preview/output/${jobId}`,
        mimeType: res.mimeType,
        metadata: res.metadata,
        archiveEntries: res.archiveEntries,
        warnings: res.warnings,
        commandSummary: res.commandSummary,
      };

      this.outputs.set(jobId, {
        jobId,
        uploadId: sources[0].id,
        outputPath,
        outputName,
        outputFormat: res.outputFormat,
        mimeType: res.mimeType,
        result,
        createdAt: Date.now(),
      });

      this.events.emit(jobId, {
        jobId,
        progress: 100,
        stageMessage: `完成 (${durationMs} ms)`,
        status: 'done',
        result,
      } satisfies ProgressEvent);

      return result;
    } catch (err) {
      await this.removeTemporary(outputPath);
      const wrapped =
        err instanceof RangeValidationError
          ? new ConversionValidationError(err.message, 400)
          : err;
      const msg = wrapped instanceof Error ? wrapped.message : String(wrapped);
      this.events.emit(jobId, {
        jobId,
        progress: 0,
        stageMessage: wrapped instanceof ConversionCancelledError ? '已取消' : '处理失败',
        status: 'error',
        error: msg,
      } satisfies ProgressEvent);
      throw wrapped;
    } finally {
      this.activeJobs.delete(jobId);
    }
  }

  async runPdfMerge(
    uploadIds: string[],
    options: { outputName?: string } = {},
    providedJobId?: string
  ): Promise<ConversionResult> {
    if (!Array.isArray(uploadIds) || uploadIds.length < 2) {
      throw new ConversionValidationError('合并 PDF 至少需要选择 2 份 PDF 文件', 400);
    }

    const records: StoredUpload[] = [];
    for (const id of uploadIds) {
      const rec = this.uploads.get(id);
      if (!rec) throw new ConversionValidationError(`找不到待合并的文件 (${id})，请重新添加`, 404);
      if (rec.sourceFormat !== 'pdf') {
        throw new ConversionValidationError(`文件 ${rec.originalName} 不是 PDF 格式，无法参与 PDF 合并`, 400);
      }
      records.push(rec);
    }

    const totalSourceSize = records.reduce((sum, r) => sum + r.size, 0);
    const firstStem = records[0].originalName.replace(/\.pdf$/i, '') || 'document';
    const outputName = this.sanitizeToolboxFilename(
      options.outputName,
      `${firstStem}-merged-${records.length}files`,
      'pdf'
    );

    return this.runToolboxJob({
      sources: records,
      sourceSize: totalSourceSize,
      outputExt: 'pdf',
      outputName,
      providedJobId,
      executor: (outputPath, emitProgress, signal) =>
        mergePdfs(
          records.map((r) => ({ filePath: r.filePath, originalName: r.originalName })),
          outputPath,
          emitProgress,
          signal
        ),
    });
  }

  /** Puts videos or sound files one after another into one. */
  async runMediaMerge(
    uploadIds: string[],
    options: MediaMergeOptions & { outputName?: string },
    providedJobId?: string
  ): Promise<ConversionResult> {
    const kind = MERGE_TARGETS.video.includes(options.target) ? 'video' : 'audio';
    if (kind === 'audio' && !MERGE_TARGETS.audio.includes(options.target)) {
      throw new ConversionValidationError(`未知目标格式: ${options.target}`, 400);
    }
    const records = uploadIds.map((id) => {
      const rec = this.uploads.get(id);
      if (!rec) throw new ConversionValidationError(`找不到待合并的文件 (${id})，请重新添加`, 404);
      if (getCategoryForFormat(rec.sourceFormat) !== kind) {
        throw new ConversionValidationError(kind === 'video' ? `“${rec.originalName}”不是视频，不能和视频合并` : `“${rec.originalName}”不是音频，不能和音频合并`, 400);
      }
      return rec;
    });
    if (records.length < 2) throw new ConversionValidationError('至少要有 2 个文件才能合并', 400);

    const target = FORMAT_BY_ID[options.target];
    return this.runToolboxJob({
      sources: records,
      sourceSize: records.reduce((sum, r) => sum + r.size, 0),
      outputExt: target.ext,
      outputName: this.sanitizeToolboxFilename(options.outputName, `${records[0].originalName.replace(/\.[^.]+$/, '')}-merged-${records.length}files`, target.ext),
      providedJobId,
      executor: async (outputPath, emitProgress, signal) => ({
        ...(await mergeMedia(
          records.map((r) => ({ filePath: r.filePath, originalName: r.originalName })),
          options,
          outputPath,
          this.tempRoot,
          emitProgress,
          signal
        )),
        outputFormat: target.id,
        mimeType: target.mimeTypes[0],
      }),
    });
  }

  async runPdfImagesToPdf(
    uploadIds: string[],
    options: ImagesToPdfOptions & { outputName?: string } = {},
    providedJobId?: string
  ): Promise<ConversionResult> {
    if (!Array.isArray(uploadIds) || uploadIds.length < 1) {
      throw new ConversionValidationError('请至少选择 1 张图片以生成多页 PDF', 400);
    }

    const records: StoredUpload[] = [];
    for (const id of uploadIds) {
      const rec = this.uploads.get(id);
      if (!rec) throw new ConversionValidationError(`找不到待合成的图片 (${id})，请重新添加`, 404);
      if (getCategoryForFormat(rec.sourceFormat) !== 'image') {
        throw new ConversionValidationError(`文件 ${rec.originalName} 不是图像格式，无法合成 PDF`, 400);
      }
      records.push(rec);
    }

    const totalSourceSize = records.reduce((sum, r) => sum + r.size, 0);
    const firstStem = records[0].originalName.replace(/\.[^.]+$/, '') || 'images';
    const outputName = this.sanitizeToolboxFilename(
      options.outputName,
      `${firstStem}-${records.length}pages`,
      'pdf'
    );

    return this.runToolboxJob({
      sources: records,
      sourceSize: totalSourceSize,
      outputExt: 'pdf',
      outputName,
      providedJobId,
      executor: (outputPath, emitProgress, signal) =>
        imagesToPdf(
          records.map((r) => ({
            filePath: r.filePath,
            originalName: r.originalName,
            sourceFormat: r.sourceFormat,
          })),
          outputPath,
          options,
          this.tempRoot,
          emitProgress,
          signal
        ),
    });
  }

  async runPdfSplit(
    uploadId: string,
    options: SplitPdfOptions & { outputName?: string; namingTemplate?: string; batchSeq?: number } = {},
    providedJobId?: string
  ): Promise<ConversionResult> {
    const rec = this.uploads.get(uploadId);
    if (!rec) throw new ConversionValidationError('源 PDF 文件已失效，请重新添加', 404);
    if (rec.sourceFormat !== 'pdf') {
      throw new ConversionValidationError(`文件 ${rec.originalName} 不是 PDF 格式，无法执行拆分`, 400);
    }

    const splitMode = options.splitMode || 'extract';
    if (!['extract', 'burst', 'ranges'].includes(splitMode)) {
      throw new ConversionValidationError(`不支持的拆分模式: ${splitMode}`, 400);
    }

    const outputExt: 'pdf' | 'zip' = splitMode === 'extract' ? 'pdf' : 'zip';
    const baseStem = rec.originalName.replace(/\.pdf$/i, '') || 'document';
    const suffix = splitMode === 'extract' ? 'extracted' : 'split';
    const useTemplate = Boolean(options.namingTemplate && options.namingTemplate.trim() && options.namingTemplate.trim() !== '{name}');
    const outputName = options.outputName
      ? this.sanitizeToolboxFilename(options.outputName, `${baseStem}-${suffix}`, outputExt)
      : useTemplate
        ? formatOutputFilename(options.namingTemplate, {
            originalName: rec.originalName,
            targetExt: outputExt,
            targetFormat: outputExt,
            sourceFormat: 'pdf',
            seq: options.batchSeq,
          })
        : this.sanitizeToolboxFilename(undefined, `${baseStem}-${suffix}`, outputExt);

    return this.runToolboxJob({
      sources: [rec],
      sourceSize: rec.size,
      outputExt,
      outputName,
      providedJobId,
      executor: (outputPath, emitProgress, signal) =>
        splitPdf(rec.filePath, rec.originalName, outputPath, { ...options, splitMode }, emitProgress, signal),
    });
  }

  async runPdfCompress(
    uploadId: string,
    options: CompressPdfOptions & { outputName?: string; namingTemplate?: string; batchSeq?: number } = {},
    providedJobId?: string
  ): Promise<ConversionResult> {
    const rec = this.uploads.get(uploadId);
    if (!rec) throw new ConversionValidationError('源 PDF 文件已失效，请重新添加', 404);
    if (rec.sourceFormat !== 'pdf') {
      throw new ConversionValidationError(`文件 ${rec.originalName} 不是 PDF 格式，无法执行压缩`, 400);
    }

    const baseStem = rec.originalName.replace(/\.pdf$/i, '') || 'document';
    const useTemplate = Boolean(options.namingTemplate && options.namingTemplate.trim() && options.namingTemplate.trim() !== '{name}');
    const outputName = options.outputName
      ? this.sanitizeToolboxFilename(options.outputName, `${baseStem}-compressed`, 'pdf')
      : useTemplate
        ? formatOutputFilename(options.namingTemplate, {
            originalName: rec.originalName,
            targetExt: 'pdf',
            targetFormat: 'pdf',
            sourceFormat: 'pdf',
            seq: options.batchSeq,
          })
        : this.sanitizeToolboxFilename(undefined, `${baseStem}-compressed`, 'pdf');

    return this.runToolboxJob({
      sources: [rec],
      sourceSize: rec.size,
      outputExt: 'pdf',
      outputName,
      providedJobId,
      executor: (outputPath, emitProgress, signal) =>
        compressPdf(rec.filePath, outputPath, options, emitProgress, signal),
    });
  }
}

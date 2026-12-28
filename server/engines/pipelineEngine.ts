import { EventEmitter } from 'node:events';
import { constants as fsConstants, createWriteStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { nanoid } from 'nanoid';
import type {
  ConversionResult,
  FileMetadata,
  PipelineDefinition,
  PipelineRunResult,
  PipelineStep,
  PipelineStepEvent,
  PipelineStepType,
} from '../../shared/types.js';
import {
  BUILTIN_PIPELINE_TEMPLATES,
  MAX_PIPELINE_STEPS,
  PIPELINE_STEP_META_BY_TYPE,
} from '../../shared/pipeline.js';
import { formatOutputFilename } from '../../shared/namingTemplate.js';
import { REMUX_TARGETS, remuxOptions } from '../../shared/mediaLimits.js';
import { FORMAT_BY_ID, getCategoryForFormat } from '../registry/formats.js';
import { plainFailure, reasonOf } from './plainFailure.js';
import { mapAtOnce } from './mapAtOnce.js';
import { MissingToolError } from './missingTool.js';
import { checkSources, type ConversionManager, type StoredOutput, type StoredUpload } from './router.js';
import { runImageJob } from './imageJob.js';
import { compressPdf, imagesToPdf, mergePdfs, splitPdf } from './pdfToolboxEngine.js';
import { ocrImageToDocument } from './ocrEngine.js';
import { convertDocument } from './docEngine.js';
import { ConversionCancelledError, convertMedia } from './mediaEngine.js';
import { runDataJob } from './dataJob.js';
import { convertArchive, writeTar } from './archiveEngine.js';
import { batchZip } from './batchZip.js';
import { JsonListFile } from './safeFiles.js';

const VALID_STEP_TYPES = new Set<PipelineStepType>([
  'image-transform',
  'image-convert',
  'images-to-pdf',
  'pdf-merge',
  'pdf-split',
  'pdf-compress',
  'ocr-extract',
  'media-transcode',
  'data-convert',
  'archive-pack',
]);

const MAX_PIPELINES = 60;
/** As many as on the convert page. */
const FILES_AT_ONCE = 3;

export class PipelineValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PipelineValidationError';
    this.statusCode = statusCode;
  }
}

interface PipelineArtifact {
  sensitive?: boolean;
  filePath: string;
  originalName: string;
  format: string;
  size: number;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  engineUsed: string;
  /** Upload this came from (the first one for merged results); decides where the result is saved. */
  uploadId: string;
  sourceSize: number;
  /** Still exactly what the user put in: no step has applied to it so far. */
  untouched: boolean;
}

/** What the engines return, as far as a pipeline is concerned. */
interface StepOutput {
  outputPath: string;
  metadata?: FileMetadata;
  textPreview?: string;
  warnings?: string[];
  engineUsed: string;
  /** Set when the result is not in the format that was asked for. */
  outputFormat?: string;
}

type ProgressFn = (percent: number) => void;

const isImage = (a: PipelineArtifact): boolean => getCategoryForFormat(a.format) === 'image';
const isPdf = (a: PipelineArtifact): boolean => a.format === 'pdf';

function listNames(names: string[]): string {
  return names.slice(0, 5).join('、') + (names.length > 5 ? ` 等 ${names.length} 个` : '');
}

function sanitizeSteps(raw: unknown): PipelineStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new PipelineValidationError('流水线至少需要包含 1 个有效步骤', 400);
  }
  if (raw.length > MAX_PIPELINE_STEPS) {
    throw new PipelineValidationError(`流水线最多 ${MAX_PIPELINE_STEPS} 个步骤，现在有 ${raw.length} 个`, 400);
  }
  const steps: PipelineStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<PipelineStep>;
    if (!s.type || !VALID_STEP_TYPES.has(s.type)) {
      throw new PipelineValidationError(`不支持的流水线步骤类型: ${String(s.type)}`, 400);
    }
    const targetFormat = typeof s.targetFormat === 'string' ? s.targetFormat.trim().toLowerCase() : undefined;
    const options = s.options && typeof s.options === 'object' ? { ...s.options } : undefined;
    // Older pipelines kept the default 1080p even when the user chose stream copy.
    if (s.type === 'media-transcode' && options?.remuxCopy) Object.assign(options, remuxOptions(REMUX_TARGETS.has(targetFormat || 'mp4')));
    steps.push({
      id: typeof s.id === 'string' && /^[a-zA-Z0-9_-]{2,48}$/.test(s.id) ? s.id : `st-${nanoid(6)}`,
      type: s.type,
      label: typeof s.label === 'string' ? s.label.trim().slice(0, 60) || undefined : undefined,
      enabled: s.enabled !== false,
      targetFormat,
      options,
      pdfPageSize: s.pdfPageSize,
      pdfImageEncoding: s.pdfImageEncoding,
      pdfImageQuality: typeof s.pdfImageQuality === 'number' ? s.pdfImageQuality : undefined,
      archiveFormat: s.archiveFormat,
      archiveName: typeof s.archiveName === 'string' ? s.archiveName.trim().slice(0, 80) : undefined,
    });
  }
  if (steps.length === 0) {
    throw new PipelineValidationError('流水线未包含有效步骤', 400);
  }
  return steps;
}

export class PipelineEngine {
  readonly events = new EventEmitter();
  private readonly file: JsonListFile;
  private loading: Promise<PipelineDefinition[]> | null = null;

  constructor(
    userDataDir: string,
    private readonly conversionManager: ConversionManager
  ) {
    this.file = new JsonListFile(path.resolve(userDataDir, 'pipelines.json'), '流水线文件');
    this.events.setMaxListeners(100);
  }

  get filePath(): string {
    return this.file.filePath;
  }

  /** What happened to a damaged pipelines file, for the user to know. */
  get notice(): string | undefined {
    return this.file.notice;
  }

  private ensureLoaded(): Promise<PipelineDefinition[]> {
    this.loading ??= this.load();
    return this.loading;
  }

  private async load(): Promise<PipelineDefinition[]> {
    const stored = await this.file.load();
    const valid = stored.filter((p): p is PipelineDefinition => {
      const { id, name, steps } = (p ?? {}) as Partial<PipelineDefinition>;
      return typeof id === 'string' && typeof name === 'string' && Array.isArray(steps);
    });
    if (valid.length < stored.length) await this.file.setAside(`里有 ${stored.length - valid.length} 条无法识别`);
    return valid;
  }

  /** What cannot be saved is taken back, so that the list shows what is there after the next start. */
  private async persist(list: PipelineDefinition[], undo: () => void): Promise<void> {
    try {
      await this.file.save(list);
    } catch (err) {
      undo();
      throw err;
    }
  }

  async list(): Promise<{ pipelines: PipelineDefinition[]; templates: PipelineDefinition[] }> {
    const saved = await this.ensureLoaded();
    return {
      pipelines: saved.map((p) => ({ ...p, steps: p.steps.map((s) => ({ ...s })) })),
      templates: BUILTIN_PIPELINE_TEMPLATES.map((t) => ({ ...t, steps: t.steps.map((s) => ({ ...s })) })),
    };
  }

  async create(input: {
    name: string;
    description?: string;
    steps: PipelineStep[];
    namingTemplate?: string;
  }): Promise<PipelineDefinition> {
    const list = await this.ensureLoaded();
    if (list.length >= MAX_PIPELINES) {
      throw new PipelineValidationError(`自定义流水线数量已达上限 (${MAX_PIPELINES})`, 400);
    }
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 64) : '';
    if (!name) throw new PipelineValidationError('请填写流水线名称', 400);
    const steps = sanitizeSteps(input.steps);
    const now = Date.now();
    const def: PipelineDefinition = {
      id: `pipe-${nanoid(8)}`,
      name,
      description: input.description?.trim().slice(0, 200) || undefined,
      steps,
      namingTemplate: input.namingTemplate?.trim().slice(0, 120) || undefined,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(def);
    await this.persist(list, () => list.splice(list.indexOf(def), 1));
    return def;
  }

  async update(
    id: string,
    patch: Partial<{ name: string; description?: string; steps: PipelineStep[]; namingTemplate?: string }>
  ): Promise<PipelineDefinition> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new PipelineValidationError('非法流水线 ID', 400);
    }
    const list = await this.ensureLoaded();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) throw new PipelineValidationError('找不到指定的流水线', 404);
    const cur = list[idx];
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 64) : cur.name;
    if (!nextName) throw new PipelineValidationError('流水线名称不能为空', 400);
    const updated: PipelineDefinition = {
      ...cur,
      name: nextName,
      description:
        patch.description !== undefined ? patch.description.trim().slice(0, 200) || undefined : cur.description,
      steps: patch.steps !== undefined ? sanitizeSteps(patch.steps) : cur.steps,
      namingTemplate:
        patch.namingTemplate !== undefined
          ? patch.namingTemplate.trim().slice(0, 120) || undefined
          : cur.namingTemplate,
      updatedAt: Date.now(),
    };
    list[idx] = updated;
    await this.persist(list, () => (list[list.indexOf(updated)] = cur));
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new PipelineValidationError('非法流水线 ID', 400);
    }
    const list = await this.ensureLoaded();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    const [deleted] = list.splice(idx, 1);
    await this.persist(list, () => list.splice(idx, 0, deleted));
    return true;
  }

  async runPipeline(params: {
    uploadIds: string[];
    steps: PipelineStep[];
    pipelineName?: string;
    namingTemplate?: string;
    runId?: string;
  }): Promise<PipelineRunResult> {
    if (!Array.isArray(params.uploadIds) || params.uploadIds.length === 0) {
      throw new PipelineValidationError('请先添加至少 1 个输入文件再运行流水线', 400);
    }
    const runId =
      params.runId && /^[a-zA-Z0-9_-]{4,64}$/.test(params.runId) ? params.runId : `prun-${nanoid(10)}`;
    const steps = sanitizeSteps(params.steps).filter((s) => s.enabled !== false);
    if (steps.length === 0) {
      throw new PipelineValidationError('流水线没有启用任何步骤', 400);
    }

    const { activeJobs } = this.conversionManager;
    if (activeJobs.has(runId)) throw new PipelineValidationError('这次运行已经在进行中', 409);
    const runStart = Date.now();
    const workDir = path.join(this.conversionManager.tempRoot, `pipe-${Date.now()}-${nanoid(6)}`);
    let artifacts: PipelineArtifact[] = [];

    const sources: StoredUpload[] = [];
    for (const id of params.uploadIds) {
      const rec = this.conversionManager.uploads.get(id);
      if (!rec) throw new PipelineValidationError(`找不到上传文件 (${id})`, 404);
      sources.push(rec);
      artifacts.push({
        filePath: rec.filePath,
        originalName: rec.originalName,
        format: rec.sourceFormat,
        size: rec.size,
        metadata: rec.metadata,
        engineUsed: 'Source',
        uploadId: rec.id,
        sensitive: rec.sensitive,
        sourceSize: rec.size,
        untouched: true,
      });
    }

    const stepSummaries: PipelineRunResult['stepSummaries'] = [];
    // Listed among the conversions, so a run is cancelled with /api/cancel like any other job
    const controller = new AbortController();
    const { signal } = controller;
    activeJobs.set(runId, controller);
    const stopIfCancelled = () => {
      if (signal.aborted) throw new ConversionCancelledError();
    };
    const pending: StoredOutput[] = [];
    const clean = () => fs.rm(workDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    let cleaned = false;
    const failedFiles: PipelineRunResult['failedFiles'] = [];

    try {
      await checkSources(sources);
      for (let stepIdx = 0; stepIdx < steps.length; stepIdx++) {
        const step = steps[stepIdx];
        const meta = PIPELINE_STEP_META_BY_TYPE[step.type];
        const stepLabel = step.label || meta.titleZh;
        const stepStarted = Date.now();
        const inputCount = artifacts.length;

        const emit = (ev: Omit<PipelineStepEvent, 'runId' | 'stepIndex' | 'totalSteps' | 'stepId' | 'stepType' | 'stepLabel' | 'inputCount'>) => {
          this.events.emit(runId, {
            runId,
            stepIndex: stepIdx,
            totalSteps: steps.length,
            stepId: step.id,
            stepType: step.type,
            stepLabel,
            inputCount,
            ...ev,
          } satisfies PipelineStepEvent);
        };

        const runningMessage = `正在执行第 ${stepIdx + 1}/${steps.length} 步：${stepLabel}`;
        emit({ status: 'running', message: runningMessage });
        const reportPercent: ProgressFn = (percent) =>
          emit({ status: 'running', percent: Math.min(99, Math.round(percent)), message: runningMessage });

        stopIfCancelled();
        const stepDir = path.join(workDir, `step-${stepIdx}-${nanoid(5)}`);
        await fs.mkdir(stepDir, { recursive: true });

        try {
          let nextArtifacts: PipelineArtifact[] = [];
          const skippedFiles: string[] = [];

          /** Converts every matching file; the others move on unchanged and are reported as skipped. */
          const convertEach = async (
            accepts: (art: PipelineArtifact) => boolean,
            formatFor: (art: PipelineArtifact) => string,
            run: (art: PipelineArtifact, targetFormat: string, outPath: string, onProgress: ProgressFn) => Promise<StepOutput>,
            atOnce = FILES_AT_ONCE
          ): Promise<void> => {
            const matching = artifacts.filter(accepts);
            skippedFiles.push(...artifacts.filter((art) => !matching.includes(art)).map((art) => art.originalName));
            const percents = new Map<PipelineArtifact, number>();
            const report = (art: PipelineArtifact, percent: number): void => {
              percents.set(art, percent);
              reportPercent([...percents.values()].reduce((sum, p) => sum + p, 0) / matching.length);
            };
            const converted = new Map<PipelineArtifact, PipelineArtifact>();
            let firstFailure: unknown;
            let blocked = false;
            await mapAtOnce(matching, atOnce, async (art) => {
              stopIfCancelled();
              if (blocked) return;
              const format = formatFor(art);
              const outPath = path.join(stepDir, `${nanoid(10)}.${FORMAT_BY_ID[format]?.ext || format}`);
              try {
                const res = await run(art, format, outPath, (percent) => report(art, percent));
                converted.set(art, {
                  filePath: res.outputPath,
                  originalName: art.originalName,
                  format: res.outputFormat ?? format,
                  size: (await fs.stat(res.outputPath)).size,
                  metadata: res.metadata,
                  textPreview: res.textPreview,
                  warnings: [...(art.warnings ?? []), ...(res.warnings ?? [])],
                  engineUsed: res.engineUsed,
                  uploadId: art.uploadId,
                  sensitive: art.sensitive,
                  sourceSize: art.sourceSize,
                  untouched: false,
                });
              } catch (thrown) {
                stopIfCancelled();
                const err = plainFailure(thrown, art.format);
                // Without the program, or without room on the disk, none of the others would get anywhere either
                blocked = err instanceof MissingToolError || (err as NodeJS.ErrnoException).code === 'ENOSPC';
                if (blocked) throw err;
                firstFailure ??= err;
                failedFiles.push({ name: art.originalName, error: reasonOf(err, '转换失败') });
              }
              report(art, 100);
            });
            // One broken file must not cost the results of all the others
            if (converted.size === 0 && matching.length > 0) {
              if (matching.length === 1) throw firstFailure;
              throw new Error(listNames(failedFiles.map(({ name, error }) => `${name}：${error}`)));
            }
            nextArtifacts = artifacts.flatMap((art) => (matching.includes(art) ? (converted.get(art) ?? []) : art));
          };

          /** Combines all matching files into one that takes the place of the first; the others are skipped. */
          const combine = async (
            accepts: (art: PipelineArtifact) => boolean,
            nameFor: (stem: string, count: number) => string,
            run: (inputs: PipelineArtifact[], outPath: string) => Promise<StepOutput>
          ): Promise<void> => {
            const inputs = artifacts.filter(accepts);
            const [first] = inputs;
            const outPath = path.join(stepDir, `combined-${nanoid(6)}.pdf`);
            const res = await run(inputs, outPath);
            const combined: PipelineArtifact = {
              filePath: res.outputPath,
              originalName: nameFor(first.originalName.replace(/\.[^.]+$/, ''), inputs.length),
              format: 'pdf',
              size: (await fs.stat(res.outputPath)).size,
              metadata: res.metadata,
              warnings: [...inputs.flatMap((a) => a.warnings ?? []), ...(res.warnings ?? [])],
              engineUsed: res.engineUsed,
              uploadId: first.uploadId,
              sensitive: inputs.some((a) => a.sensitive) || undefined,
              sourceSize: inputs.reduce((sum, a) => sum + a.sourceSize, 0),
              untouched: false,
            };
            nextArtifacts = artifacts.filter((a) => a === first || !accepts(a)).map((a) => (a === first ? combined : a));
            skippedFiles.push(...artifacts.filter((a) => !accepts(a)).map((a) => a.originalName));
          };

          if (step.type === 'image-transform') {
            await convertEach(
              isImage,
              (art) => (['png', 'jpg', 'webp', 'avif', 'tiff'].includes(art.format) ? art.format : 'png'),
              (art, format, outPath, onProgress) =>
                runImageJob(art.filePath, art.format, format, outPath, { quality: 92, ...step.options }, stepDir, onProgress, signal)
            );
          } else if (step.type === 'image-convert') {
            await convertEach(
              isImage,
              () => step.targetFormat || 'webp',
              (art, format, outPath, onProgress) =>
                runImageJob(art.filePath, art.format, format, outPath, { quality: 84, ...step.options }, stepDir, onProgress, signal)
            );
          } else if (step.type === 'images-to-pdf') {
            if (!artifacts.some(isImage)) {
              throw new PipelineValidationError('「多图合 PDF」步骤未接收到任何图像输入', 400);
            }
            await combine(
              isImage,
              (stem, count) => `${stem || 'images'}-${count}pages.pdf`,
              (inputs, outPath) =>
                imagesToPdf(
                  inputs.map((a) => ({ filePath: a.filePath, originalName: a.originalName, sourceFormat: a.format })),
                  outPath,
                  {
                    pageSize: step.pdfPageSize || 'A4',
                    imageEncoding: step.pdfImageEncoding || 'jpeg',
                    quality: step.pdfImageQuality ?? 85,
                  },
                  stepDir,
                  reportPercent,
                  signal
                )
            );
          } else if (step.type === 'pdf-merge') {
            const pdfCount = artifacts.filter(isPdf).length;
            if (pdfCount === 0) {
              throw new PipelineValidationError('「合并 PDF」步骤未接收到任何 PDF 输入', 400);
            }
            if (pdfCount === 1) {
              nextArtifacts = [...artifacts]; // nothing to merge with
              skippedFiles.push(...artifacts.map((a) => a.originalName));
            } else {
              await combine(
                isPdf,
                (stem) => `${stem || 'document'}-merged.pdf`,
                (inputs, outPath) =>
                  mergePdfs(
                    inputs.map((a) => ({ filePath: a.filePath, originalName: a.originalName })),
                    outPath,
                    reportPercent,
                    signal
                  )
              );
            }
          } else if (step.type === 'pdf-split') {
            const splitMode = step.options?.pdfSplitMode || 'extract';
            await convertEach(
              isPdf,
              () => (splitMode === 'extract' ? 'pdf' : 'zip'),
              (art, _format, outPath, onProgress) =>
                splitPdf(
                  art.filePath,
                  art.originalName,
                  outPath,
                  { pageRange: step.options?.pdfPageRange, splitMode },
                  onProgress,
                  signal
                )
            );
          } else if (step.type === 'pdf-compress') {
            await convertEach(
              isPdf,
              () => 'pdf',
              (art, _format, outPath, onProgress) =>
                compressPdf(
                  art.filePath,
                  outPath,
                  {
                    preset: step.options?.pdfCompressPreset || 'balanced',
                    dpi: step.options?.pdfCompressDpi,
                    quality: step.options?.pdfCompressQuality,
                    grayscale: step.options?.pdfCompressGrayscale,
                    rasterize: step.options?.pdfCompressRasterize,
                  },
                  onProgress,
                  signal
                )
            );
          } else if (step.type === 'ocr-extract') {
            await convertEach(
              (art) => isImage(art) || isPdf(art),
              () => (['txt', 'md', 'docx'].includes(step.targetFormat || '') ? step.targetFormat! : 'md'),
              (art, format, outPath, onProgress) =>
                isPdf(art)
                  ? convertDocument(
                      art.filePath,
                      'pdf',
                      format,
                      outPath,
                      { ocrMode: 'auto', ...step.options },
                      stepDir,
                      onProgress,
                      signal,
                      art.originalName
                    )
                  : ocrImageToDocument(art.filePath, art.format, format, outPath, step.options || {}, stepDir, onProgress, signal)
            );
          } else if (step.type === 'media-transcode') {
            await convertEach(
              (art) => ['video', 'audio'].includes(getCategoryForFormat(art.format)),
              () => step.targetFormat || 'mp4',
              (art, format, outPath, onProgress) =>
                convertMedia(art.filePath, art.format, format, outPath, step.options || {}, stepDir, onProgress, signal),
              1 // FFmpeg keeps the whole processor busy with one
            );
          } else if (step.type === 'data-convert') {
            await convertEach(
              (art) => getCategoryForFormat(art.format) === 'data',
              () => step.targetFormat || 'json',
              (art, format, outPath, onProgress) =>
                runDataJob(art.filePath, art.format, format, outPath, step.options || {}, stepDir, onProgress, signal, art.originalName)
            );
          } else if (step.type === 'archive-pack') {
            const archFmt = step.archiveFormat || 'zip';
            const archBase = (step.archiveName || 'mutabo-results').replace(/[<>:"/\\|?*]/g, '_');
            const archExt = archFmt === 'targz' ? 'tar.gz' : archFmt;

            // Prepare uniquely named files for archive entries
            const namedEntries: Array<{ filePath: string; name: string }> = [];
            const usedNames = new Set<string>();
            const packed = {
              uploadId: artifacts[0].uploadId,
              sensitive: artifacts.some((a) => a.sensitive) || undefined,
              warnings: artifacts.flatMap((a) => a.warnings ?? []),
              sourceSize: artifacts.reduce((sum, a) => sum + a.sourceSize, 0),
              untouched: false,
            };
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              const targetExt = FORMAT_BY_ID[art.format]?.ext || art.format;
              let entryName = formatOutputFilename(params.namingTemplate, {
                originalName: art.originalName,
                targetExt,
                targetFormat: art.format,
                width: art.metadata?.width,
                height: art.metadata?.height,
                seq: i + 1,
              });
              let c = 1;
              while (usedNames.has(entryName.toLowerCase())) {
                const dot = entryName.lastIndexOf('.');
                entryName =
                  dot > 0
                    ? `${entryName.slice(0, dot)}_${c++}${entryName.slice(dot)}`
                    : `${entryName}_${c++}`;
              }
              usedNames.add(entryName.toLowerCase());
              namedEntries.push({ filePath: art.filePath, name: entryName });
            }

            if (archFmt === 'zip') {
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.zip`);
              await pipeline(batchZip(namedEntries, signal, step.options?.compressionLevel), createWriteStream(outPath));
              nextArtifacts.push({
                filePath: outPath,
                originalName: `${archBase}.zip`,
                format: 'zip',
                size: (await fs.stat(outPath)).size,
                metadata: { entries: namedEntries.length, format: 'ZIP' },
                engineUsed: 'Node zlib (ZIP)',
                ...packed,
              });
            } else if (archFmt === 'targz') {
              const stageDir = path.join(stepDir, `tgz-stage-${nanoid(5)}`);
              await fs.mkdir(stageDir, { recursive: true });
              for (const ent of namedEntries) {
                await fs.copyFile(ent.filePath, path.join(stageDir, path.basename(ent.name)));
              }
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.tar.gz`);
              await writeTar(
                stageDir,
                namedEntries.map((e) => path.basename(e.name)),
                outPath,
                step.options?.compressionLevel ?? 6,
                signal
              );
              const st = await fs.stat(outPath);
              nextArtifacts.push({
                filePath: outPath,
                originalName: `${archBase}.tar.gz`,
                format: 'targz',
                size: st.size,
                metadata: { entries: namedEntries.length, format: 'TARGZ' },
                engineUsed: 'node-tar + gzip',
                ...packed,
              });
            } else {
              // 7z archive via batchZip -> convertArchive('zip', '7z')
              const tmpZipPath = path.join(stepDir, `tmp-pack-${nanoid(6)}.zip`);
              await pipeline(batchZip(namedEntries, signal), createWriteStream(tmpZipPath));
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.7z`);
              const res = await convertArchive(
                tmpZipPath,
                'zip',
                '7z',
                outPath,
                { compressionLevel: step.options?.compressionLevel ?? 6 },
                stepDir,
                reportPercent,
                signal
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: `${archBase}.${archExt}`,
                format: '7z',
                size: st.size,
                metadata: { entries: namedEntries.length, format: '7Z' },
                engineUsed: res.engineUsed,
                ...packed,
              });
            }
          }

          stopIfCancelled();
          const stepDuration = Math.max(1, Date.now() - stepStarted);
          const allSkipped = skippedFiles.length > 0 && skippedFiles.length === inputCount;
          artifacts = nextArtifacts;
          stepSummaries.push({
            stepId: step.id,
            stepType: step.type,
            stepLabel,
            inputCount,
            outputCount: artifacts.length,
            durationMs: stepDuration,
            skippedFiles,
          });
          emit({
            status: allSkipped ? 'skipped' : 'done',
            outputCount: artifacts.length,
            durationMs: stepDuration,
            skippedFiles,
            message: allSkipped
              ? `${stepLabel} 已跳过：没有适用的文件`
              : `${stepLabel} 完成 (${artifacts.length} 个产物 · ${stepDuration} ms)` +
                (skippedFiles.length > 0 ? `，跳过不适用的 ${listNames(skippedFiles)}` : ''),
          });
        } catch (err) {
          if (signal.aborted) throw new ConversionCancelledError();
          const msg = reasonOf(err, '流水线步骤失败');
          emit({ status: 'error', error: msg, message: `${stepLabel} 失败：${msg}` });
          throw err;
        }
      }

      // Register final pipeline outputs into ConversionManager so download/preview/inspect/disk-save work seamlessly
      // Files no step applied to are not results: handing back copies of them would look like a successful conversion
      const skippedFiles = artifacts.filter((a) => a.untouched).map((a) => a.originalName);
      artifacts = artifacts.filter((a) => !a.untouched);
      if (artifacts.length === 0) {
        throw new PipelineValidationError(`流水线的步骤都不适用于这些文件：${listNames(skippedFiles)}`, 400);
      }

      const totalDurationMs = Math.max(1, Date.now() - runStart);
      const resolvedOutputsRoot = path.resolve(this.conversionManager.outputsDir);

      for (let i = 0; i < artifacts.length; i++) {
        stopIfCancelled();
        const art = artifacts[i];
        const fmtDef = FORMAT_BY_ID[art.format];
        const ext = fmtDef?.ext || art.format;
        const jobId = `pipe-${nanoid(10)}`;
        const diskDest = path.resolve(resolvedOutputsRoot, `${jobId}.${ext}`);
        if (!diskDest.startsWith(resolvedOutputsRoot + path.sep)) {
          throw new PipelineValidationError('非法流水线输出路径', 400);
        }
        const outputName = formatOutputFilename(params.namingTemplate, {
          originalName: art.originalName,
          targetExt: ext,
          targetFormat: art.format,
          width: art.metadata?.width,
          height: art.metadata?.height,
          seq: i + 1,
        });

        const refSourceSize = art.sourceSize;
        const sizeDeltaPercent =
          refSourceSize > 0
            ? Math.round(((art.size - refSourceSize) / refSourceSize) * 1000) / 10
            : 0;
        const mimeType = fmtDef?.mimeTypes[0] || 'application/octet-stream';

        const result: ConversionResult = {
          jobId,
          outputName,
          outputFormat: art.format,
          outputCategory: getCategoryForFormat(art.format),
          outputSize: art.size,
          sourceSize: refSourceSize,
          sizeDeltaPercent,
          durationMs: totalDurationMs,
          engineUsed: `Mutabo Pipeline (${steps.length} steps · ${art.engineUsed})`,
          downloadUrl: `/api/download/${jobId}`,
          previewUrl: `/api/preview/output/${jobId}`,
          mimeType,
          metadata: art.metadata,
          textPreview: art.textPreview,
          sensitive: art.sensitive,
          warnings: art.warnings?.length ? [...new Set(art.warnings)] : undefined,
          commandSummary: `pipeline [${steps.map((s) => s.type).join(' -> ')}]`,
        };

        await fs.copyFile(art.filePath, diskDest, fsConstants.COPYFILE_EXCL);
        pending.push({
          jobId,
          uploadId: art.uploadId,
          outputPath: diskDest,
          outputName,
          outputFormat: art.format,
          mimeType,
          result,
          createdAt: Date.now(),
        });

        stopIfCancelled();
      }

      await clean();
      cleaned = true;
      await checkSources(sources);
      stopIfCancelled();
      // Make the entire run available at once, only after its last copy has succeeded.
      for (const output of pending) this.conversionManager.outputs.set(output.jobId, output);
      return {
        runId,
        pipelineName: params.pipelineName || '自定义流水线',
        totalDurationMs,
        stepSummaries,
        outputs: pending.map((output) => output.result),
        skippedFiles,
        failedFiles,
      };
    } catch (err) {
      const rollback = pending.map(output => fs.rm(output.outputPath, { force: true }));
      if (!cleaned) rollback.push(clean());
      const failures = (await Promise.allSettled(rollback)).flatMap(r => r.status === 'rejected' ? [r.reason] : []);
      if (failures.length) throw new AggregateError([err, ...failures], reasonOf(failures[0], '流水线步骤失败'));
      stopIfCancelled();
      throw err;
    } finally {
      if (activeJobs.get(runId) === controller) activeJobs.delete(runId);
    }
  }
}

import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { nanoid } from 'nanoid';
import * as tar from 'tar';
import type {
  ConversionOptions,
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
  PIPELINE_STEP_META_BY_TYPE,
} from '../../shared/pipeline.js';
import { formatOutputFilename } from '../../shared/namingTemplate.js';
import { FORMAT_BY_ID, getCategoryForFormat } from '../registry/formats.js';
import type { ConversionManager } from './router.js';
import { convertImage } from './imageEngine.js';
import { compressPdf, imagesToPdf, mergePdfs, splitPdf } from './pdfToolboxEngine.js';
import { ocrImageToDocument } from './ocrEngine.js';
import { convertDocument } from './docEngine.js';
import { convertMedia } from './mediaEngine.js';
import { convertData } from './dataEngine.js';
import { buildBatchZip, convertArchive } from './archiveEngine.js';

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

export class PipelineValidationError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PipelineValidationError';
    this.statusCode = statusCode;
  }
}

interface PipelineArtifact {
  filePath: string;
  originalName: string;
  format: string;
  size: number;
  metadata?: FileMetadata;
  textPreview?: string;
  engineUsed: string;
}

function sanitizeSteps(raw: unknown): PipelineStep[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new PipelineValidationError('流水线至少需要包含 1 个有效步骤', 400);
  }
  const steps: PipelineStep[] = [];
  for (const item of raw.slice(0, 12)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<PipelineStep>;
    if (!s.type || !VALID_STEP_TYPES.has(s.type)) {
      throw new PipelineValidationError(`不支持的流水线步骤类型: ${String(s.type)}`, 400);
    }
    steps.push({
      id: typeof s.id === 'string' && /^[a-zA-Z0-9_-]{2,48}$/.test(s.id) ? s.id : `st-${nanoid(6)}`,
      type: s.type,
      label: typeof s.label === 'string' ? s.label.trim().slice(0, 60) || undefined : undefined,
      enabled: s.enabled !== false,
      targetFormat: typeof s.targetFormat === 'string' ? s.targetFormat.trim().toLowerCase() : undefined,
      options: s.options && typeof s.options === 'object' ? { ...s.options } : undefined,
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
  readonly filePath: string;
  readonly events = new EventEmitter();
  private userPipelines: PipelineDefinition[] | null = null;
  private writeQueue: Promise<void> = Promise.resolve();

  constructor(
    userDataDir: string,
    private readonly conversionManager: ConversionManager
  ) {
    this.filePath = path.resolve(userDataDir, 'pipelines.json');
    this.events.setMaxListeners(100);
  }

  private async ensureLoaded(): Promise<PipelineDefinition[]> {
    if (this.userPipelines !== null) return this.userPipelines;
    try {
      if (!existsSync(this.filePath)) {
        this.userPipelines = [];
        return this.userPipelines;
      }
      const raw = JSON.parse(await fs.readFile(this.filePath, 'utf-8'));
      this.userPipelines = Array.isArray(raw) ? (raw as PipelineDefinition[]).slice(0, MAX_PIPELINES) : [];
      return this.userPipelines;
    } catch {
      this.userPipelines = [];
      return this.userPipelines;
    }
  }

  private async persist(list: PipelineDefinition[]): Promise<void> {
    const dir = path.dirname(this.filePath);
    const snapshot = JSON.stringify(list, null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      await fs.mkdir(dir, { recursive: true });
      const tmp = path.join(dir, `.pipelines-${Date.now()}-${nanoid(6)}.tmp`);
      await fs.writeFile(tmp, snapshot, 'utf-8');
      await fs.rename(tmp, this.filePath);
    });
    await this.writeQueue;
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
    await this.persist(list);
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
    await this.persist(list);
    return updated;
  }

  async delete(id: string): Promise<boolean> {
    if (!/^[a-zA-Z0-9_-]{3,64}$/.test(id)) {
      throw new PipelineValidationError('非法流水线 ID', 400);
    }
    const list = await this.ensureLoaded();
    const idx = list.findIndex((p) => p.id === id);
    if (idx < 0) return false;
    list.splice(idx, 1);
    await this.persist(list);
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

    const runStart = Date.now();
    const workDir = path.join(this.conversionManager.tempRoot, `pipe-${Date.now()}-${nanoid(6)}`);
    await fs.mkdir(workDir, { recursive: true });

    let artifacts: PipelineArtifact[] = [];
    let primaryUploadId = '';
    let totalSourceSize = 0;

    for (const id of params.uploadIds) {
      const rec = this.conversionManager.uploads.get(id);
      if (!rec) throw new PipelineValidationError(`找不到上传文件 (${id})`, 404);
      if (!primaryUploadId) primaryUploadId = rec.id;
      totalSourceSize += rec.size;
      artifacts.push({
        filePath: rec.filePath,
        originalName: rec.originalName,
        format: rec.sourceFormat,
        size: rec.size,
        metadata: rec.metadata,
        engineUsed: 'Source',
      });
    }

    const stepSummaries: PipelineRunResult['stepSummaries'] = [];

    try {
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

        emit({ status: 'running', message: `正在执行第 ${stepIdx + 1}/${steps.length} 步：${stepLabel}` });

        const stepDir = path.join(workDir, `step-${stepIdx}-${nanoid(5)}`);
        await fs.mkdir(stepDir, { recursive: true });

        try {
          const nextArtifacts: PipelineArtifact[] = [];

          if (step.type === 'image-transform') {
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              if (getCategoryForFormat(art.format) !== 'image') {
                nextArtifacts.push(art);
                continue;
              }
              const outFmt = ['png', 'jpg', 'webp', 'avif', 'tiff'].includes(art.format) ? art.format : 'png';
              const outPath = path.join(stepDir, `t-${i}-${nanoid(6)}.${outFmt}`);
              const res = await convertImage(
                art.filePath,
                art.format,
                outFmt,
                outPath,
                { quality: 92, ...(step.options || {}) },
                stepDir
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: outFmt,
                size: st.size,
                metadata: res.metadata,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'image-convert') {
            const targetFmt = step.targetFormat || 'webp';
            const ext = FORMAT_BY_ID[targetFmt]?.ext || targetFmt;
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              if (getCategoryForFormat(art.format) !== 'image') {
                nextArtifacts.push(art);
                continue;
              }
              const outPath = path.join(stepDir, `c-${i}-${nanoid(6)}.${ext}`);
              const res = await convertImage(
                art.filePath,
                art.format,
                targetFmt,
                outPath,
                { quality: 84, ...(step.options || {}) },
                stepDir
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: targetFmt,
                size: st.size,
                metadata: res.metadata,
                textPreview: res.textPreview,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'images-to-pdf') {
            const imgArts = artifacts.filter((a) => getCategoryForFormat(a.format) === 'image');
            if (imgArts.length === 0) {
              throw new PipelineValidationError('「多图合 PDF」步骤未接收到任何图像输入', 400);
            }
            const outPath = path.join(stepDir, `combined-${nanoid(6)}.pdf`);
            const res = await imagesToPdf(
              imgArts.map((a) => ({
                filePath: a.filePath,
                originalName: a.originalName,
                sourceFormat: a.format,
              })),
              outPath,
              {
                pageSize: step.pdfPageSize || 'A4',
                imageEncoding: step.pdfImageEncoding || 'jpeg',
                quality: step.pdfImageQuality ?? 85,
              },
              stepDir
            );
            const st = await fs.stat(res.outputPath);
            const stem = imgArts[0].originalName.replace(/\.[^.]+$/, '') || 'images';
            nextArtifacts.push({
              filePath: res.outputPath,
              originalName: `${stem}-${imgArts.length}pages.pdf`,
              format: 'pdf',
              size: st.size,
              metadata: res.metadata,
              engineUsed: res.engineUsed,
            });
          } else if (step.type === 'pdf-merge') {
            const pdfArts = artifacts.filter((a) => a.format === 'pdf');
            if (pdfArts.length < 2) {
              if (pdfArts.length === 1) {
                nextArtifacts.push(pdfArts[0]);
              } else {
                throw new PipelineValidationError('「合并 PDF」步骤至少需要 1 个以上 PDF 输入', 400);
              }
            } else {
              const outPath = path.join(stepDir, `merged-${nanoid(6)}.pdf`);
              const res = await mergePdfs(
                pdfArts.map((a) => ({ filePath: a.filePath, originalName: a.originalName })),
                outPath
              );
              const st = await fs.stat(res.outputPath);
              const stem = pdfArts[0].originalName.replace(/\.pdf$/i, '') || 'merged';
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: `${stem}-merged.pdf`,
                format: 'pdf',
                size: st.size,
                metadata: res.metadata,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'pdf-split') {
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              if (art.format !== 'pdf') {
                nextArtifacts.push(art);
                continue;
              }
              const splitMode = step.options?.pdfSplitMode || 'extract';
              const outExt = splitMode === 'extract' ? 'pdf' : 'zip';
              const outPath = path.join(stepDir, `split-${i}-${nanoid(6)}.${outExt}`);
              const res = await splitPdf(art.filePath, art.originalName, outPath, {
                pageRange: step.options?.pdfPageRange,
                splitMode,
              });
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: outExt,
                size: st.size,
                metadata: res.metadata,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'pdf-compress') {
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              if (art.format !== 'pdf') {
                nextArtifacts.push(art);
                continue;
              }
              const outPath = path.join(stepDir, `slim-${i}-${nanoid(6)}.pdf`);
              const res = await compressPdf(art.filePath, outPath, {
                preset: step.options?.pdfCompressPreset || 'balanced',
                dpi: step.options?.pdfCompressDpi,
                quality: step.options?.pdfCompressQuality,
                grayscale: step.options?.pdfCompressGrayscale,
              });
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: 'pdf',
                size: st.size,
                metadata: res.metadata,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'ocr-extract') {
            const targetFmt = ['txt', 'md', 'docx'].includes(step.targetFormat || '')
              ? step.targetFormat!
              : 'md';
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              const outPath = path.join(stepDir, `ocr-${i}-${nanoid(6)}.${targetFmt}`);
              if (getCategoryForFormat(art.format) === 'image') {
                const res = await ocrImageToDocument(
                  art.filePath,
                  art.format,
                  targetFmt,
                  outPath,
                  step.options || {},
                  stepDir
                );
                const st = await fs.stat(res.outputPath);
                nextArtifacts.push({
                  filePath: res.outputPath,
                  originalName: art.originalName,
                  format: targetFmt,
                  size: st.size,
                  metadata: res.metadata,
                  textPreview: res.textPreview,
                  engineUsed: res.engineUsed,
                });
              } else if (art.format === 'pdf') {
                const res = await convertDocument(
                  art.filePath,
                  'pdf',
                  targetFmt,
                  outPath,
                  { ocrMode: 'auto', ...(step.options || {}) },
                  stepDir
                );
                const st = await fs.stat(res.outputPath);
                nextArtifacts.push({
                  filePath: res.outputPath,
                  originalName: art.originalName,
                  format: targetFmt,
                  size: st.size,
                  metadata: res.metadata,
                  textPreview: res.textPreview,
                  engineUsed: res.engineUsed,
                });
              } else {
                nextArtifacts.push(art);
              }
            }
          } else if (step.type === 'media-transcode') {
            const targetFmt = step.targetFormat || 'mp4';
            const ext = FORMAT_BY_ID[targetFmt]?.ext || targetFmt;
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              const cat = getCategoryForFormat(art.format);
              if (cat !== 'video' && cat !== 'audio') {
                nextArtifacts.push(art);
                continue;
              }
              const outPath = path.join(stepDir, `av-${i}-${nanoid(6)}.${ext}`);
              const res = await convertMedia(
                art.filePath,
                art.format,
                targetFmt,
                outPath,
                step.options || {},
                stepDir
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: targetFmt,
                size: st.size,
                metadata: res.metadata,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'data-convert') {
            const targetFmt = step.targetFormat || 'json';
            const ext = FORMAT_BY_ID[targetFmt]?.ext || targetFmt;
            for (let i = 0; i < artifacts.length; i++) {
              const art = artifacts[i];
              if (getCategoryForFormat(art.format) !== 'data') {
                nextArtifacts.push(art);
                continue;
              }
              const outPath = path.join(stepDir, `data-${i}-${nanoid(6)}.${ext}`);
              const res = await convertData(
                art.filePath,
                art.format,
                targetFmt,
                outPath,
                step.options || {},
                stepDir
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: art.originalName,
                format: targetFmt,
                size: st.size,
                metadata: res.metadata,
                textPreview: res.textPreview,
                engineUsed: res.engineUsed,
              });
            }
          } else if (step.type === 'archive-pack') {
            const archFmt = step.archiveFormat || 'zip';
            const archBase = (step.archiveName || 'morpho-pipeline-bundle').replace(/[<>:"/\\|?*]/g, '_');
            const archExt = archFmt === 'targz' ? 'tar.gz' : archFmt;

            // Prepare uniquely named files for archive entries
            const namedEntries: Array<{ filePath: string; name: string }> = [];
            const usedNames = new Set<string>();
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
              const zipBuf = await buildBatchZip(namedEntries);
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.zip`);
              await fs.writeFile(outPath, zipBuf);
              nextArtifacts.push({
                filePath: outPath,
                originalName: `${archBase}.zip`,
                format: 'zip',
                size: zipBuf.length,
                metadata: { entries: namedEntries.length, format: 'ZIP' },
                engineUsed: 'JSZip Pipeline Bundler',
              });
            } else if (archFmt === 'targz') {
              const stageDir = path.join(stepDir, `tgz-stage-${nanoid(5)}`);
              await fs.mkdir(stageDir, { recursive: true });
              for (const ent of namedEntries) {
                await fs.copyFile(ent.filePath, path.join(stageDir, path.basename(ent.name)));
              }
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.tar.gz`);
              await tar.create(
                { file: outPath, cwd: stageDir, gzip: { level: step.options?.compressionLevel ?? 6 } },
                namedEntries.map((e) => path.basename(e.name))
              );
              const st = await fs.stat(outPath);
              nextArtifacts.push({
                filePath: outPath,
                originalName: `${archBase}.tar.gz`,
                format: 'targz',
                size: st.size,
                metadata: { entries: namedEntries.length, format: 'TARGZ' },
                engineUsed: 'node-tar + gzip',
              });
            } else {
              // 7z archive via buildBatchZip -> convertArchive('zip', '7z')
              const tmpZipPath = path.join(stepDir, `tmp-pack-${nanoid(6)}.zip`);
              await fs.writeFile(tmpZipPath, await buildBatchZip(namedEntries));
              const outPath = path.join(stepDir, `pack-${nanoid(6)}.7z`);
              const res = await convertArchive(
                tmpZipPath,
                'zip',
                '7z',
                outPath,
                { compressionLevel: step.options?.compressionLevel ?? 6 },
                stepDir
              );
              const st = await fs.stat(res.outputPath);
              nextArtifacts.push({
                filePath: res.outputPath,
                originalName: `${archBase}.${archExt}`,
                format: '7z',
                size: st.size,
                metadata: { entries: namedEntries.length, format: '7Z' },
                engineUsed: res.engineUsed,
              });
            }
          }

          const stepDuration = Math.max(1, Date.now() - stepStarted);
          artifacts = nextArtifacts;
          stepSummaries.push({
            stepId: step.id,
            stepType: step.type,
            stepLabel,
            inputCount,
            outputCount: artifacts.length,
            durationMs: stepDuration,
          });
          emit({
            status: 'done',
            outputCount: artifacts.length,
            durationMs: stepDuration,
            message: `${stepLabel} 完成 (${artifacts.length} 个产物 · ${stepDuration} ms)`,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : '流水线步骤失败';
          emit({ status: 'error', error: msg, message: `${stepLabel} 失败：${msg}` });
          throw err;
        }
      }

      // Register final pipeline outputs into ConversionManager so download/preview/inspect/disk-save work seamlessly
      const finalOutputs: ConversionResult[] = [];
      const totalDurationMs = Math.max(1, Date.now() - runStart);
      const resolvedOutputsRoot = path.resolve(this.conversionManager.outputsDir);

      for (let i = 0; i < artifacts.length; i++) {
        const art = artifacts[i];
        const fmtDef = FORMAT_BY_ID[art.format];
        const ext = fmtDef?.ext || art.format;
        const jobId = `pipe-${nanoid(10)}`;
        const diskDest = path.resolve(resolvedOutputsRoot, `${jobId}.${ext}`);
        if (!diskDest.startsWith(resolvedOutputsRoot + path.sep)) {
          throw new PipelineValidationError('非法流水线输出路径', 400);
        }
        await fs.copyFile(art.filePath, diskDest);

        const outputName = formatOutputFilename(params.namingTemplate, {
          originalName: art.originalName,
          targetExt: ext,
          targetFormat: art.format,
          width: art.metadata?.width,
          height: art.metadata?.height,
          seq: i + 1,
        });

        const refSourceSize = artifacts.length === 1 ? totalSourceSize : art.size;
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
          engineUsed: `Morpho Pipeline (${steps.length} steps · ${art.engineUsed})`,
          downloadUrl: `/api/download/${jobId}`,
          previewUrl: `/api/preview/output/${jobId}`,
          mimeType,
          metadata: art.metadata,
          textPreview: art.textPreview,
          commandSummary: `pipeline [${steps.map((s) => s.type).join(' -> ')}]`,
        };

        this.conversionManager.outputs.set(jobId, {
          jobId,
          uploadId: primaryUploadId,
          outputPath: diskDest,
          outputName,
          outputFormat: art.format,
          mimeType,
          result,
          createdAt: Date.now(),
        });

        finalOutputs.push(result);
      }

      return {
        runId,
        pipelineName: params.pipelineName || '自定义流水线',
        totalDurationMs,
        stepSummaries,
        outputs: finalOutputs,
      };
    } finally {
      await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

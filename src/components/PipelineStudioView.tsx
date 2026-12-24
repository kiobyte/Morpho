import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowLeft,
  ArrowRight,
  BookmarkSimple,
  CheckCircle,
  DownloadSimple,
  Eye,
  FilePlus,
  FloppyDisk,
  FlowArrow,
  FolderOpen,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkle,
  Stack,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import { NumberField } from './NumberField';
import type {
  ConversionResult,
  CropAspectPreset,
  OcrLanguage,
  PdfCompressPreset,
  PdfImageEncoding,
  PdfImagePageSize,
  PipelineDefinition,
  PipelineRunResult,
  PipelineStep,
  PipelineStepEvent,
  PipelineStepType,
  UploadedFileItem,
} from '../../shared/types';
import {
  BUILTIN_PIPELINE_TEMPLATES,
  PIPELINE_STEP_CATALOG,
  PIPELINE_STEP_META_BY_TYPE,
  summarizePipelineStep,
} from '../../shared/pipeline';
import type { OutputMode } from '../hooks/useConverter';
import type { Lang } from '../i18n/strings';
import { formatBytes, formatDelta } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import {
  AnimatedCheckmark,
  EASE_EXPO_OUT,
  SPRING_FLUID,
  SPRING_POP,
  SPRING_TACTILE,
  StepConnectorBeam,
} from '../utils/motionConfig';

interface PipelineInputFile {
  id: string;
  originalName: string;
  sourceFormat: string;
  size: number;
  previewUrl?: string;
}

interface PipelineStudioViewProps {
  queueItems: UploadedFileItem[];
  outputMode: OutputMode;
  customOutputDir: string;
  lang: Lang;
  onInspectResult?: (result: ConversionResult, inputName: string, sourceFormat: string) => void;
  onRevealResult?: (result: ConversionResult) => void;
  onSaveResult?: (result: ConversionResult) => void;
  onToast?: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

function makeStepId(): string {
  return `st-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

export function PipelineStudioView({
  queueItems,
  outputMode,
  customOutputDir,
  lang,
  onInspectResult,
  onRevealResult,
  onSaveResult,
  onToast,
}: PipelineStudioViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [savedPipelines, setSavedPipelines] = useState<PipelineDefinition[]>([]);
  const [templates, setTemplates] = useState<PipelineDefinition[]>(BUILTIN_PIPELINE_TEMPLATES);
  const [activePipelineId, setActivePipelineId] = useState<string>(BUILTIN_PIPELINE_TEMPLATES[1].id);
  const [pipelineName, setPipelineName] = useState<string>(BUILTIN_PIPELINE_TEMPLATES[1].name);
  const [namingTemplate, setNamingTemplate] = useState<string>(
    BUILTIN_PIPELINE_TEMPLATES[1].namingTemplate || ''
  );
  const [steps, setSteps] = useState<PipelineStep[]>(() =>
    BUILTIN_PIPELINE_TEMPLATES[1].steps.map((s) => ({ ...s, options: { ...(s.options || {}) } }))
  );
  const [selectedStepId, setSelectedStepId] = useState<string | null>(
    BUILTIN_PIPELINE_TEMPLATES[1].steps[0]?.id ?? null
  );
  const [addStepOpen, setAddStepOpen] = useState(false);

  // Inputs staged for pipeline execution
  const [inputs, setInputs] = useState<PipelineInputFile[]>([]);
  const [uploading, setUploading] = useState(false);

  // Live execution telemetry
  const [running, setRunning] = useState(false);
  const [stepStates, setStepStates] = useState<Record<string, PipelineStepEvent>>({});
  const [runResult, setRunResult] = useState<PipelineRunResult | null>(null);
  const [runError, setRunError] = useState('');

  const loadPipelines = useCallback(async () => {
    try {
      const res = await fetch('/api/pipelines');
      if (!res.ok) return;
      const data = (await res.json()) as {
        pipelines?: PipelineDefinition[];
        templates?: PipelineDefinition[];
      };
      if (Array.isArray(data.pipelines)) setSavedPipelines(data.pipelines);
      if (Array.isArray(data.templates) && data.templates.length > 0) setTemplates(data.templates);
    } catch {}
  }, []);

  useEffect(() => {
    void loadPipelines();
  }, [loadPipelines]);

  const hasAutoSyncedRef = useRef(false);

  // Auto-sync files from Convert queue at most once on initial mount (so Clear button actually clears!)
  useEffect(() => {
    if (!hasAutoSyncedRef.current && inputs.length === 0 && queueItems.length > 0) {
      hasAutoSyncedRef.current = true;
      setInputs(
        queueItems.map((it) => ({
          id: it.id,
          originalName: it.originalName,
          sourceFormat: it.sourceFormat,
          size: it.size,
          previewUrl: it.previewUrl,
        }))
      );
    }
  }, [queueItems, inputs.length]);

  const applyDefinition = (def: PipelineDefinition) => {
    soundEngine.playClick(560);
    setActivePipelineId(def.id);
    setPipelineName(def.name);
    setNamingTemplate(def.namingTemplate || '');
    const cloned = def.steps.map((s) => ({
      ...s,
      id: makeStepId(),
      options: s.options ? { ...s.options } : undefined,
    }));
    setSteps(cloned);
    setSelectedStepId(cloned[0]?.id ?? null);
    setStepStates({});
    setRunResult(null);
    setRunError('');
  };

  const selectedStep = useMemo(
    () => steps.find((s) => s.id === selectedStepId) ?? null,
    [steps, selectedStepId]
  );

  const updateStep = (stepId: string, patch: Partial<PipelineStep>) => {
    setSteps((prev) => prev.map((s) => (s.id === stepId ? { ...s, ...patch } : s)));
  };

  const updateStepOptions = (stepId: string, optPatch: Record<string, unknown>) => {
    setSteps((prev) =>
      prev.map((s) =>
        s.id === stepId ? { ...s, options: { ...(s.options || {}), ...optPatch } } : s
      )
    );
  };

  const addStep = (type: PipelineStepType) => {
    soundEngine.playClick(600);
    const meta = PIPELINE_STEP_META_BY_TYPE[type];
    const nextStep: PipelineStep = {
      ...meta.defaultStep,
      id: makeStepId(),
      options: meta.defaultStep.options ? { ...meta.defaultStep.options } : undefined,
    };
    setSteps((prev) => [...prev, nextStep]);
    setSelectedStepId(nextStep.id);
    setAddStepOpen(false);
  };

  const removeStep = (stepId: string) => {
    soundEngine.playClick(420);
    setSteps((prev) => {
      const next = prev.filter((s) => s.id !== stepId);
      if (selectedStepId === stepId) setSelectedStepId(next[0]?.id ?? null);
      return next;
    });
  };

  const moveStep = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= steps.length) return;
    soundEngine.playClick(540);
    setSteps((prev) => {
      const copy = [...prev];
      const [moved] = copy.splice(index, 1);
      copy.splice(target, 0, moved);
      return copy;
    });
  };

  const handleUploadFiles = useCallback(
    async (fileList: FileList | File[]) => {
      const arr = Array.from(fileList);
      if (arr.length === 0) return;
      setUploading(true);
      try {
        const form = new FormData();
        for (const f of arr) form.append('files', f);
        const res = await fetch('/api/upload', { method: 'POST', body: form });
        const data = (await res.json()) as { files?: PipelineInputFile[]; error?: string };
        if (!res.ok || !data.files) throw new Error(data.error || '上传失败');
        setInputs((prev) => [...prev, ...data.files!]);
        soundEngine.playClick(620);
      } catch (err) {
        onToast?.(err instanceof Error ? err.message : '载入文件失败', 'error');
      } finally {
        setUploading(false);
      }
    },
    [onToast]
  );

  // Accept files dropped anywhere on the window while Pipeline Studio is active
  useEffect(() => {
    const onPipelineDrop = (e: Event) => {
      const files = (e as CustomEvent<File[]>).detail;
      if (Array.isArray(files) && files.length > 0) {
        void handleUploadFiles(files);
      }
    };
    window.addEventListener('morpho:pipeline-drop-files', onPipelineDrop);
    return () => window.removeEventListener('morpho:pipeline-drop-files', onPipelineDrop);
  }, [handleUploadFiles]);

  const handleLoadDemoImages = async () => {
    setUploading(true);
    soundEngine.playClick(580);
    try {
      const loaded: PipelineInputFile[] = [];
      for (let i = 0; i < 2; i++) {
        const res = await fetch('/api/sample/sample-poster-png', { method: 'POST' });
        if (res.ok) {
          const data = (await res.json()) as { file?: PipelineInputFile };
          if (data.file) loaded.push(data.file);
        }
      }
      if (loaded.length > 0) {
        setInputs((prev) => [...prev, ...loaded]);
        onToast?.(
          lang === 'zh' ? `已载入 ${loaded.length} 张示例图像，点击右侧运行体验多步流水线` : `Loaded ${loaded.length} sample images`,
          'success'
        );
      }
    } catch {
      onToast?.(lang === 'zh' ? '载入示例失败' : 'Failed to load samples', 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleSavePipeline = async () => {
    soundEngine.playClick(580);
    const trimmed = pipelineName.trim() || (lang === 'zh' ? '未命名流水线' : 'Untitled Pipeline');
    const existingSaved = savedPipelines.find((p) => p.id === activePipelineId);
    try {
      const url = existingSaved ? `/api/pipelines/${encodeURIComponent(existingSaved.id)}` : '/api/pipelines';
      const method = existingSaved ? 'PUT' : 'POST';
      const res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: trimmed,
          steps,
          namingTemplate: namingTemplate.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { pipeline?: PipelineDefinition; error?: string };
      if (!res.ok || !data.pipeline) throw new Error(data.error || '保存失败');
      setActivePipelineId(data.pipeline.id);
      await loadPipelines();
      soundEngine.playComplete();
      onToast?.(
        lang === 'zh' ? `流水线「${data.pipeline.name}」已保存` : `Saved "${data.pipeline.name}"`,
        'success'
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '保存失败', 'error');
    }
  };

  const handleDeleteSaved = async (id: string) => {
    soundEngine.playClick(420);
    try {
      const res = await fetch(`/api/pipelines/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (res.ok) {
        await loadPipelines();
        if (activePipelineId === id) applyDefinition(BUILTIN_PIPELINE_TEMPLATES[0]);
        onToast?.(lang === 'zh' ? '已删除自定义流水线' : 'Deleted pipeline', 'info');
      }
    } catch {}
  };

  const handleRunPipeline = async () => {
    if (running) return;
    if (inputs.length === 0) {
      setRunError(lang === 'zh' ? '请先在左侧输入节点添加文件，或点击「示例图体验」' : 'Add at least one input file first');
      return;
    }
    const enabledSteps = steps.filter((s) => s.enabled !== false);
    if (enabledSteps.length === 0) {
      setRunError(lang === 'zh' ? '请至少启用 1 个处理步骤' : 'Enable at least one step');
      return;
    }

    soundEngine.playClick(620);
    setRunning(true);
    setRunError('');
    setRunResult(null);
    setStepStates({});

    const runId = `prun-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    let es: EventSource | null = null;
    try {
      es = new EventSource(`/api/pipelines/progress/${encodeURIComponent(runId)}`);
      es.onmessage = (e) => {
        try {
          const ev = JSON.parse(e.data) as PipelineStepEvent;
          setStepStates((prev) => ({ ...prev, [ev.stepId]: ev }));
        } catch {}
      };
    } catch {}

    try {
      const res = await fetch('/api/pipelines/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadIds: inputs.map((i) => i.id),
          steps,
          pipelineName: pipelineName.trim() || undefined,
          namingTemplate: namingTemplate.trim() || undefined,
          runId,
          outputMode,
          customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
        }),
      });
      const data = (await res.json()) as { run?: PipelineRunResult; error?: string };
      if (!res.ok || !data.run) {
        throw new Error(data.error || '流水线执行失败');
      }
      setRunResult(data.run);
      soundEngine.playComplete();
      onToast?.(
        lang === 'zh'
          ? `流水线执行完成！产出 ${data.run.outputs.length} 个文件 (${data.run.totalDurationMs} ms)`
          : `Pipeline finished — ${data.run.outputs.length} output(s) in ${data.run.totalDurationMs} ms`,
        'success'
      );
    } catch (err) {
      setRunError(err instanceof Error ? err.message : '流水线执行失败');
    } finally {
      es?.close();
      setRunning(false);
    }
  };

  return (
    <div className="flex h-full flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            void handleUploadFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      <div className="flex-1 overflow-y-auto px-8 py-6 [scrollbar-gutter:stable]">
        <div className="mx-auto max-w-[1080px] space-y-6 pb-8">
          {/* Header + Editable Pipeline Name + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="min-w-[260px] flex-1 space-y-1">
              <div className="flex items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                  <FlowArrow size={18} weight="bold" />
                </span>
                <input
                  type="text"
                  value={pipelineName}
                  onChange={(e) => setPipelineName(e.target.value)}
                  aria-label="Pipeline name"
                  className="font-display min-w-0 flex-1 rounded-lg bg-transparent px-1.5 py-0.5 text-[21px] font-bold tracking-tight text-[var(--ink)] hover:bg-[var(--bg-surface)] focus:bg-[var(--bg-surface)] focus:outline-none"
                />
              </div>
              <p className="pl-10.5 text-[13px] text-[var(--ink-2)]">
                {lang === 'zh'
                  ? '可视化多步处理管线：将裁剪、水印、压缩、PDF 合成、离线 OCR 与归档打包自由串联，一键端到端执行。'
                  : 'Chain crop, watermark, target-KB compression, PDF tools, offline OCR, and archive packing into one repeatable flow.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <motion.button
                whileTap={{ scale: 0.97 }}
                type="button"
                onClick={() => void handleSavePipeline()}
                className="desk-btn flex h-10 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium cursor-pointer"
              >
                <FloppyDisk size={16} />
                <span>{lang === 'zh' ? '保存流水线' : 'Save Flow'}</span>
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.97 }}
                type="button"
                disabled={running || inputs.length === 0 || steps.filter((s) => s.enabled !== false).length === 0}
                onClick={() => void handleRunPipeline()}
                className="desk-btn-accent flex h-10 items-center gap-2 rounded-full px-6 text-[13.5px] font-semibold cursor-pointer shadow-xs"
              >
                <Play size={15} weight="fill" />
                <span>
                  {running
                    ? lang === 'zh'
                      ? '流水线运行中...'
                      : 'Running Flow...'
                    : lang === 'zh'
                      ? `运行流水线 (${inputs.length} 文件)`
                      : `Run Flow (${inputs.length})`}
                </span>
              </motion.button>
            </div>
          </div>

          {/* Curated Templates + Saved Pipelines Strip */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[var(--ink-3)]">
                {lang === 'zh' ? '精选流水线模板与我的收藏' : 'Templates & Saved Flows'}
              </span>
              <span className="font-mono-tech text-[11px] text-[var(--ink-3)]">
                {templates.length} {lang === 'zh' ? '内置' : 'built-in'} · {savedPipelines.length}{' '}
                {lang === 'zh' ? '已保存' : 'saved'}
              </span>
            </div>

            <div className="flex gap-2.5 overflow-x-auto pb-1.5">
              {[...savedPipelines, ...templates].map((tpl) => {
                const active = activePipelineId === tpl.id;
                const isCustom = !tpl.builtin;
                return (
                  <div
                    key={tpl.id}
                    onClick={() => applyDefinition(tpl)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        applyDefinition(tpl);
                      }
                    }}
                    className={`group relative flex w-[238px] shrink-0 cursor-pointer flex-col justify-between rounded-xl border p-3 text-left transition-all ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs'
                        : 'border-[var(--border)] bg-[var(--bg-panel)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-surface)]/75'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`line-clamp-2 text-[12.5px] font-semibold leading-snug ${
                          active ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                        }`}
                      >
                        {tpl.name}
                      </span>
                      {isCustom ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteSaved(tpl.id);
                          }}
                          className="rounded p-0.5 text-[var(--ink-3)] opacity-0 group-hover:opacity-100 hover:text-[var(--danger)] cursor-pointer"
                          title={lang === 'zh' ? '删除已保存流水线' : 'Delete saved flow'}
                        >
                          <Trash size={13} />
                        </button>
                      ) : (
                        <BookmarkSimple
                          size={13}
                          weight={active ? 'fill' : 'regular'}
                          className={`shrink-0 ${active ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'}`}
                        />
                      )}
                    </div>
                    <div className="mt-2 flex items-center gap-1.5 font-mono-tech text-[10.5px] text-[var(--ink-3)]">
                      <span>{tpl.steps.length} {lang === 'zh' ? '步' : 'steps'}</span>
                      <span>·</span>
                      <span className="truncate">
                        {tpl.steps.map((s) => PIPELINE_STEP_META_BY_TYPE[s.type]?.badge).join(' → ')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* VISUAL NODE-FLOW CANVAS */}
          <div className="desk-card rounded-2xl bg-[var(--bg-panel)]/70 p-4.5">
            <div className="flex items-center gap-0.5 overflow-x-auto pb-1.5 pt-1">
              {/* NODE 0: INTAKE NODE */}
              <div className="desk-card flex w-[196px] shrink-0 flex-col justify-between rounded-2xl p-3">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-mono-tech rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--ink-2)]">
                      INPUT
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span className="font-mono-tech text-[11px] font-semibold text-[var(--ink)]">
                        {inputs.length} {lang === 'zh' ? '文件' : 'file(s)'}
                      </span>
                      {inputs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            soundEngine.playClick(460);
                            setInputs([]);
                            setRunResult(null);
                            setStepStates({});
                          }}
                          className="text-[11px] text-[var(--ink-3)] hover:text-[var(--danger)] cursor-pointer"
                          title={lang === 'zh' ? '清空输入' : 'Clear inputs'}
                        >
                          {lang === 'zh' ? '清空' : 'Clear'}
                        </button>
                      )}
                    </div>
                  </div>

                  {inputs.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-panel)] px-3 py-4 text-center">
                      <p className="text-[12px] font-medium text-[var(--ink-2)]">
                        {lang === 'zh' ? '等待输入源文件' : 'Add input files'}
                      </p>
                      <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">
                        {lang === 'zh' ? '支持多图 / PDF / 数据' : 'Images, PDFs, or Data'}
                      </p>
                    </div>
                  ) : (
                    <div className="max-h-[112px] space-y-1 overflow-y-auto pr-0.5">
                      {inputs.map((inp) => (
                        <div
                          key={inp.id}
                          className="flex items-center justify-between gap-1.5 rounded-lg bg-[var(--bg-surface)] px-2 py-1 text-[11.5px]"
                        >
                          <span className="truncate font-medium text-[var(--ink)]" title={inp.originalName}>
                            {inp.originalName}
                          </span>
                          <button
                            type="button"
                            onClick={() => setInputs((prev) => prev.filter((x) => x.id !== inp.id))}
                            className="shrink-0 text-[var(--ink-3)] hover:text-[var(--danger)] cursor-pointer"
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-[var(--border)] pt-2.5">
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => fileInputRef.current?.click()}
                    className="desk-btn flex h-7.5 flex-1 items-center justify-center gap-1 rounded-lg px-2 text-[11.5px] font-medium cursor-pointer"
                  >
                    <FilePlus size={13} className="text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '添加' : 'Add'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={uploading}
                    onClick={() => void handleLoadDemoImages()}
                    title={lang === 'zh' ? '一键载入 2 张示例图体验流水线' : 'Load 2 sample images'}
                    className="desk-btn flex h-7.5 items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium cursor-pointer"
                  >
                    <Sparkle size={12} className="text-[var(--accent)]" />
                    <span>{lang === 'zh' ? '示例图' : 'Demo'}</span>
                  </button>
                  {queueItems.length > 0 && inputs.length === 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        setInputs(
                          queueItems.map((it) => ({
                            id: it.id,
                            originalName: it.originalName,
                            sourceFormat: it.sourceFormat,
                            size: it.size,
                            previewUrl: it.previewUrl,
                          }))
                        )
                      }
                      className="desk-btn flex h-7.5 w-full items-center justify-center gap-1 rounded-lg px-2 text-[11.5px] font-medium cursor-pointer"
                    >
                      <Stack size={12} />
                      <span>
                        {lang === 'zh'
                          ? `导入转换队列 (${queueItems.length})`
                          : `From Queue (${queueItems.length})`}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* STEP NODES + ANIMATED CONNECTORS */}
              {steps.map((step, idx) => {
                const meta = PIPELINE_STEP_META_BY_TYPE[step.type];
                const isSelected = selectedStepId === step.id;
                const ev = stepStates[step.id];
                const isRunningStep = ev?.status === 'running';
                const isDoneStep = ev?.status === 'done';
                const isErrStep = ev?.status === 'error';
                const isSkippedStep = ev?.status === 'skipped';

                return (
                  <div key={step.id} className="flex shrink-0 items-center">
                    <StepConnectorBeam active={isRunningStep} done={isDoneStep} />

                    <motion.div
                      layout
                      initial={{ opacity: 0, scale: 0.94 }}
                      animate={{ opacity: step.enabled === false ? 0.55 : 1, scale: 1 }}
                      transition={SPRING_FLUID}
                      onClick={() => {
                        soundEngine.playClick(540);
                        setSelectedStepId(step.id);
                      }}
                      className={`desk-card relative flex w-[202px] shrink-0 cursor-pointer flex-col justify-between rounded-2xl p-3 transition-all ${
                        isRunningStep
                          ? 'border-[var(--accent)] ring-2 ring-[var(--accent-soft)]'
                          : isDoneStep
                            ? 'border-[var(--success)]/55'
                            : isErrStep
                              ? 'border-[var(--danger)]'
                              : isSelected
                                ? 'border-[var(--accent)] shadow-sm'
                                : 'hover:border-[var(--border-strong)]'
                      }`}
                    >
                      <div className="space-y-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono-tech flex h-5 w-5 items-center justify-center rounded-md bg-[var(--bg-surface)] text-[10.5px] font-bold text-[var(--ink-2)]">
                              {idx + 1}
                            </span>
                            <span className="font-mono-tech rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                              {meta.badge}
                            </span>
                            {meta.mode === 'aggregate' && (
                              <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[9.5px] font-medium text-[var(--ink-3)]">
                                {lang === 'zh' ? '聚合' : 'Merge'}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-0.5" onClick={(e) => e.stopPropagation()}>
                            {isDoneStep ? (
                              <AnimatedCheckmark size={18} className="text-[var(--success)]" />
                            ) : isErrStep ? (
                              <WarningCircle size={17} weight="fill" className="text-[var(--danger)]" />
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveStep(idx, -1)}
                                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-25 cursor-pointer"
                                  title={lang === 'zh' ? '前移一步' : 'Move left'}
                                >
                                  <ArrowLeft size={12} />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === steps.length - 1}
                                  onClick={() => moveStep(idx, 1)}
                                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-25 cursor-pointer"
                                  title={lang === 'zh' ? '后移一步' : 'Move right'}
                                >
                                  <ArrowRight size={12} />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeStep(step.id)}
                                  className="flex h-6 w-6 items-center justify-center rounded-md text-[var(--ink-3)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                                  title={lang === 'zh' ? '移除步骤' : 'Remove step'}
                                >
                                  <X size={12} />
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <div>
                          <p className="text-[13.5px] font-semibold text-[var(--ink)] leading-snug">
                            {lang === 'zh' ? meta.titleZh : meta.titleEn}
                          </p>
                          <p className="mt-1 truncate font-mono-tech text-[11px] text-[var(--ink-3)]">
                            {summarizePipelineStep(step, lang)}
                          </p>
                        </div>
                      </div>

                      {/* Step Telemetry Footer */}
                      <div className="mt-3 flex items-center justify-between border-t border-[var(--border)] pt-2 text-[11px]">
                        {isRunningStep ? (
                          <div className="w-full space-y-1">
                            <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--slider-track)]">
                              <div className="morpho-progress-shimmer h-full w-4/5 rounded-full bg-[var(--accent)]" />
                            </div>
                            <span className="block truncate text-[10.5px] text-[var(--accent)]">
                              {ev.message}
                            </span>
                          </div>
                        ) : isSkippedStep ? (
                          <span className="truncate text-[11px] text-[var(--ink-3)]" title={ev.message}>
                            {lang === 'zh' ? '已跳过：没有适用的文件' : 'Skipped: no matching files'}
                          </span>
                        ) : isDoneStep ? (
                          <div className="flex w-full items-center justify-between font-mono-tech text-[11px]" title={ev.message}>
                            <span className="text-[var(--success)] font-medium">
                              {ev.inputCount} → {ev.outputCount ?? 1}
                              {ev.skippedFiles?.length
                                ? lang === 'zh'
                                  ? ` · 跳过 ${ev.skippedFiles.length}`
                                  : ` · ${ev.skippedFiles.length} skipped`
                                : ''}
                            </span>
                            <span className="text-[var(--ink-3)]">{ev.durationMs ?? 0}ms</span>
                          </div>
                        ) : (
                          <>
                            <span className="flex items-center gap-1 text-[var(--ink-3)]">
                              <SlidersHorizontal size={12} />
                              <span>{isSelected ? (lang === 'zh' ? '正在配置' : 'Editing') : lang === 'zh' ? '点击调参' : 'Configure'}</span>
                            </span>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                soundEngine.playClick(540);
                                updateStep(step.id, { enabled: step.enabled === false });
                              }}
                              className={`font-mono-tech rounded px-1.5 py-0.5 text-[10px] font-medium cursor-pointer ${
                                step.enabled === false
                                  ? 'bg-[var(--bg-surface)] text-[var(--ink-3)]'
                                  : 'bg-[var(--success-soft)] text-[var(--success)]'
                              }`}
                            >
                              {step.enabled === false ? 'OFF' : 'ON'}
                            </button>
                          </>
                        )}
                      </div>
                    </motion.div>
                  </div>
                );
              })}

              {/* ADD STEP BUTTON */}
              <div className="flex shrink-0 items-center pl-2">
                <div className="relative">
                  <motion.button
                    whileTap={{ scale: 0.95 }}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(560);
                      setAddStepOpen((v) => !v);
                    }}
                    className="flex h-[116px] w-[86px] flex-col items-center justify-center gap-1.5 rounded-2xl border-2 border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/65 text-[var(--ink-2)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <Plus size={20} weight="bold" />
                    <span className="text-[12px] font-medium">
                      {lang === 'zh' ? '添加步骤' : 'Add Step'}
                    </span>
                  </motion.button>
                </div>
              </div>
            </div>

            {/* Step Picker Drawer (Inline below canvas so it never clips inside scroll container!) */}
            <AnimatePresence initial={false}>
              {addStepOpen && (
                <motion.div
                  key="step-picker"
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{ duration: 0.22, ease: EASE_EXPO_OUT }}
                  className="overflow-hidden"
                >
                  <div className="mt-4 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '选择要追加到管线末端的处理节点' : 'Choose a Processing Node to Append'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setAddStepOpen(false)}
                        className="text-[var(--ink-3)] hover:text-[var(--ink)] cursor-pointer"
                      >
                        <X size={15} />
                      </button>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2">
                      {PIPELINE_STEP_CATALOG.map((meta) => (
                        <button
                          key={meta.type}
                          type="button"
                          onClick={() => addStep(meta.type)}
                          className="flex flex-col items-start rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-2.5 text-left hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
                        >
                          <div className="flex w-full items-center justify-between">
                            <span className="font-mono-tech rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--accent)]">
                              {meta.badge}
                            </span>
                            {meta.mode === 'aggregate' && (
                              <span className="text-[10px] text-[var(--ink-3)]">
                                {lang === 'zh' ? '多合一' : 'Aggregate'}
                              </span>
                            )}
                          </div>
                          <span className="mt-1.5 text-[12px] font-semibold text-[var(--ink)] leading-snug">
                            {lang === 'zh' ? meta.titleZh : meta.titleEn}
                          </span>
                          <span className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--ink-3)] leading-snug">
                            {lang === 'zh' ? meta.descZh : meta.descEn}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* SELECTED STEP INLINE INSPECTOR */}
          {selectedStep && (
            <motion.div
              key={selectedStep.id}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={SPRING_TACTILE}
              className="desk-card rounded-2xl p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] pb-3">
                <div className="flex items-center gap-2.5">
                  <span className="font-mono-tech rounded-lg bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-bold text-[var(--accent)]">
                    {PIPELINE_STEP_META_BY_TYPE[selectedStep.type].badge}
                  </span>
                  <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">
                    {lang === 'zh'
                      ? PIPELINE_STEP_META_BY_TYPE[selectedStep.type].titleZh
                      : PIPELINE_STEP_META_BY_TYPE[selectedStep.type].titleEn}
                  </h2>
                </div>
                <span className="text-[12px] text-[var(--ink-3)]">
                  {lang === 'zh'
                    ? PIPELINE_STEP_META_BY_TYPE[selectedStep.type].descZh
                    : PIPELINE_STEP_META_BY_TYPE[selectedStep.type].descEn}
                </span>
              </div>

              {/* Dynamic Controls per Step Type */}
              {selectedStep.type === 'image-transform' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '画幅裁剪比例' : 'Crop Aspect'}
                    </span>
                    <select
                      value={selectedStep.options?.cropAspect || 'none'}
                      onChange={(e) =>
                        updateStepOptions(selectedStep.id, { cropAspect: e.target.value as CropAspectPreset })
                      }
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="none">{lang === 'zh' ? '不裁剪' : 'None'}</option>
                      <option value="1:1">1:1 (Square)</option>
                      <option value="16:9">16:9 (Widescreen)</option>
                      <option value="4:3">4:3</option>
                      <option value="3:2">3:2</option>
                      <option value="9:16">9:16 (Vertical)</option>
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '等比缩放 (%)' : 'Scale (%)'}
                    </span>
                    <NumberField
                      key={selectedStep.id}
                      min={10}
                      max={200}
                      value={selectedStep.options?.resizePercent ?? 100}
                      onCommit={(resizePercent) => updateStepOptions(selectedStep.id, { resizePercent })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '叠加文字水印（可选）' : 'Text Watermark (Optional)'}
                    </span>
                    <input
                      type="text"
                      value={selectedStep.options?.watermarkText || ''}
                      onChange={(e) => updateStepOptions(selectedStep.id, { watermarkText: e.target.value })}
                      placeholder={lang === 'zh' ? '例如：© Morpho Studio' : 'e.g. © Morpho'}
                      className="desk-input h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>

                  <div className="flex flex-col justify-end gap-2 pb-1">
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.stripMetadata)}
                        onChange={(e) => updateStepOptions(selectedStep.id, { stripMetadata: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '清除隐私 EXIF' : 'Strip EXIF'}</span>
                    </label>
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.grayscale)}
                        onChange={(e) => updateStepOptions(selectedStep.id, { grayscale: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '转为黑白灰度' : 'Grayscale'}</span>
                    </label>
                  </div>
                </div>
              )}

              {selectedStep.type === 'image-convert' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '目标图像格式' : 'Target Format'}
                    </span>
                    <select
                      value={selectedStep.targetFormat || 'webp'}
                      onChange={(e) => updateStep(selectedStep.id, { targetFormat: e.target.value })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      {['webp', 'jpg', 'png', 'avif', 'tiff', 'ico'].map((f) => (
                        <option key={f} value={f}>
                          {f.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '画质 (10-100)' : 'Quality (10-100)'}
                    </span>
                    <NumberField
                      key={selectedStep.id}
                      min={10}
                      max={100}
                      value={selectedStep.options?.quality ?? 84}
                      onCommit={(quality) => updateStepOptions(selectedStep.id, { quality })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>

                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '目标体积上限 KB（留空不限）' : 'Target Size KB (Optional)'}
                    </span>
                    <NumberField
                      key={selectedStep.id}
                      min={10}
                      max={50000}
                      clearable
                      value={selectedStep.options?.targetSizeKB}
                      onCommit={(targetSizeKB) => updateStepOptions(selectedStep.id, { targetSizeKB })}
                      placeholder="200"
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>
                </div>
              )}

              {selectedStep.type === 'images-to-pdf' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '页面尺寸' : 'Page Size'}
                    </span>
                    <select
                      value={selectedStep.pdfPageSize || 'A4'}
                      onChange={(e) =>
                        updateStep(selectedStep.id, { pdfPageSize: e.target.value as PdfImagePageSize })
                      }
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="A4">A4</option>
                      <option value="Letter">Letter</option>
                      <option value="original">{lang === 'zh' ? '适应原图尺寸' : 'Original'}</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '图像编码' : 'Image Encoding'}
                    </span>
                    <select
                      value={selectedStep.pdfImageEncoding || 'jpeg'}
                      onChange={(e) =>
                        updateStep(selectedStep.id, { pdfImageEncoding: e.target.value as PdfImageEncoding })
                      }
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="jpeg">JPEG</option>
                      <option value="png">PNG (Lossless)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '嵌入质量' : 'Quality'}
                    </span>
                    <NumberField
                      key={selectedStep.id}
                      min={40}
                      max={100}
                      value={selectedStep.pdfImageQuality ?? 85}
                      onCommit={(pdfImageQuality) => updateStep(selectedStep.id, { pdfImageQuality })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>
                </div>
              )}

              {selectedStep.type === 'pdf-compress' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '压缩档位' : 'Compression Preset'}
                    </span>
                    <select
                      value={selectedStep.options?.pdfCompressPreset || 'balanced'}
                      onChange={(e) =>
                        updateStepOptions(selectedStep.id, {
                          pdfCompressPreset: e.target.value as PdfCompressPreset,
                        })
                      }
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="screen">{lang === 'zh' ? '极致压缩 (96 DPI)' : 'Screen (96 DPI)'}</option>
                      <option value="ebook">{lang === 'zh' ? '阅读均衡 (130 DPI)' : 'eBook (130 DPI)'}</option>
                      <option value="balanced">{lang === 'zh' ? '推荐均衡 (150 DPI)' : 'Balanced (150 DPI)'}</option>
                      <option value="print">{lang === 'zh' ? '印刷高清 (220 DPI)' : 'Print (220 DPI)'}</option>
                    </select>
                  </label>
                  <div className="flex flex-col justify-end gap-2 pb-1">
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.pdfCompressRasterize)}
                        onChange={(e) =>
                          updateStepOptions(selectedStep.id, { pdfCompressRasterize: e.target.checked })
                        }
                        className="accent-[var(--accent)]"
                      />
                      <span>
                        {lang === 'zh' ? '整页转图片（体积最小，但文字不能再选中）' : 'Pages as pictures (smallest, text not selectable)'}
                      </span>
                    </label>
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.pdfCompressGrayscale)}
                        onChange={(e) =>
                          updateStepOptions(selectedStep.id, { pdfCompressGrayscale: e.target.checked })
                        }
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '图片转为灰度（进一步缩小体积）' : 'Pictures in grayscale'}</span>
                    </label>
                  </div>
                </div>
              )}

              {selectedStep.type === 'pdf-split' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '页码范围（如 1-3, 5）' : 'Page Range (e.g. 1-3, 5)'}
                    </span>
                    <input
                      type="text"
                      value={selectedStep.options?.pdfPageRange || ''}
                      onChange={(e) => updateStepOptions(selectedStep.id, { pdfPageRange: e.target.value })}
                      placeholder="1-3, 5"
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '拆分模式' : 'Split Mode'}
                    </span>
                    <select
                      value={selectedStep.options?.pdfSplitMode || 'extract'}
                      onChange={(e) => updateStepOptions(selectedStep.id, { pdfSplitMode: e.target.value })}
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="extract">{lang === 'zh' ? '提取为单个新 PDF' : 'Extract into one PDF'}</option>
                      <option value="burst">{lang === 'zh' ? '逐页拆分为 ZIP' : 'Burst each page to ZIP'}</option>
                    </select>
                  </label>
                </div>
              )}

              {selectedStep.type === 'ocr-extract' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '输出文档格式' : 'Output Document'}
                    </span>
                    <select
                      value={selectedStep.targetFormat || 'md'}
                      onChange={(e) => updateStep(selectedStep.id, { targetFormat: e.target.value })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="md">Markdown (.md)</option>
                      <option value="txt">Plain Text (.txt)</option>
                      <option value="docx">Word (.docx)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '识别语言' : 'OCR Language'}
                    </span>
                    <select
                      value={selectedStep.options?.ocrLanguage || 'auto'}
                      onChange={(e) =>
                        updateStepOptions(selectedStep.id, { ocrLanguage: e.target.value as OcrLanguage })
                      }
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="auto">{lang === 'zh' ? '自动中英双语' : 'Auto (CJK + EN)'}</option>
                      <option value="zh-Hans">{lang === 'zh' ? '简体中文' : 'Simplified Chinese'}</option>
                      <option value="en">English</option>
                    </select>
                  </label>
                </div>
              )}

              {selectedStep.type === 'media-transcode' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '目标音视频格式' : 'Target Format'}
                    </span>
                    <select
                      value={selectedStep.targetFormat || 'mp4'}
                      onChange={(e) => updateStep(selectedStep.id, { targetFormat: e.target.value })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      {['mp4', 'webm', 'mkv', 'gif', 'mp3', 'flac', 'wav', 'opus'].map((f) => (
                        <option key={f} value={f}>
                          {f.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '分辨率' : 'Resolution'}
                    </span>
                    <select
                      value={selectedStep.options?.resolution || 'original'}
                      onChange={(e) => updateStepOptions(selectedStep.id, { resolution: e.target.value })}
                      className="desk-input h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="original">{lang === 'zh' ? '保持原分辨率' : 'Original'}</option>
                      <option value="1080p">1080p</option>
                      <option value="720p">720p</option>
                      <option value="480p">480p</option>
                    </select>
                  </label>
                  <div className="flex items-end pb-2">
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.remuxCopy)}
                        onChange={(e) => updateStepOptions(selectedStep.id, { remuxCopy: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '无损 Remux 直出' : 'Lossless Remux'}</span>
                    </label>
                  </div>
                </div>
              )}

              {selectedStep.type === 'data-convert' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '目标数据格式' : 'Target Data Format'}
                    </span>
                    <select
                      value={selectedStep.targetFormat || 'json'}
                      onChange={(e) => updateStep(selectedStep.id, { targetFormat: e.target.value })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      {['json', 'yaml', 'toml', 'csv', 'xlsx', 'xml', 'sql', 'ts', 'md'].map((f) => (
                        <option key={f} value={f}>
                          {f.toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div className="flex items-end gap-4 pb-2">
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={selectedStep.options?.pretty !== false}
                        onChange={(e) => updateStepOptions(selectedStep.id, { pretty: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '美化缩进' : 'Pretty Print'}</span>
                    </label>
                    <label className="flex items-center gap-2 text-[12.5px] text-[var(--ink)] cursor-pointer">
                      <input
                        type="checkbox"
                        checked={Boolean(selectedStep.options?.sortKeys)}
                        onChange={(e) => updateStepOptions(selectedStep.id, { sortKeys: e.target.checked })}
                        className="accent-[var(--accent)]"
                      />
                      <span>{lang === 'zh' ? '按键名排序' : 'Sort Keys'}</span>
                    </label>
                  </div>
                </div>
              )}

              {selectedStep.type === 'archive-pack' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '归档容器格式' : 'Archive Format'}
                    </span>
                    <select
                      value={selectedStep.archiveFormat || 'zip'}
                      onChange={(e) =>
                        updateStep(selectedStep.id, {
                          archiveFormat: e.target.value as 'zip' | 'targz' | '7z',
                        })
                      }
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-2.5 text-[12.5px]"
                    >
                      <option value="zip">ZIP (Universal)</option>
                      <option value="targz">TAR.GZ</option>
                      <option value="7z">7Z (7-Zip LZMA2)</option>
                    </select>
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '打包文件名' : 'Archive Name'}
                    </span>
                    <input
                      type="text"
                      value={selectedStep.archiveName || ''}
                      onChange={(e) => updateStep(selectedStep.id, { archiveName: e.target.value })}
                      placeholder="morpho-pipeline-bundle"
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '压缩等级 (1-9)' : 'Compression Level (1-9)'}
                    </span>
                    <NumberField
                      key={selectedStep.id}
                      min={1}
                      max={9}
                      value={selectedStep.options?.compressionLevel ?? 6}
                      onCommit={(compressionLevel) => updateStepOptions(selectedStep.id, { compressionLevel })}
                      className="desk-input font-mono-tech h-9 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>
                </div>
              )}

              {selectedStep.type === 'pdf-merge' && (
                <p className="text-[12.5px] text-[var(--ink-2)]">
                  {lang === 'zh'
                    ? '将自动把上游流入的所有 PDF 文档按输入顺序无损合并为单份总 PDF，无需额外参数。'
                    : 'Losslessly concatenates all upstream PDF files in order into a single document.'}
                </p>
              )}
            </motion.div>
          )}

          {/* Error Banner */}
          {runError && (
            <div className="flex items-center gap-2 rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-4 py-3 text-[13px] font-medium text-[var(--danger)]">
              <WarningCircle size={17} weight="fill" />
              <span>{runError}</span>
            </div>
          )}

          {/* PIPELINE EXECUTION OUTPUT ARTIFACTS */}
          <AnimatePresence>
            {runResult && (
              <motion.section
                key={runResult.runId}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0 }}
                transition={SPRING_POP}
                className="desk-card rounded-2xl border-[var(--success)]/40 p-5 space-y-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <AnimatedCheckmark size={22} className="text-[var(--success)]" />
                    <div>
                      <h2 className="text-[15px] font-semibold text-[var(--ink)]">
                        {lang === 'zh'
                          ? `流水线交付完成 · 共产出 ${runResult.outputs.length} 个文件`
                          : `Pipeline Complete · ${runResult.outputs.length} Output Artifact(s)`}
                      </h2>
                      <p className="font-mono-tech text-[11.5px] text-[var(--ink-3)]">
                        {runResult.stepSummaries
                          .map((s) => `${s.stepLabel} (${s.inputCount}→${s.outputCount}, ${s.durationMs}ms)`)
                          .join('  →  ')}
                      </p>
                    </div>
                  </div>
                  <span className="font-mono-tech rounded-full bg-[var(--success-soft)] px-3 py-1 text-[12px] font-semibold text-[var(--success)]">
                    {runResult.totalDurationMs} ms
                  </span>
                </div>

                {runResult.skippedFiles.length > 0 && (
                  <p className="flex items-start gap-1.5 text-[12.5px] text-[var(--ink-2)]">
                    <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0 text-[var(--accent)]" />
                    <span className="break-all">
                      {lang === 'zh'
                        ? `以下 ${runResult.skippedFiles.length} 个文件没有适用的步骤，未处理：`
                        : `No step applies to these ${runResult.skippedFiles.length} file(s), left as they are: `}
                      {runResult.skippedFiles.join('、')}
                    </span>
                  </p>
                )}

                <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                  {runResult.outputs.map((out) => {
                    const delta = formatDelta(out.sizeDeltaPercent, undefined, out.outputFormat);
                    return (
                      <div
                        key={out.jobId}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <CheckCircle size={15} weight="fill" className="shrink-0 text-[var(--success)]" />
                            <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                              {out.outputName}
                            </span>
                            <span className="font-mono-tech rounded bg-[var(--bg-canvas)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]">
                              {out.outputFormat.toUpperCase()}
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono-tech text-[11.5px] text-[var(--ink-3)]">
                            {formatBytes(out.outputSize)}{' '}
                            <span className={delta.tone === 'good' ? 'text-[var(--success)] font-semibold' : ''}>
                              ({delta.text})
                            </span>
                            {out.savedPath ? ` · ${out.savedPath}` : ''}
                          </p>
                          {out.warnings?.map((warning) => (
                            <p key={warning} className="mt-0.5 text-[12px] text-[var(--warning)]">
                              {warning}
                            </p>
                          ))}
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {onInspectResult && (
                            <button
                              type="button"
                              onClick={() =>
                                onInspectResult(
                                  out,
                                  inputs[0]?.originalName || out.outputName,
                                  inputs[0]?.sourceFormat || out.outputFormat
                                )
                              }
                              className="desk-btn flex h-8.5 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium cursor-pointer"
                            >
                              <Eye size={14} />
                              <span>{lang === 'zh' ? '预览' : 'Inspect'}</span>
                            </button>
                          )}
                          {window.morphoDesktop && out.savedPath && onRevealResult ? (
                            <button
                              type="button"
                              onClick={() => onRevealResult(out)}
                              className="desk-btn flex h-8.5 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium cursor-pointer"
                            >
                              <FolderOpen size={14} className="text-[var(--accent)]" />
                              <span>{lang === 'zh' ? '打开位置' : 'Reveal'}</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                onSaveResult
                                  ? onSaveResult(out)
                                  : window.open(out.downloadUrl, '_blank', 'noopener')
                              }
                              className="desk-btn flex h-8.5 items-center gap-1.5 rounded-lg px-3 text-[12px] font-medium cursor-pointer"
                            >
                              <DownloadSimple size={14} />
                              <span>{lang === 'zh' ? '下载' : 'Download'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </motion.section>
            )}
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}

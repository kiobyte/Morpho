import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConversionOptions,
  ConversionRecipe,
  ConversionResult,
  EngineCapabilities,
  PdfImageEncoding,
  PdfImagePageSize,
  QuickInspectFile,
  UploadedFileItem,
  UserPreset,
} from '../../shared/types';
import { DEFAULT_NAMING_TEMPLATE } from '../../shared/namingTemplate';
import { soundEngine } from '../utils/soundEngine';

const HISTORY_STORAGE_KEY = 'morpho-history-v1';
const PREFS_STORAGE_KEY = 'morpho-prefs-v1';

function loadPersistedPrefs(): { outputMode: OutputMode; customOutputDir: string; namingTemplate: string } {
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { outputMode: 'source', customOutputDir: '', namingTemplate: DEFAULT_NAMING_TEMPLATE };
    const parsed = JSON.parse(raw) as {
      outputMode?: OutputMode;
      customOutputDir?: string;
      namingTemplate?: string;
    };
    const mode: OutputMode =
      parsed.outputMode === 'source' || parsed.outputMode === 'default' || parsed.outputMode === 'custom'
        ? parsed.outputMode
        : 'source';
    const customDir = typeof parsed.customOutputDir === 'string' ? parsed.customOutputDir : '';
    const tpl =
      typeof parsed.namingTemplate === 'string' && parsed.namingTemplate.trim().length > 0
        ? parsed.namingTemplate
        : DEFAULT_NAMING_TEMPLATE;
    return {
      outputMode: mode === 'custom' && !customDir ? 'source' : mode,
      customOutputDir: customDir,
      namingTemplate: tpl,
    };
  } catch {
    return { outputMode: 'source', customOutputDir: '', namingTemplate: DEFAULT_NAMING_TEMPLATE };
  }
}

function loadPersistedHistory(): HistoryRecord[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as HistoryRecord[]).slice(0, 100) : [];
  } catch {
    return [];
  }
}

function persistHistorySafe(records: HistoryRecord[]): void {
  try {
    const compact = records.slice(0, 100).map((r) => ({
      ...r,
      sourceTextSnippet: r.sourceTextSnippet?.slice(0, 3000),
      result: {
        ...r.result,
        textPreview: r.result.textPreview?.slice(0, 3000),
      },
    }));
    localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore storage quota errors gracefully
  }
}

export type OutputMode = 'source' | 'default' | 'custom';

export interface HistoryRecord {
  id: string;
  uploadId: string;
  originalName: string;
  sourceFormat: string;
  sourceCategory: UploadedFileItem['category'];
  sourcePreviewUrl?: string;
  sourceTextSnippet?: string;
  sourceMetadata?: UploadedFileItem['metadata'];
  chainFrom?: UploadedFileItem['chainFrom'];
  result: ConversionResult;
  completedAt: number;
}

export interface BakeOffEntry {
  targetFormat: string;
  status: 'running' | 'done' | 'error';
  result?: ConversionResult;
  error?: string;
}

function makeDefaultOptions(targetFormat: string, sourceFormat?: string): ConversionOptions {
  if (sourceFormat === 'pdf' && targetFormat === 'pdf') {
    return {
      pdfOperation: 'compress',
      pdfCompressPreset: 'balanced',
      pdfCompressDpi: 144,
      pdfCompressQuality: 72,
      pdfCompressGrayscale: false,
      pdfSplitMode: 'extract',
      pdfPageRange: '',
    };
  }
  if (['webp', 'jpg', 'avif'].includes(targetFormat)) {
    return { quality: 84, stripMetadata: false, fit: 'inside' };
  }
  if (targetFormat === 'ico') {
    return { icoSizes: [16, 32, 48, 64, 128] };
  }
  if (targetFormat === 'gif') {
    return { fps: 15, resolution: '480p' };
  }
  if (['mp4', 'webm', 'mkv', 'mov'].includes(targetFormat)) {
    return { resolution: 'original', crf: 23, fps: 0, muteAudio: false };
  }
  if (targetFormat === 'opus') {
    return { audioBitrate: '192k', sampleRate: 48000, channels: 'stereo', normalizeAudio: false };
  }
  if (['mp3', 'aac', 'm4a', 'ogg'].includes(targetFormat)) {
    return { audioBitrate: '192k', sampleRate: 44100, channels: 'stereo', normalizeAudio: false };
  }
  if (['json', 'yaml', 'xml', 'css'].includes(targetFormat)) {
    return { pretty: true, indent: 2, sortKeys: false };
  }
  if (targetFormat === 'pdf') {
    return { pdfTheme: 'swiss', pageSize: 'A4' };
  }
  if (['zip', 'targz', 'gz'].includes(targetFormat)) {
    return { compressionLevel: 6 };
  }
  return {};
}

export function useConverter() {
  const initialPrefs = useMemo(() => loadPersistedPrefs(), []);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [loadingCaps, setLoadingCaps] = useState(true);
  const [items, setItems] = useState<UploadedFileItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [syncSameCategory, setSyncSameCategory] = useState(false);
  const [history, setHistory] = useState<HistoryRecord[]>(() => loadPersistedHistory());
  const [uploading, setUploading] = useState(false);
  const [pdfToolboxBusy, setPdfToolboxBusy] = useState<'merge' | 'images-to-pdf' | null>(null);
  const [preferredTargetOverride, setPreferredTargetOverride] = useState<string | null>(null);
  const [outputMode, setOutputMode] = useState<OutputMode>(initialPrefs.outputMode);
  const [customOutputDir, setCustomOutputDir] = useState<string>(initialPrefs.customOutputDir);
  const [namingTemplate, setNamingTemplate] = useState<string>(initialPrefs.namingTemplate);
  const [defaultOutputDir, setDefaultOutputDir] = useState<string>('');
  const [toast, setToast] = useState<{ message: string; tone: 'info' | 'success' | 'error' } | null>(null);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  const activeJobIdsRef = useRef<Map<string, string>>(new Map());
  const cancelledItemIdsRef = useRef<Set<string>>(new Set());

  const showToast = useCallback((message: string, tone: 'info' | 'success' | 'error' = 'info') => {
    setToast({ message, tone });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({ outputMode, customOutputDir, namingTemplate })
      );
    } catch {}
  }, [outputMode, customOutputDir, namingTemplate]);

  useEffect(() => {
    persistHistorySafe(history);
  }, [history]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 3000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const refreshCapabilities = useCallback(async () => {
    try {
      const r = await fetch('/api/capabilities');
      const data = (await r.json()) as EngineCapabilities;
      setCapabilities(data);
      setLoadingCaps(false);
      return data;
    } catch {
      setLoadingCaps(false);
      return null;
    }
  }, []);

  useEffect(() => {
    void refreshCapabilities();

    window.morphoDesktop?.getInfo().then((info) => {
      if (info.defaultOutputDir) setDefaultOutputDir(info.defaultOutputDir);
    });
  }, [refreshCapabilities]);

  const hydrateUploaded = useCallback(
    (
      raw: Omit<UploadedFileItem, 'options' | 'status' | 'progress'>,
      explicitTarget?: string,
      chainFrom?: UploadedFileItem['chainFrom']
    ): UploadedFileItem => {
      let target = explicitTarget || raw.targetFormat;
      if (
        !explicitTarget &&
        preferredTargetOverride &&
        capabilities?.conversionMap[raw.sourceFormat]?.includes(preferredTargetOverride)
      ) {
        target = preferredTargetOverride;
      }
      return {
        ...raw,
        targetFormat: target,
        options: makeDefaultOptions(target, raw.sourceFormat),
        status: 'idle',
        progress: 0,
        paramsDirty: false,
        chainFrom,
      };
    },
    [capabilities, preferredTargetOverride]
  );

  const reportLoaded = useCallback(
    (count: number, skipped: Array<{ name: string; reason: string }> = []) => {
      if (skipped.length === 0) return showToast(`已装载 ${count} 个文件`, 'success');
      const more = skipped.length > 1 ? ` 等 ${skipped.length} 个文件` : '';
      showToast(`已装载 ${count} 个文件；跳过 ${skipped[0].name}${more}：${skipped[0].reason}`, 'info');
    },
    [showToast]
  );

  const registerNativePaths = useCallback(
    async (paths: string[], explicitTarget?: string) => {
      if (!paths.length) return;
      setUploading(true);
      try {
        const res = await fetch('/api/register-paths', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ paths }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '装载失败');
        const newItems: UploadedFileItem[] = data.files.map(
          (f: Omit<UploadedFileItem, 'options' | 'status' | 'progress'>) =>
            hydrateUploaded(f, explicitTarget)
        );
        setItems((prev) => [...newItems, ...prev]);
        setSelectedId(newItems[0]?.id ?? null);
        soundEngine.playSnap();
        reportLoaded(newItems.length, data.skipped);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '文件装载失败', 'error');
      } finally {
        setUploading(false);
      }
    },
    [hydrateUploaded, reportLoaded, showToast]
  );

  const uploadFiles = useCallback(
    async (files: FileList | File[], explicitTarget?: string) => {
      const list = Array.from(files);
      if (list.length === 0) return;

      // In Electron desktop mode, resolve native OS file paths directly (zero copy!)
      if (window.morphoDesktop) {
        const resolvedPaths = list
          .map((f) => window.morphoDesktop!.getPathForFile(f))
          .filter((p) => p.length > 0);
        if (resolvedPaths.length === list.length) {
          await registerNativePaths(resolvedPaths, explicitTarget);
          return;
        }
      }

      setUploading(true);
      try {
        const form = new FormData();
        list.forEach((f) => form.append('files', f));
        const res = await fetch('/api/upload', { method: 'POST', body: form });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '装载失败');
        const newItems: UploadedFileItem[] = data.files.map(
          (f: Omit<UploadedFileItem, 'options' | 'status' | 'progress'>) =>
            hydrateUploaded(f, explicitTarget)
        );
        setItems((prev) => [...newItems, ...prev]);
        setSelectedId(newItems[0]?.id ?? null);
        soundEngine.playSnap();
        reportLoaded(newItems.length, data.skipped);
      } catch (err) {
        showToast(err instanceof Error ? err.message : '文件装载失败', 'error');
      } finally {
        setUploading(false);
      }
    },
    [hydrateUploaded, registerNativePaths, reportLoaded, showToast]
  );

  const pickNativeFiles = useCallback(
    async (
      filters?: Array<{ name: string; extensions: string[] }>,
      explicitTarget?: string
    ): Promise<'picked' | 'canceled' | 'unsupported'> => {
      if (!window.morphoDesktop) return 'unsupported';
      const paths = await window.morphoDesktop.openFiles(filters);
      if (paths.length > 0) {
        await registerNativePaths(paths, explicitTarget);
        return 'picked';
      }
      return 'canceled';
    },
    [registerNativePaths]
  );

  const pickOutputFolder = useCallback(async () => {
    if (!window.morphoDesktop) return;
    const folder = await window.morphoDesktop.openFolder();
    if (folder) {
      setCustomOutputDir(folder);
      setOutputMode('custom');
      soundEngine.playSnap();
      showToast(`输出目录已设为 ${folder}`, 'info');
    }
  }, [showToast]);

  const uploadRawText = useCallback(
    async (content: string, filename?: string, formatHint?: string) => {
      setUploading(true);
      try {
        const res = await fetch('/api/upload-text', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content, filename, formatHint }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '装载失败');
        const item = hydrateUploaded(data.file);
        setItems((prev) => [item, ...prev]);
        setSelectedId(item.id);
        soundEngine.playSnap();
        showToast(`已识别为 ${item.sourceFormat.toUpperCase()} 并装载`, 'success');
        return item;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '文本装载失败', 'error');
        return null;
      } finally {
        setUploading(false);
      }
    },
    [hydrateUploaded, showToast]
  );

  const loadSample = useCallback(
    async (sampleId: string, explicitTarget?: string) => {
      setUploading(true);
      try {
        const res = await fetch(`/api/sample/${encodeURIComponent(sampleId)}`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '样本加载失败');
        const item = hydrateUploaded(data.file, explicitTarget);
        setItems((prev) => [item, ...prev]);
        setSelectedId(item.id);
        soundEngine.playSnap();
        showToast(`已载入 ${item.originalName}`, 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '样本加载失败', 'error');
      } finally {
        setUploading(false);
      }
    },
    [hydrateUploaded, showToast]
  );

  const loadBatchDemo = useCallback(async () => {
    const ids = ['sample-poster-png', 'sample-synth-wav', 'sample-config-json', 'sample-report-md'];
    setUploading(true);
    try {
      const results = await Promise.all(
        ids.map((id) =>
          fetch(`/api/sample/${encodeURIComponent(id)}`, { method: 'POST' })
            .then((r) => r.json())
            .then((d) => (d.file ? hydrateUploaded(d.file) : null))
            .catch(() => null)
        )
      );
      const loaded = results.filter((x): x is UploadedFileItem => Boolean(x));
      if (loaded.length > 0) {
        setItems((prev) => [...loaded, ...prev]);
        setSelectedId(loaded[0].id);
        soundEngine.playSnap();
        showToast(`已装入 ${loaded.length} 个跨模态测试样本`, 'success');
      }
    } finally {
      setUploading(false);
    }
  }, [hydrateUploaded, showToast]);

  const chainOutputToInput = useCallback(
    async (jobId: string) => {
      setUploading(true);
      try {
        const parentItem = items.find((i) => i.result?.jobId === jobId);
        const parentHist = history.find((h) => h.result.jobId === jobId);
        const parentStage = parentItem?.chainFrom?.stage ?? parentHist?.chainFrom?.stage ?? 1;
        const parentName = parentItem?.originalName ?? parentHist?.originalName ?? 'output';
        const parentFormat = parentItem?.sourceFormat ?? parentHist?.sourceFormat ?? '';

        const res = await fetch(`/api/chain/${encodeURIComponent(jobId)}`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '回投失败');
        const item = hydrateUploaded(data.file, undefined, {
          parentName,
          parentFormat,
          stage: parentStage + 1,
        });
        setItems((prev) => [item, ...prev]);
        setSelectedId(item.id);
        soundEngine.playSnap();
        showToast(`已将 ${item.originalName} 加入待转换列表`, 'success');
      } catch (err) {
        showToast(err instanceof Error ? err.message : '回投失败', 'error');
      } finally {
        setUploading(false);
      }
    },
    [history, hydrateUploaded, items, showToast]
  );

  const setTargetFormatForItem = useCallback(
    (itemId: string, targetFormat: string, applyBatchOverride?: boolean) => {
      soundEngine.playClick(640);
      const shouldSync = applyBatchOverride ?? syncSameCategory;
      setItems((prev) => {
        const active = prev.find((i) => i.id === itemId);
        if (!active) return prev;
        return prev.map((it) => {
          const isMatch =
            it.id === itemId ||
            (shouldSync &&
              it.category === active.category &&
              capabilities?.conversionMap[it.sourceFormat]?.includes(targetFormat));
          if (!isMatch) return it;
          const changed = it.targetFormat !== targetFormat;
          return {
            ...it,
            targetFormat,
            options: { ...makeDefaultOptions(targetFormat, it.sourceFormat) },
            paramsDirty: it.status === 'done' && changed ? true : it.paramsDirty,
            status: it.status === 'error' ? 'idle' : it.status,
            error: undefined,
          };
        });
      });
    },
    [capabilities, syncSameCategory]
  );

  const updateItemOptions = useCallback(
    (itemId: string, patch: Partial<ConversionOptions>) => {
      setItems((prev) => {
        const active = prev.find((i) => i.id === itemId);
        if (!active) return prev;
        return prev.map((it) => {
          const isMatch =
            it.id === itemId ||
            (syncSameCategory && it.targetFormat === active.targetFormat && it.category === active.category);
          if (!isMatch) return it;
          return {
            ...it,
            options: { ...it.options, ...patch },
            paramsDirty: it.status === 'done' ? true : it.paramsDirty,
          };
        });
      });
    },
    [syncSameCategory]
  );

  const applyRecipe = useCallback(
    (itemId: string, recipe: ConversionRecipe) => {
      soundEngine.playSnap();
      setItems((prev) => {
        const active = prev.find((i) => i.id === itemId);
        if (!active) return prev;
        return prev.map((it) => {
          const applicable =
            it.id === itemId ||
            (syncSameCategory && recipe.applicableCategories.includes(it.category));
          if (!applicable) return it;
          if (!capabilities?.conversionMap[it.sourceFormat]?.includes(recipe.targetFormat)) {
            return it;
          }
          return {
            ...it,
            targetFormat: recipe.targetFormat,
            options: { ...makeDefaultOptions(recipe.targetFormat, it.sourceFormat), ...recipe.options },
            paramsDirty: it.status === 'done' ? true : false,
            status: it.status === 'error' ? 'idle' : it.status,
            error: undefined,
          };
        });
      });
      showToast(`已应用配方：${recipe.nameZh}`, 'info');
    },
    [capabilities, syncSameCategory, showToast]
  );

  const applyUserPreset = useCallback(
    (
      preset: Pick<UserPreset, 'name' | 'targetFormat' | 'options' | 'sourceCategories' | 'namingTemplate'>,
      scope: 'item' | 'category',
      itemId?: string
    ) => {
      soundEngine.playSnap();
      let appliedCount = 0;
      setItems((prev) =>
        prev.map((it) => {
          const matchesTarget =
            scope === 'item'
              ? it.id === itemId
              : preset.sourceCategories.length === 0 || preset.sourceCategories.includes(it.category);
          if (!matchesTarget) return it;
          if (!capabilities?.conversionMap[it.sourceFormat]?.includes(preset.targetFormat)) {
            return it;
          }
          appliedCount++;
          const mergedOptions: ConversionOptions = {
            ...makeDefaultOptions(preset.targetFormat, it.sourceFormat),
            ...(preset.options || {}),
            ...(preset.namingTemplate ? { namingTemplate: preset.namingTemplate } : {}),
          };
          return {
            ...it,
            targetFormat: preset.targetFormat,
            options: mergedOptions,
            paramsDirty: it.status === 'done' ? true : false,
            status: it.status === 'error' ? 'idle' : it.status,
            error: undefined,
          };
        })
      );
      if (preset.namingTemplate && scope === 'category') {
        setNamingTemplate(preset.namingTemplate);
      }
      showToast(
        scope === 'category'
          ? `已将预设「${preset.name}」批量应用到同类文件`
          : `已应用预设「${preset.name}」`,
        'success'
      );
      return appliedCount;
    },
    [capabilities, showToast]
  );

  /** Stops the item's running or waiting conversion; without this the engine would carry on unseen. */
  const stopJob = useCallback((itemId: string) => {
    cancelledItemIdsRef.current.add(itemId);
    abortControllersRef.current.get(itemId)?.abort();
    abortControllersRef.current.delete(itemId);
    const jobId = activeJobIdsRef.current.get(itemId);
    activeJobIdsRef.current.delete(itemId);
    if (jobId) fetch(`/api/cancel/${encodeURIComponent(jobId)}`, { method: 'POST' }).catch(() => {});
  }, []);

  const removeItem = useCallback((itemId: string) => {
    soundEngine.playClick(420);
    stopJob(itemId);
    setItems((prev) => {
      const next = prev.filter((i) => i.id !== itemId);
      setSelectedId((cur) => (cur === itemId ? next[0]?.id ?? null : cur));
      return next;
    });
  }, [stopJob]);

  const moveItem = useCallback((itemId: string, direction: 'up' | 'down') => {
    soundEngine.playClick(540);
    setItems((prev) => {
      const idx = prev.findIndex((i) => i.id === itemId);
      if (idx === -1) return prev;
      const nextIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [moved] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, moved);
      return copy;
    });
  }, []);

  const clearQueue = useCallback(() => {
    soundEngine.playClick(380);
    items.forEach((it) => stopJob(it.id));
    setItems([]);
    setSelectedId(null);
  }, [items, stopJob]);

  const clearHistory = useCallback(() => {
    soundEngine.playClick(380);
    setHistory([]);
  }, []);

  const recordQuickConversions = useCallback(
    (files: QuickInspectFile[], results: ConversionResult[]) => {
      const now = Date.now();
      const newRecords: HistoryRecord[] = results.map((result, idx) => {
        const src = files[idx] || files[0];
        return {
          id: result.jobId,
          uploadId: src?.uploadId || result.jobId,
          originalName: src?.originalName || result.outputName,
          sourceFormat: src?.sourceFormat || 'txt',
          sourceCategory: src?.category || result.outputCategory,
          sourcePreviewUrl: src?.uploadId ? `/api/preview/upload/${src.uploadId}` : undefined,
          result,
          completedAt: now + idx,
        };
      });
      if (newRecords.length > 0) {
        setHistory((prev) => [...newRecords, ...prev].slice(0, 100));
      }
    },
    []
  );

  const cancelItem = useCallback(
    async (itemId: string) => {
      stopJob(itemId);
      soundEngine.playClick(380);
      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId && (it.status === 'converting' || it.status === 'queued')
            ? {
                ...it,
                status: 'idle',
                progress: 0,
                activeJobId: undefined,
                stageMessage: undefined,
                error: undefined,
              }
            : it
        )
      );
      showToast('已取消该转换任务', 'info');
    },
    [showToast, stopJob]
  );

  const convertSingleItem = useCallback(
    async (item: UploadedFileItem, batchSeq = 1): Promise<'done' | 'failed' | 'cancelled'> => {
      cancelledItemIdsRef.current.delete(item.id); // left over from an earlier run
      const jobId = `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const controller = new AbortController();
      abortControllersRef.current.set(item.id, controller);
      activeJobIdsRef.current.set(item.id, jobId);

      setItems((prev) =>
        prev.map((it) =>
          it.id === item.id
            ? {
                ...it,
                status: 'converting',
                progress: 8,
                activeJobId: jobId,
                paramsDirty: false,
                stageMessage: '正在接入本地引擎...',
                error: undefined,
              }
            : it
        )
      );

      const sse = new EventSource(`/api/progress/${encodeURIComponent(jobId)}`);
      sse.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          setItems((prev) =>
            prev.map((it) =>
              it.id === item.id
                ? {
                    ...it,
                    progress: typeof data.progress === 'number' ? data.progress : it.progress,
                    stageMessage: data.stageMessage || it.stageMessage,
                  }
                : it
            )
          );
          if (data.status === 'done' || data.status === 'error') sse.close();
        } catch {
          // ignore
        }
      };
      sse.onerror = () => sse.close();

      try {
        const isPdfToolbox = item.sourceFormat === 'pdf' && item.targetFormat === 'pdf';
        const isPdfSplit = isPdfToolbox && item.options.pdfOperation === 'split';
        const effectiveTemplate = item.options.namingTemplate?.trim() || namingTemplate;
        const endpoint = isPdfToolbox
          ? isPdfSplit
            ? '/api/pdf/split'
            : '/api/pdf/compress'
          : '/api/convert';
        const payload = isPdfToolbox
          ? isPdfSplit
            ? {
                uploadId: item.id,
                pageRange: item.options.pdfPageRange,
                splitMode: item.options.pdfSplitMode || 'extract',
                namingTemplate: effectiveTemplate,
                batchSeq,
                jobId,
                outputMode,
                customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
              }
            : {
                uploadId: item.id,
                preset: item.options.pdfCompressPreset || 'balanced',
                dpi: item.options.pdfCompressDpi,
                quality: item.options.pdfCompressQuality,
                grayscale: item.options.pdfCompressGrayscale,
                rasterize: item.options.pdfCompressRasterize,
                namingTemplate: effectiveTemplate,
                batchSeq,
                jobId,
                outputMode,
                customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
              }
          : {
              uploadId: item.id,
              targetFormat: item.targetFormat,
              options: item.options,
              namingTemplate: effectiveTemplate,
              batchSeq,
              jobId,
              outputMode,
              customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
            };

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        sse.close();
        abortControllersRef.current.delete(item.id);
        activeJobIdsRef.current.delete(item.id);
        if (res.status === 499 || data.cancelled) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === item.id
                ? { ...it, status: 'idle', progress: 0, activeJobId: undefined, stageMessage: undefined, error: undefined }
                : it
            )
          );
          return 'cancelled';
        }
        if (!res.ok) throw new Error(data.error || '转换失败');

        const result: ConversionResult = data.result;
        setItems((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? {
                  ...it,
                  status: 'done',
                  progress: 100,
                  activeJobId: undefined,
                  paramsDirty: false,
                  stageMessage: `完成 · ${result.durationMs} ms`,
                  engineUsed: result.engineUsed,
                  result,
                }
              : it
          )
        );
        setHistory((prev) =>
          [
            {
              id: result.jobId,
              uploadId: item.id,
              originalName: item.originalName,
              sourceFormat: item.sourceFormat,
              sourceCategory: item.category,
              sourcePreviewUrl: item.previewUrl,
              sourceTextSnippet: item.textSnippet,
              sourceMetadata: item.metadata,
              chainFrom: item.chainFrom,
              result,
              completedAt: Date.now(),
            },
            ...prev,
          ].slice(0, 100)
        );
        return 'done';
      } catch (err) {
        sse.close();
        abortControllersRef.current.delete(item.id);
        activeJobIdsRef.current.delete(item.id);
        const wasCancelled =
          cancelledItemIdsRef.current.has(item.id) ||
          (err instanceof DOMException && err.name === 'AbortError');
        cancelledItemIdsRef.current.delete(item.id);
        if (wasCancelled) {
          setItems((prev) =>
            prev.map((it) =>
              it.id === item.id
                ? { ...it, status: 'idle', progress: 0, activeJobId: undefined, stageMessage: undefined, error: undefined }
                : it
            )
          );
          return 'cancelled';
        }
        const msg = err instanceof Error ? err.message : '转换发生未知错误';
        setItems((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? { ...it, status: 'error', progress: 0, activeJobId: undefined, error: msg, stageMessage: '失败' }
              : it
          )
        );
        return 'failed';
      }
    },
    [customOutputDir, namingTemplate, outputMode]
  );

  /** Three at a time. Items that are cancelled or removed before their turn are left out. */
  const convertQueue = useCallback(
    async (targets: UploadedFileItem[]) => {
      targets.forEach((item) => cancelledItemIdsRef.current.delete(item.id));
      const queue = targets.map((item, idx) => ({ item, seq: idx + 1 }));
      const count = { done: 0, failed: 0, cancelled: 0 };
      const worker = async () => {
        for (let next = queue.shift(); next; next = queue.shift()) {
          const stopped = cancelledItemIdsRef.current.delete(next.item.id);
          count[stopped ? 'cancelled' : await convertSingleItem(next.item, next.seq)]++;
        }
      };
      await Promise.all(Array.from({ length: 3 }, worker));
      return count;
    },
    [convertSingleItem]
  );

  const convertAllPending = useCallback(async () => {
    const targets = items.filter((it) => it.status === 'idle' || it.status === 'error' || it.paramsDirty);
    if (targets.length === 0) return;

    soundEngine.playClick(540);
    setItems((prev) =>
      prev.map((it) =>
        it.status === 'idle' || it.status === 'error' || it.paramsDirty
          ? { ...it, status: 'queued', progress: 0, stageMessage: '排队中...' }
          : it
      )
    );

    const { done, failed } = await convertQueue(targets);
    if (failed > 0) {
      soundEngine.playClick(340);
      showToast(done > 0 ? `部分完成：${done} 个成功，${failed} 个失败` : '文件转换失败，请检查错误详情', 'error');
    } else if (done > 0) {
      soundEngine.playComplete();
      const allVirtual = targets.every((t) => !t.nativePath);
      const destNote =
        outputMode === 'custom' && customOutputDir
          ? customOutputDir.split(/[\\/]/).pop() || '指定目录'
          : outputMode === 'source' && !allVirtual
            ? '源文件同目录'
            : defaultOutputDir.split(/[\\/]/).pop() || 'Morpho Output';
      showToast(`转换完成：${done} 个文件已保存至 ${destNote}`, 'success');
    }
  }, [items, convertQueue, showToast, outputMode, customOutputDir, defaultOutputDir]);

  const reconvertAll = useCallback(async () => {
    if (items.length === 0) return;
    soundEngine.playClick(540);
    const { done, failed } = await convertQueue(items);
    if (failed > 0) showToast(`重新转换：${done} 个已更新，${failed} 个失败`, 'error');
    else if (done > 0) {
      soundEngine.playComplete();
      showToast(`重新转换完成：${done} 个文件已更新`, 'success');
    }
  }, [items, convertQueue, showToast]);

  const reconvertWithChanges = useCallback(
    async (
      itemId: string,
      patch: Partial<ConversionOptions>,
      newTargetFormat?: string
    ) => {
      const targetItem = items.find((i) => i.id === itemId);
      if (!targetItem) return;
      const merged: UploadedFileItem = {
        ...targetItem,
        targetFormat: newTargetFormat ?? targetItem.targetFormat,
        options: { ...targetItem.options, ...patch },
      };
      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? { ...it, targetFormat: merged.targetFormat, options: merged.options }
            : it
        )
      );
      await convertSingleItem(merged);
    },
    [items, convertSingleItem]
  );

  const runBakeOff = useCallback(
    async (item: UploadedFileItem, codecs: string[]): Promise<BakeOffEntry[]> => {
      return Promise.all(
        codecs.map(async (fmt): Promise<BakeOffEntry> => {
          try {
            const res = await fetch('/api/convert', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                uploadId: item.id,
                targetFormat: fmt,
                options: { ...makeDefaultOptions(fmt), ...item.options },
                outputMode,
                customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
              }),
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || '转换失败');
            return { targetFormat: fmt, status: 'done', result: data.result };
          } catch (err) {
            return {
              targetFormat: fmt,
              status: 'error',
              error: err instanceof Error ? err.message : '失败',
            };
          }
        })
      );
    },
    [customOutputDir, outputMode]
  );

  const applyBakeOffWinner = useCallback(
    (itemId: string, result: ConversionResult) => {
      soundEngine.playComplete();
      setItems((prev) =>
        prev.map((it) =>
          it.id === itemId
            ? {
                ...it,
                targetFormat: result.outputFormat,
                status: 'done',
                progress: 100,
                paramsDirty: false,
                engineUsed: result.engineUsed,
                stageMessage: `竞速胜出 · ${result.durationMs} ms`,
                result,
              }
            : it
        )
      );
      const item = items.find((i) => i.id === itemId);
      if (item) {
        setHistory((prev) => [
          {
            id: result.jobId,
            uploadId: item.id,
            originalName: item.originalName,
            sourceFormat: item.sourceFormat,
            sourceCategory: item.category,
            sourcePreviewUrl: item.previewUrl,
            sourceTextSnippet: item.textSnippet,
            sourceMetadata: item.metadata,
            chainFrom: item.chainFrom,
            result,
            completedAt: Date.now(),
          },
          ...prev,
        ]);
      }
      showToast(`已采用 ${result.outputFormat.toUpperCase()} 方案`, 'success');
    },
    [items, showToast]
  );

  const saveOrDownloadResult = useCallback(
    async (result: ConversionResult) => {
      if (window.morphoDesktop) {
        const dest = await window.morphoDesktop.saveAs(result.jobId, result.outputName);
        if (dest) {
          soundEngine.playSnap();
          showToast(`已另存至 ${dest}`, 'success');
        }
        return;
      }
      const a = document.createElement('a');
      a.href = result.downloadUrl;
      a.download = result.outputName;
      a.click();
    },
    [showToast]
  );

  const revealOutput = useCallback(
    async (result: ConversionResult) => {
      if (window.morphoDesktop && result.savedPath) {
        const ok = await window.morphoDesktop.revealInFolder(result.savedPath);
        if (ok) return;
      }
      await saveOrDownloadResult(result);
    },
    [saveOrDownloadResult]
  );

  const openOutputDirectory = useCallback(async () => {
    const target = outputMode === 'custom' && customOutputDir ? customOutputDir : defaultOutputDir;
    if (window.morphoDesktop && target) {
      const opened = await window.morphoDesktop.openPath(target);
      if (!opened) showToast(`无法打开文件夹，可能已被移动或删除：${target}`, 'error');
    }
  }, [customOutputDir, defaultOutputDir, outputMode, showToast]);

  const downloadBatchZip = useCallback(
    async (jobIds?: string[]) => {
      const ids =
        jobIds ??
        items.filter((i) => i.status === 'done' && i.result?.jobId).map((i) => i.result!.jobId);
      if (ids.length === 0) return;
      try {
        const res = await fetch('/api/download-batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jobIds: ids }),
        });
        if (!res.ok) throw new Error('批量打包失败');
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `morpho-batch-${ids.length}-files.zip`;
        a.click();
        URL.revokeObjectURL(url);
        soundEngine.playSnap();
      } catch (err) {
        showToast(err instanceof Error ? err.message : '打包失败', 'error');
      }
    },
    [items, showToast]
  );

  const mergePdfItems = useCallback(
    async (itemIds: string[], outputName?: string): Promise<HistoryRecord | null> => {
      const targetItems = itemIds
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is UploadedFileItem => Boolean(i && i.sourceFormat === 'pdf'));
      if (targetItems.length < 2) {
        showToast('请至少选择 2 份 PDF 文件进行合并', 'error');
        return null;
      }

      setPdfToolboxBusy('merge');
      soundEngine.playClick(560);
      try {
        const res = await fetch('/api/pdf/merge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadIds: targetItems.map((i) => i.id),
            outputName,
            outputMode,
            customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'PDF 合并失败');
        const result: ConversionResult = data.result;

        const record: HistoryRecord = {
          id: result.jobId,
          uploadId: targetItems[0].id,
          originalName: `${targetItems.length} 份 PDF 合并 (${targetItems[0].originalName})`,
          sourceFormat: 'pdf',
          sourceCategory: 'document',
          sourcePreviewUrl: targetItems[0].previewUrl,
          sourceMetadata: {
            pages: targetItems.reduce((sum, it) => sum + (it.metadata?.pages || 0), 0) || result.metadata?.pages,
            format: 'PDF',
          },
          result,
          completedAt: Date.now(),
        };
        setHistory((prev) => [record, ...prev].slice(0, 100));
        soundEngine.playComplete();
        const pagesNote = result.metadata?.pages ? `，共 ${result.metadata.pages} 页` : '';
        showToast(`已合并 ${targetItems.length} 份 PDF${pagesNote}`, 'success');
        return record;
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'PDF 合并失败', 'error');
        return null;
      } finally {
        setPdfToolboxBusy(null);
      }
    },
    [customOutputDir, items, outputMode, showToast]
  );

  const combineImagesToPdf = useCallback(
    async (
      itemIds: string[],
      opts?: {
        pageSize?: PdfImagePageSize;
        quality?: number;
        imageEncoding?: PdfImageEncoding;
        outputName?: string;
      }
    ): Promise<HistoryRecord | null> => {
      const targetItems = itemIds
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is UploadedFileItem => Boolean(i && i.category === 'image'));
      if (targetItems.length < 1) {
        showToast('请至少选择 1 张图片以生成多页 PDF', 'error');
        return null;
      }

      setPdfToolboxBusy('images-to-pdf');
      soundEngine.playClick(560);
      try {
        const res = await fetch('/api/pdf/images-to-pdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            uploadIds: targetItems.map((i) => i.id),
            pageSize: opts?.pageSize || 'original',
            quality: opts?.quality ?? 88,
            imageEncoding: opts?.imageEncoding || 'auto',
            outputName: opts?.outputName,
            outputMode,
            customOutputDir: outputMode === 'custom' ? customOutputDir : undefined,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '多图合 PDF 失败');
        const result: ConversionResult = data.result;

        const record: HistoryRecord = {
          id: result.jobId,
          uploadId: targetItems[0].id,
          originalName: `${targetItems.length} 张图片合成 PDF (${targetItems[0].originalName})`,
          sourceFormat: targetItems[0].sourceFormat,
          sourceCategory: 'image',
          sourcePreviewUrl: targetItems[0].previewUrl,
          sourceMetadata: targetItems[0].metadata,
          result,
          completedAt: Date.now(),
        };
        setHistory((prev) => [record, ...prev].slice(0, 100));
        soundEngine.playComplete();
        showToast(`已将 ${targetItems.length} 张图片合成为 ${result.metadata?.pages || targetItems.length} 页 PDF`, 'success');
        return record;
      } catch (err) {
        showToast(err instanceof Error ? err.message : '多图合 PDF 失败', 'error');
        return null;
      } finally {
        setPdfToolboxBusy(null);
      }
    },
    [customOutputDir, items, outputMode, showToast]
  );

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );

  return {
    capabilities,
    loadingCaps,
    items,
    selectedItem,
    selectedId,
    setSelectedId,
    syncSameCategory,
    setSyncSameCategory,
    history,
    uploading,
    pdfToolboxBusy,
    toast,
    showToast,
    dismissToast,
    preferredTargetOverride,
    setPreferredTargetOverride,
    outputMode,
    setOutputMode,
    customOutputDir,
    defaultOutputDir,
    namingTemplate,
    setNamingTemplate,
    pickOutputFolder,
    openOutputDirectory,
    pickNativeFiles,
    registerNativePaths,
    uploadFiles,
    uploadRawText,
    loadSample,
    loadBatchDemo,
    chainOutputToInput,
    setTargetFormatForItem,
    updateItemOptions,
    applyRecipe,
    applyUserPreset,
    removeItem,
    moveItem,
    clearQueue,
    clearHistory,
    refreshCapabilities,
    recordQuickConversions,
    cancelItem,
    convertSingleItem,
    convertAllPending,
    reconvertAll,
    reconvertWithChanges,
    runBakeOff,
    applyBakeOffWinner,
    saveOrDownloadResult,
    revealOutput,
    downloadBatchZip,
    mergePdfItems,
    combineImagesToPdf,
  };
}

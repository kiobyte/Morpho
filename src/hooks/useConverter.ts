import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ConversionOptions,
  ConversionResult,
  EngineCapabilities,
  InstallableTool,
  PdfImageEncoding,
  PdfImagePageSize,
  QuickInspectFile,
  UploadedFileItem,
  UserPreset,
} from '../../shared/types';
import { remuxOptions, type MediaMergeOptions } from '../../shared/mediaLimits';
import { DEFAULT_NAMING_TEMPLATE } from '../../shared/namingTemplate';
import type { SkippedFile } from '../../shared/skippedFiles';
import { plural, said, tr } from '../i18n/lang';
import { askCapabilities } from '../utils/capabilities';
import { readFiles, type List, type Picked } from '../utils/readFiles';
import { reasonOf } from '../utils/reason';
import { runJob } from '../utils/live';
import { useHistory, type HistoryRecord } from './useHistory';
import { soundEngine } from '../utils/soundEngine';

export interface ToastMessage {
  message: string;
  tone: 'info' | 'success' | 'error';
  /** What can still be done about it. */
  action?: { label: string; run: () => void };
}

export { compactHistory, isRecord, type HistoryRecord } from './useHistory';

const PREFS_STORAGE_KEY = 'mutabo-prefs-v1';

function loadPersistedPrefs(): { outputMode: OutputMode; customOutputDir: string; namingTemplate: string; error?: string } {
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
  } catch (error) {
    const detail = error instanceof SyntaxError ? tr('设置格式损坏', 'Invalid settings data') : reasonOf(error, String(error));
    return {
      outputMode: 'source', customOutputDir: '', namingTemplate: DEFAULT_NAMING_TEMPLATE,
      error: tr(`无法读取保存位置和命名设置，请在转换前核对。${detail}`, `Could not load the save location and naming settings. Check them before converting. ${detail}`),
    };
  }
}

export type OutputMode = 'source' | 'default' | 'custom';

export function makeDefaultOptions(targetFormat: string, sourceFormat?: string): ConversionOptions {
  if (sourceFormat === 'pdf' && targetFormat === 'pdf') {
    return {
      pdfOperation: 'compress',
      pdfCompressPreset: 'balanced',
      pdfCompressDpi: 144,
      pdfCompressQuality: 72,
      pdfCompressGrayscale: false,
      pdfSplitMode: 'burst',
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

/** What is done to the content, whatever format it ends up in. */
const EDITS: Array<keyof ConversionOptions> = [
  'width', 'height', 'resizePercent', 'fit', 'rotate', 'flip', 'flop', 'grayscale', 'sharpen', 'stripMetadata',
  'cropAspect', 'cropCustomRatio', 'cropGravity',
  'watermarkText', 'watermarkPosition', 'watermarkOpacity', 'watermarkSize', 'watermarkColor',
  'resolution', 'fps', 'muteAudio', 'volume', 'trimStart', 'trimEnd', 'normalizeAudio', 'tempo', 'targetSizeKB', 'namingTemplate',
];

const sameOptions = (a: ConversionOptions, b: ConversionOptions): boolean => {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof ConversionOptions>;
  return [...keys].every((key) => JSON.stringify(a[key]) === JSON.stringify(b[key]));
};

/** The file on its way to another format. What had been set for that one comes back, and edits go along to formats of the same kind. */
export function withTarget(item: UploadedFileItem, targetFormat: string, categoryOf: (format: string) => string | undefined): UploadedFileItem {
  if (item.targetFormat === targetFormat) return item;
  const options: ConversionOptions = { ...(item.otherOptions?.[targetFormat] ?? makeDefaultOptions(targetFormat, item.sourceFormat)) };
  const before = makeDefaultOptions(item.targetFormat, item.sourceFormat);
  if (categoryOf(item.targetFormat) === categoryOf(targetFormat)) {
    for (const key of EDITS) if (item.options[key] !== before[key]) Object.assign(options, { [key]: item.options[key] });
    // Set earlier for this format: the video stays as it is, so nothing can be done to its picture
    if (options.remuxCopy) Object.assign(options, remuxOptions(true));
  }
  return {
    ...item,
    targetFormat,
    options,
    otherOptions: { ...item.otherOptions, [item.targetFormat]: item.options },
    paramsDirty: item.status === 'done' || item.paramsDirty,
    status: item.status === 'error' ? 'idle' : item.status,
    error: undefined,
  };
}

/** For how long emptying the list can be taken back. */
const UNDO_MS = 9000;

/** The list as it was before it was emptied, ahead of what has come since. What was running then waits to be started again. */
export const refilled = (before: UploadedFileItem[], since: UploadedFileItem[]): UploadedFileItem[] => [
  ...before.map((it): UploadedFileItem =>
    it.status === 'converting' || it.status === 'queued' || it.unlocking
      ? { ...it, status: it.unlocking ? it.status : 'idle', unlocking: false, progress: 0, activeJobId: undefined, stageMessage: undefined }
      : it
  ),
  ...since,
];

/** Files of the same kind that can become what this one becomes, itself among them. */
export function similarTo(item: UploadedFileItem, items: UploadedFileItem[], capabilities: EngineCapabilities | null): UploadedFileItem[] {
  return items.filter((i) => i.id === item.id || (i.category === item.category && capabilities?.conversionMap[i.sourceFormat]?.includes(item.targetFormat)));
}

/** Whether the file would be converted in another way than this one. */
export const differs = (item: UploadedFileItem, from: UploadedFileItem): boolean =>
  item.targetFormat !== from.targetFormat || !sameOptions(item.options, from.options);

/** Waits for its password. A checksum is that of the file as it is, and needs none. */
export const isLocked = (item: UploadedFileItem): boolean => Boolean(item.locked) && item.targetFormat !== 'hash';

/** Can be converted now. */
export const isPending = (item: UploadedFileItem): boolean => (item.status === 'idle' || item.status === 'error' || Boolean(item.paramsDirty)) && !isLocked(item);

export type Converter = ReturnType<typeof useConverter>;

export function useConverter() {
  const initialPrefs = useMemo(() => loadPersistedPrefs(), []);
  const [capabilities, setCapabilities] = useState<EngineCapabilities | null>(null);
  const [loadingCaps, setLoadingCaps] = useState(true);
  const [items, setItems] = useState<UploadedFileItem[]>([]);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const { addHistory, ...historyState } = useHistory();
  const { history } = historyState;
  // Counted, because a second selection can be read while a long one still is
  const [readings, setReadings] = useState(0);
  const uploading = readings > 0;
  const setUploading = useCallback((on: boolean) => setReadings((n) => n + (on ? 1 : -1)), []);
  const [convertOnceRead, setConvertOnceRead] = useState(false);
  const [pdfToolboxBusy, setPdfToolboxBusy] = useState<'merge' | 'images-to-pdf' | 'media' | null>(null);
  /** How far the merging of videos or sound is, in percent. */
  const [mergeProgress, setMergeProgress] = useState(0);
  const mergeRef = useRef<{ jobId: string; controller: AbortController; itemIds: string[] } | null>(null);
  const [preferredTargetOverride, setPreferredTargetOverride] = useState<string | null>(null);
  const [outputMode, setOutputMode] = useState<OutputMode>(initialPrefs.outputMode);
  const [customOutputDir, setCustomOutputDir] = useState<string>(initialPrefs.customOutputDir);
  const [namingTemplate, setNamingTemplate] = useState<string>(initialPrefs.namingTemplate);
  const [defaultOutputDir, setDefaultOutputDir] = useState<string>('');
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  /** Files of which a password is being tried. */
  const unlockingRef = useRef<Map<string, AbortController>>(new Map());
  const activeJobIdsRef = useRef<Map<string, string>>(new Map());
  const batchSeqRef = useRef<Map<string, number>>(new Map());
  const cancelledItemIdsRef = useRef<Set<string>>(new Set());
  /** The list that new files go to, and before it those that came back. */
  const listsRef = useRef<List[]>([{ gone: false }]);
  /** Brings back the list that was emptied last. */
  const undoRef = useRef<{ run: () => void; until: number } | null>(null);
  /** Whether the page goes along with the files as they are converted, and which one it is at. Picking another one ends that. */
  const followRef = useRef<{ on: boolean; id: string | null }>({ on: false, id: null });

  const showToast = useCallback((message: string, tone: ToastMessage['tone'] = 'info', action?: ToastMessage['action']) => {
    setToast({ message: tone === 'error' ? said(message) : message, tone, action });
  }, []);

  const dismissToast = useCallback(() => setToast(null), []);

  const [prefsError, setPrefsError] = useState(initialPrefs.error);
  const previousPrefs = useRef(initialPrefs);
  useEffect(() => {
    const previous = previousPrefs.current;
    if (outputMode === previous.outputMode && customOutputDir === previous.customOutputDir && namingTemplate === previous.namingTemplate) return;
    const next = { outputMode, customOutputDir, namingTemplate };
    previousPrefs.current = next;
    try {
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(next));
      setPrefsError(undefined);
    } catch (error) {
      const detail = reasonOf(error, String(error));
      setPrefsError(tr(`保存位置和命名设置仅本次生效。${detail}`, `Save location and naming settings apply to this session only. ${detail}`));
    }
  }, [outputMode, customOutputDir, namingTemplate]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), toast.action ? UNDO_MS : toast.tone === 'error' ? 7000 : 4000);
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

  /** Shows the page at once, and fills in the programs on this computer as they are found. */
  const loadCapabilities = useCallback(async () => {
    try {
      await askCapabilities((news) => {
        setCapabilities((prev) => ({ ...prev, ...news }) as EngineCapabilities);
        setLoadingCaps(false);
      });
    } catch {
      setLoadingCaps(false);
    }
  }, []);

  useEffect(() => {
    void loadCapabilities();

    window.mutaboDesktop?.getInfo().then((info) => {
      if (info.defaultOutputDir) setDefaultOutputDir(info.defaultOutputDir);
    });
  }, [loadCapabilities]);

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

  const reportSkipped = useCallback(
    (count: number, skipped: SkippedFile[]) => {
      if (skipped.length === 0) return; // the files appear in the list
      const [first] = skipped;
      const more = skipped.length > 1 ? tr(` 等 ${skipped.length} 个文件`, ` and ${skipped.length - 1} more`) : '';
      showToast(
        tr(`加入了 ${count} 个文件，跳过 ${first.name}${more}：${first.reason}`, `Added ${plural(count, 'file')}. Skipped ${first.name}${more}: ${said(first.reason)}`),
        'info'
      );
    },
    [showToast]
  );

  /** New files go to the end of the list and the first of them is shown, unless they are `more` of a selection. */
  const addItems = useCallback((added: UploadedFileItem[], more = false) => {
    if (added.length === 0) return;
    setItems((prev) => [...prev, ...added]);
    if (more) return;
    setSelectedId(added[0].id);
    soundEngine.playSnap();
  }, []);

  const addFiles = useCallback(
    async (picked: Picked, explicitTarget?: string, more = false) => {
      setUploading(true);
      let list: List | undefined;
      try {
        const { files, skipped, rest } = await readFiles(
          picked,
          (batch) => {
            addItems(batch.map((f) => hydrateUploaded(f, explicitTarget)), more);
            more = true;
          },
          () => (list = listsRef.current[listsRef.current.length - 1])
        );
        if (rest) (list!.unread ??= []).push({ picked: rest, target: explicitTarget });
        reportSkipped(files.length, skipped);
      } catch (err) {
        showToast(reasonOf(err, tr('没能读取文件', 'Could not read the files')), 'error');
      } finally {
        setUploading(false);
      }
    },
    [addItems, hydrateUploaded, reportSkipped, setUploading, showToast]
  );

  /** What is done to several files at once waits until a long selection is in the list as a whole. */
  const stillReading = useCallback(() => {
    if (uploading) showToast(tr('还有文件在读取，全部进了列表再试', 'Some files are still being read. Try again when they are all in the list'));
    return uploading;
  }, [showToast, uploading]);

  const pickOutputFolder = useCallback(async () => {
    if (!window.mutaboDesktop) return;
    const folder = await window.mutaboDesktop.openFolder();
    if (folder) {
      setCustomOutputDir(folder);
      setOutputMode('custom');
      soundEngine.playSnap();
      showToast(tr(`以后保存到 ${folder}`, `Files will be saved to ${folder}`), 'info');
    }
  }, [showToast]);

  /** Only reuse a password for the additional files the user selected. What went wrong is noted with the file. */
  const unlock = useCallback(
    async (itemId: string, password: string, selected: readonly string[] = []): Promise<{ open: boolean; needs?: InstallableTool }> => {
      if (unlockingRef.current.has(itemId)) return { open: false };
      const controller = new AbortController();
      unlockingRef.current.set(itemId, controller);
      const note = (patch: Partial<UploadedFileItem>) => setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, ...patch } : it)));
      note({ unlocking: true, error: undefined });
      const requested = new Set(selected);
      const others = itemsRef.current.filter((it) => requested.has(it.id) && it.locked && it.id !== itemId).map((it) => it.id);
      try {
        const res = await fetch('/api/unlock', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId: itemId, others, password }),
          signal: controller.signal,
        });
        const data = await res.json();
        if (!res.ok) {
          if (!data.needs) note({ error: data.error });
          return { open: false, needs: data.needs };
        }
        const opened = new Map((data.files as UploadedFileItem[]).map((f) => [f.id, f]));
        if (!opened.has(itemId)) {
          note({ error: tr('密码不对，再试一次', 'That is not the password. Try again') });
          return { open: false };
        }
        const failures = new Map<string, string>((data.failures ?? []).map((f: { id: string; error: string }) => [f.id, f.error] as const));
        setItems((prev) =>
          prev.map((it) => {
            const problem = failures.get(it.id);
            if (problem) return { ...it, error: problem };
            const now = opened.get(it.id);
            return now ? { ...it, sensitive: true, locked: false, inspectionError: undefined, previewUrl: now.previewUrl, metadata: now.metadata, error: undefined, status: it.status === 'error' ? 'idle' : it.status } : it;
          })
        );
        soundEngine.playSnap();
        if (failures.size) showToast(tr(`另有 ${failures.size} 个文件仍被锁定，请逐个检查`, `${plural(failures.size, 'file')} still locked. Check each file for details.`), 'error');
        else if (opened.size > 1) showToast(tr(`这个密码也打开了另外 ${opened.size - 1} 个文件`, `The password opened ${plural(opened.size - 1, 'other file')} too`), 'success');
        return { open: !controller.signal.aborted };
      } catch (err) {
        if (!controller.signal.aborted) note({ error: reasonOf(err, tr('打不开这个文件', 'This file cannot be opened')) });
        return { open: false };
      } finally {
        unlockingRef.current.delete(itemId);
        note({ unlocking: false });
      }
    },
    [showToast]
  );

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
        if (!res.ok) throw new Error(data.error || tr('装载失败', 'Could not add the files'));
        const item = hydrateUploaded(data.file);
        addItems([item]);
        return item;
      } catch (err) {
        showToast(reasonOf(err, tr('文本装载失败', 'Could not add the text')), 'error');
        return null;
      } finally {
        setUploading(false);
      }
    },
    [addItems, hydrateUploaded, setUploading, showToast]
  );

  const loadSample = useCallback(
    async (sampleId: string, explicitTarget?: string) => {
      setUploading(true);
      try {
        const res = await fetch(`/api/sample/${encodeURIComponent(sampleId)}`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || tr('示例没有载入', 'Could not load the sample'));
        const item = hydrateUploaded(data.file, explicitTarget);
        addItems([item]);
      } catch (err) {
        showToast(reasonOf(err, tr('示例没有载入', 'Could not load the sample')), 'error');
      } finally {
        setUploading(false);
      }
    },
    [addItems, hydrateUploaded, setUploading, showToast]
  );

  const chainOutputToInput = useCallback(
    async (jobId: string, savedPath?: string, sensitive?: boolean) => {
      setUploading(true);
      try {
        const parentItem = items.find((i) => i.result?.jobId === jobId);
        const parentHist = history.find((h) => h.result.jobId === jobId);
        // A merge or pipeline may only be in the inspector, e.g. while history is paused.
        const protectedSource = sensitive || parentItem?.result?.sensitive || parentHist?.result.sensitive;
        const parentStage = parentItem?.chainFrom?.stage ?? parentHist?.chainFrom?.stage ?? 1;
        const parentName = parentItem?.originalName ?? parentHist?.originalName ?? 'output';
        const parentFormat = parentItem?.sourceFormat ?? parentHist?.sourceFormat ?? '';

        // The saved file knows its folder, which is where the next result may have to go. It can have been moved since
        const saved =
          savedPath &&
          (await fetch('/api/register-paths', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ paths: [savedPath], sourceJobId: jobId, sensitive: protectedSource }),
          }));
        const res = saved && saved.ok ? saved : await fetch(`/api/chain/${encodeURIComponent(jobId)}`, { method: 'POST' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || tr('没能继续转换', 'Could not pick up the result'));
        const item = hydrateUploaded(data.file ?? data.files[0], undefined, {
          parentName,
          parentFormat,
          stage: parentStage + 1,
        });
        item.sensitive = protectedSource || item.sensitive;
        addItems([item]);
      } catch (err) {
        showToast(reasonOf(err, tr('没能继续转换', 'Could not pick up the result')), 'error');
      } finally {
        setUploading(false);
      }
    },
    [addItems, history, hydrateUploaded, items, setUploading, showToast]
  );

  const categoryOf = useCallback((format: string) => capabilities?.formats.find((f) => f.id === format)?.category, [capabilities]);

  /** `scope: 'category'` changes every file of the same kind that can become this format. */
  const setTargetFormatForItem = useCallback(
    (itemId: string, targetFormat: string, scope: 'item' | 'category' = 'item') => {
      setItems((prev) => {
        const active = prev.find((i) => i.id === itemId);
        if (!active) return prev;
        return prev.map((it) => {
          const included =
            it.id === itemId ||
            (scope === 'category' &&
              it.category === active.category &&
              capabilities?.conversionMap[it.sourceFormat]?.includes(targetFormat));
          return included ? withTarget(it, targetFormat, categoryOf) : it;
        });
      });
    },
    [capabilities, categoryOf]
  );

  const updateItemOptions = useCallback((itemId: string, patch: Partial<ConversionOptions>) => {
    setItems((prev) =>
      prev.map((it) =>
        it.id === itemId
          ? { ...it, options: { ...it.options, ...patch }, paramsDirty: it.status === 'done' || it.paramsDirty }
          : it
      )
    );
  }, []);

  /** Turns every file of the same kind into the format of this one, with its settings. */
  const copyToSimilar = useCallback((itemId: string) => {
    if (stillReading()) return;
    soundEngine.playSnap();
    setItems((prev) => {
      const active = prev.find((i) => i.id === itemId);
      if (!active) return prev;
      const similar = new Set(similarTo(active, prev, capabilities).filter((i) => differs(i, active)));
      return prev.map((it) =>
        similar.has(it)
          ? { ...withTarget(it, active.targetFormat, categoryOf), options: { ...active.options }, paramsDirty: it.status === 'done' || it.paramsDirty }
          : it
      );
    });
  }, [capabilities, categoryOf, stillReading]);

  const applyUserPreset = useCallback(
    (
      preset: Pick<UserPreset, 'name' | 'targetFormat' | 'options' | 'sourceCategories' | 'namingTemplate'>,
      scope: 'item' | 'category',
      itemId?: string
    ) => {
      if (scope === 'category' && stillReading()) return;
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
      if (scope === 'category') {
        showToast(tr(`「${preset.name}」已用于同类文件`, `Applied "${preset.name}" to all files of this kind`), 'success');
      }
      return appliedCount;
    },
    [capabilities, showToast, stillReading]
  );

  /** Stops the item's running or waiting conversion; without this the engine would carry on unseen. */
  const stopJob = useCallback((itemId: string) => {
    cancelledItemIdsRef.current.add(itemId);
    abortControllersRef.current.get(itemId)?.abort();
    abortControllersRef.current.delete(itemId);
    unlockingRef.current.get(itemId)?.abort();
    const jobId = activeJobIdsRef.current.get(itemId);
    activeJobIdsRef.current.delete(itemId);
    if (jobId) fetch(`/api/cancel/${encodeURIComponent(jobId)}`, { method: 'POST' }).catch(() => {});
  }, []);

  const stopMerging = useCallback(() => {
    const running = mergeRef.current;
    if (!running || running.controller.signal.aborted) return;
    soundEngine.playClick(560);
    running.controller.abort();
    fetch(`/api/cancel/${encodeURIComponent(running.jobId)}`, { method: 'POST' }).catch(() => {});
  }, []);

  const removeItem = useCallback((itemId: string) => {
    soundEngine.playClick(420);
    stopJob(itemId);
    if (mergeRef.current?.itemIds.includes(itemId)) stopMerging();
    batchSeqRef.current.delete(itemId);
    setItems((prev) => {
      const next = prev.filter((i) => i.id !== itemId);
      setSelectedId((cur) => (cur === itemId ? next[0]?.id ?? null : cur));
      return next;
    });
  }, [stopJob, stopMerging]);

  const reorderItems = useCallback((ids: string[]) => {
    setItems((prev) => {
      const byId = new Map(prev.map((it) => [it.id, it]));
      const ordered = ids.map((id) => byId.get(id)).filter((it): it is UploadedFileItem => Boolean(it));
      return ordered.length === prev.length ? ordered : prev;
    });
  }, []);

  /** Brings the emptied list back, once. Another message in its place does not take that away. */
  const takeBack = useCallback((): boolean => {
    const undo = undoRef.current;
    undoRef.current = null;
    if (!undo || Date.now() > undo.until) return false;
    undo.run();
    return true;
  }, []);

  /** Makes room for the next files. */
  const startOver = useCallback(() => {
    for (const list of listsRef.current) list.gone = true;
    listsRef.current = [{ gone: false }];
    setConvertOnceRead(false);
    soundEngine.playClick(380);
    items.forEach((it) => stopJob(it.id));
    stopMerging();
    batchSeqRef.current.clear();
    setItems([]);
    setSelectedId(null);
  }, [items, stopJob, stopMerging]);

  /** Empties the list, which can be taken back for a few seconds. */
  const clearQueue = useCallback(() => {
    const numbers = new Map(batchSeqRef.current);
    const lists = listsRef.current;
    startOver();
    if (items.length === 0) return;
    const run = () => {
      for (const list of lists) list.gone = false;
      listsRef.current = [...lists, ...listsRef.current];
      batchSeqRef.current = new Map([...numbers, ...batchSeqRef.current]);
      setItems((prev) => refilled(items, prev));
      setSelectedId(selectedId);
      setToast((now) => (now?.action ? null : now));
      soundEngine.playSnap();
      for (const { picked, target } of lists.flatMap((list) => list.unread?.splice(0) ?? [])) void addFiles(picked, target, true);
    };
    undoRef.current = { run, until: Date.now() + UNDO_MS };
    showToast(tr(`清空了 ${items.length} 个文件`, `Took ${plural(items.length, 'file')} off the list`), 'info', { label: tr('撤销', 'Undo'), run: () => void takeBack() });
  }, [addFiles, items, selectedId, showToast, startOver, takeBack]);

  /** Results that did not come from the list on the convert page. */
  const recordResults = useCallback(
    (sources: Array<Partial<QuickInspectFile> & { id?: string }>, results: ConversionResult[]) => {
      const now = Date.now();
      return addHistory(
        results.map((result, i) => {
          const src = sources[i] ?? sources[0];
          const uploadId = src?.uploadId ?? src?.id;
          return {
            id: result.jobId,
            uploadId: uploadId ?? result.jobId,
            originalName: src?.originalName ?? result.outputName,
            sourceFormat: src?.sourceFormat ?? result.outputFormat,
            sourceCategory: src?.category ?? result.outputCategory,
            sourcePreviewUrl: uploadId ? `/api/preview/upload/${uploadId}` : undefined,
            result,
            completedAt: now,
          };
        })
      );
    },
    [addHistory]
  );

  /** Stops these files, with one sound for all of them. */
  const cancelItems = useCallback(
    (itemIds: string[]) => {
      itemIds.forEach(stopJob);
      soundEngine.playClick(560);
      const stopped = new Set(itemIds);
      setItems((prev) =>
        prev.map((it) =>
          stopped.has(it.id) && (it.status === 'converting' || it.status === 'queued')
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
    },
    [stopJob]
  );

  /** Files keep the number that is in the name of their result, and new ones go on from there. */
  const numberOf = (itemId: string): number => {
    const numbers = batchSeqRef.current;
    if (!numbers.has(itemId)) numbers.set(itemId, Math.max(0, ...numbers.values()) + 1);
    return numbers.get(itemId)!;
  };

  const convertSingleItem = useCallback(
    async (item: UploadedFileItem, replaces?: string): Promise<'done' | 'failed' | 'cancelled'> => {
      const batchSeq = numberOf(item.id);
      cancelledItemIdsRef.current.delete(item.id); // left over from an earlier run
      let needs: InstallableTool | undefined;
      let locked = false;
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
                stageMessage: tr('正在转换', 'Converting'),
                error: undefined,
              }
            : it
        )
      );

      const onProgress = (data: { progress?: number; stageMessage?: string }) => {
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
      };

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
              replaces,
            };

        const res = await runJob(endpoint, jobId, payload, onProgress, controller.signal);
        const data = await res.json();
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
        if (!res.ok) {
          needs = data.needs;
          locked = Boolean(data.locked);
          throw new Error(data.error || tr('转换失败', 'Conversion failed'));
        }

        const result: ConversionResult = item.sensitive ? { ...data.result, sensitive: true } : data.result;
        setItems((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? {
                  ...it,
                  status: 'done',
                  progress: 100,
                  activeJobId: undefined,
                  // Somebody may have changed the settings while it ran
                  paramsDirty: it.options !== item.options || it.targetFormat !== item.targetFormat,
                  stageMessage: undefined,
                  engineUsed: result.engineUsed,
                  result,
                }
              : it
          )
        );
        await addHistory([{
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
        }], data.replaced ? replaces : undefined);
        return 'done';
      } catch (err) {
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
        const msg = reasonOf(err, tr('转换发生未知错误', 'Something went wrong'));
        setItems((prev) =>
          prev.map((it) =>
            it.id === item.id
              ? locked
                ? { ...it, status: 'idle', progress: 0, activeJobId: undefined, locked, previewUrl: undefined, stageMessage: undefined }
                : { ...it, status: 'error', progress: 0, activeJobId: undefined, error: msg, needs, stageMessage: undefined }
              : it
          )
        );
        return 'failed';
      }
    },
    [addHistory, customOutputDir, namingTemplate, outputMode]
  );

  /** As it is by now: opening it can take a while, in which its settings may change. */
  const convertOpened = useCallback(
    async (itemId: string) => {
      const item = itemsRef.current.find((it) => it.id === itemId);
      if (item) await convertSingleItem(item);
    },
    [convertSingleItem]
  );

  /** Three at a time. Items that are cancelled or removed before their turn are left out. `asked`: by the user, just now. */
  const convertQueue = useCallback(
    async (targets: UploadedFileItem[], asked: boolean) => {
      const at = selectedIdRef.current;
      // Files that go on by themselves join those that are followed already
      const joins = !asked && followRef.current.on;
      const follow = joins ? followRef.current : { on: asked || (targets.length > 1 && targets.some((it) => it.id === at)), id: at };
      followRef.current = follow;
      targets.forEach((item) => cancelledItemIdsRef.current.delete(item.id));
      const listed = itemsRef.current;
      // Without a result the numbers are in no name yet, and go by the order of the list as it is now
      if (!listed.some((it) => it.result || abortControllersRef.current.has(it.id))) batchSeqRef.current.clear();
      targets.forEach((item) => numberOf(item.id));
      const queue = [...targets];
      const count = { done: 0, failed: 0, cancelled: 0 };
      const failures = new Set<string>();
      /** How the last file that was begun ended: a run that was stopped as a whole ends with one that was cancelled. */
      let last: keyof typeof count = 'cancelled';
      const worker = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          const { id } = item;
          const stopped = cancelledItemIdsRef.current.delete(item.id);
          // As it is set now, which may not be how it was set when the run began
          const outcome = stopped ? 'cancelled' : await convertSingleItem(itemsRef.current.find((i) => i.id === id) ?? item);
          count[outcome]++;
          if (!stopped) last = outcome;
          if (outcome === 'failed') failures.add(id);
        }
      };
      await Promise.all(Array.from({ length: 3 }, worker));
      // Whoever is at another file by now is left there
      const first = follow.on && (itemsRef.current.find((it) => failures.has(it.id)) ?? itemsRef.current.find(isLocked));
      if (first) setSelectedId(first.id);
      if (!joins) follow.on = false;
      return { ...count, stopped: last === 'cancelled' };
    },
    [convertSingleItem]
  );

  const convertAllPending = useCallback(async () => {
    const targets = items.filter(isPending);
    if (targets.length === 0) {
      const locked = items.find((it) => isLocked(it) && it.id === selectedIdRef.current) ?? items.find(isLocked);
      if (locked) {
        setSelectedId(locked.id);
        showToast(tr('先输入密码才能转换', 'Type the password first'));
      }
      return;
    }
    if (uploading) {
      // All files means also those that are still being read
      setConvertOnceRead(true);
      showToast(tr('剩下的文件读完就开始转换', 'Starts as soon as the other files have been read'));
      return;
    }

    soundEngine.playClick(540);
    setItems((prev) =>
      prev.map((it) =>
        isPending(it)
          ? { ...it, status: 'queued', progress: 0, stageMessage: tr('排队中', 'Waiting') }
          : it
      )
    );

    const list = listsRef.current[listsRef.current.length - 1];
    const { done, failed, stopped } = await convertQueue(targets, true);
    if (list.gone) return;
    if (failed > 0) {
      soundEngine.playClick(340);
      showToast(
        done > 0
          ? tr(`${done} 个转换完成，${failed} 个失败`, `${done} converted, ${failed} failed`)
          : tr(`${failed} 个文件没有转换成功`, `${plural(failed, 'file')} could not be converted`),
        'error'
      );
    } else if (done > 0 && !stopped) {
      soundEngine.playComplete();
    }
  }, [items, convertQueue, showToast, uploading]);

  useEffect(() => {
    if (!convertOnceRead || uploading) return;
    setConvertOnceRead(false);
    void convertAllPending();
  }, [convertOnceRead, convertAllPending, uploading]);

  // A program that was missing is there now: go on with the files that failed for want of it.
  const waitingRef = useRef<UploadedFileItem[]>([]);
  waitingRef.current = items.filter((it) => it.status === 'error' && it.needs && !it.paramsDirty);
  useEffect(() => {
    const has = { ffmpeg: capabilities?.ffmpegAvailable, '7zip': capabilities?.sevenZipAvailable };
    const ready = waitingRef.current.filter((it) => has[it.needs!]);
    if (ready.length === 0) return;
    // Capabilities can change again before all of them had their turn
    setItems((prev) => prev.map((it) => (ready.some((r) => r.id === it.id) ? { ...it, status: 'queued', progress: 0, stageMessage: tr('排队中', 'Waiting') } : it)));
    void convertQueue(ready, false);
  }, [capabilities, convertQueue]);

  /** Tries other settings on a finished file. The new result takes the place of the one before. */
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
      await convertSingleItem(merged, targetItem.result?.jobId);
    },
    [items, convertSingleItem]
  );

  const saveOrDownloadResult = useCallback(
    async (result: ConversionResult) => {
      if (window.mutaboDesktop) {
        const dest = await window.mutaboDesktop.saveAs(result.jobId, result.outputName);
        if (dest) {
          soundEngine.playSnap();
          showToast(tr(`已另存到 ${dest}`, `Saved to ${dest}`), 'success');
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
      if (window.mutaboDesktop && result.savedPath) {
        const ok = await window.mutaboDesktop.revealInFolder(result.savedPath);
        if (!ok) showToast(tr(`文件已经不在那里了，可能被移走、改名或删除了：${result.savedPath}`, `The file is not there any more. It may have been moved, renamed or deleted: ${result.savedPath}`), 'error');
        return;
      }
      await saveOrDownloadResult(result);
    },
    [saveOrDownloadResult, showToast]
  );

  const openOutputDirectory = useCallback(async () => {
    const target = outputMode === 'custom' && customOutputDir ? customOutputDir : defaultOutputDir;
    if (window.mutaboDesktop && target) {
      const opened = await window.mutaboDesktop.openPath(target);
      if (!opened) showToast(tr(`打不开文件夹，可能已被移动或删除：${target}`, `Could not open the folder. It may have been moved or deleted: ${target}`), 'error');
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
        if (!res.ok) {
          const { error } = await res.json();
          showToast(error || tr('打包失败', 'Could not make the ZIP'), 'error');
          return;
        }
        // Rejects when the connection ends before the archive does, as it does when a file cannot be read half-way
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `mutabo-batch-${ids.length}-files.zip`;
        a.click();
        URL.revokeObjectURL(url);
        soundEngine.playSnap();
      } catch {
        showToast(tr('打包失败', 'Could not make the ZIP'), 'error');
      }
    },
    [items, showToast]
  );

  const mergePdfItems = useCallback(
    async (itemIds: string[], outputName?: string): Promise<HistoryRecord | null> => {
      if (stillReading()) return null;
      const targetItems = itemIds
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is UploadedFileItem => Boolean(i && i.sourceFormat === 'pdf'));
      if (targetItems.length < 2) {
        showToast(tr('至少选 2 份 PDF 才能合并', 'Pick at least 2 PDFs to merge'), 'error');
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
        if (!res.ok) throw new Error(data.error || tr('PDF 合并失败', 'Could not merge the PDFs'));
        const result: ConversionResult = targetItems.some((file) => file.sensitive) ? { ...data.result, sensitive: true } : data.result;

        const record: HistoryRecord = {
          id: result.jobId,
          uploadId: targetItems[0].id,
          originalName: tr(`${targetItems[0].originalName} 等 ${targetItems.length} 份 PDF`, `${targetItems[0].originalName} and ${targetItems.length - 1} more`),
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
        await addHistory([record]);
        soundEngine.playComplete();
        return record;
      } catch (err) {
        showToast(reasonOf(err, tr('PDF 合并失败', 'Could not merge the PDFs')), 'error');
        return null;
      } finally {
        setPdfToolboxBusy(null);
      }
    },
    [addHistory, customOutputDir, items, outputMode, showToast, stillReading]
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
      if (stillReading()) return null;
      const targetItems = itemIds
        .map((id) => items.find((i) => i.id === id))
        .filter((i): i is UploadedFileItem => Boolean(i && i.category === 'image'));
      if (targetItems.length < 1) {
        showToast(tr('先选几张图片', 'Pick some pictures first'), 'error');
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
        if (!res.ok) throw new Error(data.error || tr('图片没能合成 PDF', 'Could not make a PDF of the pictures'));
        const result: ConversionResult = targetItems.some((file) => file.sensitive) ? { ...data.result, sensitive: true } : data.result;

        const record: HistoryRecord = {
          id: result.jobId,
          uploadId: targetItems[0].id,
          originalName: tr(`${targetItems[0].originalName} 等 ${targetItems.length} 张图片`, `${targetItems[0].originalName} and ${targetItems.length - 1} more`),
          sourceFormat: targetItems[0].sourceFormat,
          sourceCategory: 'image',
          sourcePreviewUrl: targetItems[0].previewUrl,
          sourceMetadata: targetItems[0].metadata,
          result,
          completedAt: Date.now(),
        };
        await addHistory([record]);
        soundEngine.playComplete();
        return record;
      } catch (err) {
        showToast(reasonOf(err, tr('图片没能合成 PDF', 'Could not make a PDF of the pictures')), 'error');
        return null;
      } finally {
        setPdfToolboxBusy(null);
      }
    },
    [addHistory, customOutputDir, items, outputMode, showToast, stillReading]
  );

  const mergeMediaItems = useCallback(
    async (itemIds: string[], options: MediaMergeOptions): Promise<HistoryRecord | null> => {
      if (stillReading()) return null;
      const parts = itemIds.map((id) => items.find((i) => i.id === id)).filter((i): i is UploadedFileItem => Boolean(i));
      if (parts.length < 2) return null;
      const jobId = `merge-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
      const controller = new AbortController();
      mergeRef.current = { jobId, controller, itemIds };
      setMergeProgress(0);
      setPdfToolboxBusy('media');
      soundEngine.playClick(560);
      const failure = tr('没能合并', 'Could not merge them');
      try {
        const body = { uploadIds: parts.map((i) => i.id), ...options, jobId, outputMode, customOutputDir: outputMode === 'custom' ? customOutputDir : undefined };
        const onProgress = ({ progress }: { progress?: number }) => setMergeProgress((now) => Math.max(now, progress ?? 0));
        const res = await runJob('/api/media/merge', jobId, body, onProgress, controller.signal);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || failure);
        const result: ConversionResult = parts.some((file) => file.sensitive) ? { ...data.result, sensitive: true } : data.result;
        const [first] = parts;
        const record: HistoryRecord = {
          id: result.jobId,
          uploadId: first.id,
          originalName: tr(`${first.originalName} 等 ${parts.length} 个文件`, `${first.originalName} and ${parts.length - 1} more`),
          sourceFormat: first.sourceFormat,
          sourceCategory: first.category,
          sourcePreviewUrl: first.previewUrl,
          sourceMetadata: first.metadata,
          result,
          completedAt: Date.now(),
        };
        await addHistory([record]);
        soundEngine.playComplete();
        return record;
      } catch (err) {
        if (!controller.signal.aborted) showToast(reasonOf(err, failure), 'error');
        return null;
      } finally {
        mergeRef.current = null;
        setPdfToolboxBusy(null);
      }
    },
    [addHistory, customOutputDir, items, outputMode, showToast, stillReading]
  );

  const selectedItem = useMemo(
    () => items.find((i) => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );
  selectedIdRef.current = selectedItem?.id ?? null;

  return {
    capabilities,
    loadingCaps,
    items,
    selectedItem,
    selectedId,
    setSelectedId,
    followRef,
    ...historyState,
    prefsError,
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
    unlock,
    openOutputDirectory,
    addFiles,
    reportSkipped,
    uploadRawText,
    loadSample,
    chainOutputToInput,
    setTargetFormatForItem,
    updateItemOptions,
    copyToSimilar,
    applyUserPreset,
    removeItem,
    reorderItems,
    clearQueue,
    takeBack,
    startOver,
    loadCapabilities,
    refreshCapabilities,
    recordResults,
    cancelItems,
    convertSingleItem,
    convertOpened,
    convertAllPending,
    reconvertWithChanges,
    saveOrDownloadResult,
    revealOutput,
    downloadBatchZip,
    mergePdfItems,
    combineImagesToPdf,
    mergeMediaItems,
    mergeProgress,
    stopMerging,
  };
}

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { CheckCircle, Info, WarningCircle, X } from '@phosphor-icons/react';
import type { FormatCategory, QuickConvertSettings, UploadedFileItem } from '../shared/types';
import { useTheme } from './hooks/useTheme';
import { useConverter, type HistoryRecord, type ToastMessage } from './hooks/useConverter';
import { historyResult } from './hooks/useHistory';
import { usePipeline } from './hooks/usePipeline';
import { usePresets } from './hooks/usePresets';
import { StageCanvas } from './form/StageCanvas';
import { rememberFormats } from './form/formats';
import { applyLang, getLang, said, saveLang, tr, type Lang } from './i18n/lang';
import { Inspector } from './inspect/Inspector';
import { CommandPalette } from './overlay/CommandPalette';
import { PasteDialog } from './overlay/PasteDialog';
import { ErrorBoundary } from './ui/ErrorBoundary';
import { TitleBar, type Page } from './ui/TitleBar';
import { IconButton, isComposing, isTyping } from './ui/controls';
import { giveFocusBack, layerOpen } from './ui/layers';
import { TOSS } from './ui/motion';
import { Convert } from './views/Convert';
import { Empty } from './views/Empty';
import { isBusy } from './views/FileList';
import { Formats } from './views/Formats';
import { History } from './views/History';
import { Pipeline } from './views/Pipeline';
import { Settings } from './views/Settings';
import { Watch } from './views/Watch';
import { fromFiles, pickFiles, type Only, type Picked } from './utils/readFiles';
import { soundEngine } from './utils/soundEngine';

/** The system names the type of a dragged file, but not its name. */
function categoryOfDrag(data: DataTransfer | null): FormatCategory | 'unknown' {
  const type = Array.from(data?.items ?? []).find((i) => i.kind === 'file')?.type ?? '';
  if (/^image\//.test(type)) return 'image';
  if (/^video\//.test(type)) return 'video';
  if (/^audio\//.test(type)) return 'audio';
  if (/zip|compressed|tar|rar|7z/.test(type)) return 'archive';
  if (/json|xml|csv|yaml|spreadsheet|excel/.test(type)) return 'data';
  if (/pdf|word|document|^text\//.test(type)) return 'document';
  return 'unknown';
}

export function App() {
  const { theme, setTheme } = useTheme();
  const dark = theme === 'dark';
  const [lang, setLangState] = useState<Lang>(getLang);
  applyLang(lang);

  const [page, setPage] = useState<Page>('convert');
  const [watching, setWatching] = useState(0);
  const [dragged, setDragged] = useState<FormatCategory | 'unknown' | null>(null);
  const [pasting, setPasting] = useState(false);
  const [searching, setSearching] = useState(false);
  const [inspected, setInspected] = useState<{ id: string } | { snapshot: UploadedFileItem } | null>(null);
  const [quick, setQuick] = useState<QuickConvertSettings>({ enabled: false, shortcut: 'Alt+Q', holdMode: 'smart', registered: false });
  const [sound, setSoundState] = useState(soundEngine.enabled);

  const conv = useConverter();
  const presets = usePresets();
  const pipeline = usePipeline(conv);
  if (conv.capabilities) rememberFormats(conv.capabilities.formats);

  const latest = useRef({ conv, page });
  latest.current = { conv, page };
  const dropRef = useRef<((picked: Picked) => void) | null>(null);

  const browse = useCallback(async (target?: string, only?: Only) => {
    const picked = await pickFiles(only);
    if (!picked) return;
    setPage('convert');
    await latest.current.conv.addFiles(picked, target);
  }, []);

  const inspect = useCallback((item: UploadedFileItem) => {
    latest.current.conv.dismissToast();
    setInspected({ id: item.id });
  }, []);

  const inspectRecord = useCallback((record: HistoryRecord) => {
    const { conv } = latest.current;
    conv.dismissToast();
    const live = conv.items.find((i) => i.result?.jobId === record.result.jobId);
    if (live) {
      setInspected({ id: live.id });
      return;
    }
    const { result } = record;
    setInspected({
      snapshot: {
        id: record.uploadId,
        originalName: record.originalName,
        sourceFormat: record.sourceFormat,
        category: record.sourceCategory,
        size: result.sourceSize,
        mimeType: result.mimeType,
        metadata: record.sourceMetadata,
        previewUrl: record.sourcePreviewUrl,
        textSnippet: record.sourceTextSnippet,
        targetFormat: result.outputFormat,
        options: {},
        status: 'done',
        progress: 100,
        result,
        createdAt: record.completedAt,
      },
    });
    if (record.hasDetails && !conv.metadataOnly) {
      void historyResult(record).then((full) => {
        if (full === result || latest.current.conv.metadataOnly) return;
        // Do not reopen a closed inspector or update a different job.
        setInspected((current) => current && 'snapshot' in current && current.snapshot.result === result
          ? { snapshot: { ...current.snapshot, result: full } }
          : current);
      });
    }
  }, []);

  // Closing or reloading the window would stop what is running. The app asks in a window of its own, see electron/main.ts
  const working = conv.items.some(isBusy) || conv.pdfToolboxBusy !== null || pipeline.running;
  useEffect(() => {
    if (!working) return;
    const ask = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [working]);

  // Files can be dropped, and pasted, anywhere
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      if (depth === 1) setDragged(categoryOfDrag(e.dataTransfer));
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragged(null);
    };
    const over = (e: DragEvent) => hasFiles(e) && e.preventDefault();
    const drop = (e: DragEvent) => {
      depth = 0;
      setDragged(null);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      const picked = fromFiles(files);
      if (dropRef.current) return dropRef.current(picked);
      setPage('convert');
      void latest.current.conv.addFiles(picked);
    };
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || isComposing(e)) return;
      if (e.key.toLowerCase() === 'k') {
        e.preventDefault();
        // Ctrl+K may close the palette, but must never open it behind a dialog.
        const blocked = layerOpen();
        setSearching((v) => !blocked && !v);
      } else if (e.key.toLowerCase() === 'z' && !e.shiftKey && !layerOpen() && !isTyping(e.target) && latest.current.conv.takeBack()) {
        e.preventDefault();
      } else if (e.key === 'Enter' && latest.current.page === 'convert' && !layerOpen()) {
        e.preventDefault();
        if (!latest.current.conv.items.some(isBusy)) void latest.current.conv.convertAllPending();
      }
    };
    const paste = (e: ClipboardEvent) => {
      if (layerOpen() || isTyping(e.target)) return;
      const files = Array.from(e.clipboardData?.files ?? []);
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (files.length === 0 && !text.trim()) return;
      e.preventDefault();
      setPage('convert');
      if (files.length > 0) void latest.current.conv.addFiles(fromFiles(files));
      else void latest.current.conv.uploadRawText(text);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('keydown', key);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('keydown', key);
      window.removeEventListener('paste', paste);
    };
  }, []);

  useEffect(() => {
    fetch('/api/watch/rules')
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { rules?: Array<{ enabled?: boolean }> } | null) => data?.rules && setWatching(data.rules.filter((x) => x.enabled).length))
      .catch(() => {});
  }, []);

  // What the quick-convert window did, and files from the menu of File Explorer
  useEffect(() => {
    const desktop = window.mutaboDesktop;
    if (!desktop) return;
    desktop.getQuickSettings().then(setQuick).catch(() => {
      latest.current.conv.showToast(tr('读不到快转盘设置，请检查权限', 'Could not read quick wheel settings. Check permissions.'), 'error');
    });
    const stopPaths = desktop.onLoadNativePaths((paths) => {
      if (paths.length === 0) return;
      setPage('convert');
      void latest.current.conv.addFiles({ paths, mayBeFolders: true });
    });
    const stopConverted = desktop.onQuickConverted(({ files, results }) => latest.current.conv.recordResults(files, results));
    return () => {
      stopPaths();
      stopConverted();
    };
  }, []);

  const changeLang = (next: Lang) => {
    applyLang(next);
    saveLang(next);
    setLangState(next);
  };
  const changeSound = (on: boolean) => {
    soundEngine.setEnabled(on);
    setSoundState(on);
    soundEngine.playClick(640);
  };
  const toggleTheme = (x?: number, y?: number) => setTheme(dark ? 'light' : 'dark', { x: x ?? window.innerWidth / 2, y: y ?? 0 });
  const goConvert = useCallback(() => setPage('convert'), []);

  const pages: Array<[Page, string]> = [
    ['convert', tr('转换', 'Convert')],
    ['pipeline', tr('流水线', 'Pipelines')],
    ['watch', tr('监控', 'Watch')],
    ['history', tr('记录', 'History')],
    ['formats', tr('格式', 'Formats')],
  ];
  const openItem = inspected && ('snapshot' in inspected ? inspected.snapshot : (conv.items.find((i) => i.id === inspected.id) ?? null));
  const reaching = dragged !== null;

  const body = () => {
    if (!conv.capabilities) {
      return conv.loadingCaps ? null : (
        <section role="alert" className="grid h-full place-items-center pb-16">
          <div className="rise text-center">
            <h1 className="title">{tr('转换引擎没有响应', 'The converter is not answering')}</h1>
            <button type="button" className="btn btn-main mt-6 h-11 rounded-full px-6" onClick={() => void conv.loadCapabilities()}>
              {tr('再试一次', 'Try again')}
            </button>
          </div>
        </section>
      );
    }
    switch (page) {
      case 'pipeline':
        return <Pipeline pipeline={pipeline} conv={conv} reaching={reaching} dropRef={dropRef} onInspect={inspectRecord} />;
      case 'watch':
        return <Watch conv={conv} presets={presets.presets} onCount={setWatching} />;
      case 'history':
        return <History conv={conv} onInspect={inspectRecord} onGoConvert={goConvert} />;
      case 'formats':
        return <Formats conv={conv} reaching={reaching} dropRef={dropRef} onBrowse={(target, only) => void browse(target, only)} onGoConvert={goConvert} />;
      case 'settings':
        return (
          <Settings
            conv={conv}
            presets={presets}
            lang={lang}
            onLang={changeLang}
            theme={theme}
            onTheme={setTheme}
            sound={sound}
            onSound={changeSound}
            quick={quick}
            onQuick={async (patch) => {
              const updated = await window.mutaboDesktop?.updateQuickSettings(patch).catch(() => {
                conv.showToast(tr('无法保存快转盘设置，请检查权限后重试', 'Could not save quick wheel settings. Check permissions and retry.'), 'error');
              });
              if (!updated) return;
              setQuick(updated);
              if (updated.enabled && updated.registered === false) {
                conv.showToast(tr(`${updated.shortcut} 已经被别的程序占用，换一个试试`, `${updated.shortcut} is taken by another program. Try a different one`), 'error');
              }
            }}
          />
        );
      default:
        return conv.selectedItem ? (
          <Convert
            conv={conv}
            presets={presets}
            reaching={reaching}
            shortcut={quick.enabled && quick.registered ? quick.shortcut : undefined}
            onAdd={() => void browse()}
            onInspect={inspect}
            onMade={inspectRecord}
          />
        ) : (
          <Empty conv={conv} dragged={dragged} onAdd={(only) => void browse(undefined, only)} onPaste={() => setPasting(true)} />
        );
    }
  };

  // The first file and the last one take the whole page away, and with it the button that was pressed
  const empty = conv.items.length === 0;
  const wasEmpty = useRef(empty);
  useEffect(() => {
    if (wasEmpty.current !== empty) giveFocusBack(null);
    wasEmpty.current = empty;
  }, [empty]);

  const near = page === 'convert' && Boolean(conv.capabilities);
  // The desktop window takes this for the strip that shows while it is being made larger
  const strip = near ? '#06070d' : dark ? '#050506' : '#eceef2';
  useEffect(() => document.querySelector('meta[name=theme-color]')?.setAttribute('content', strip), [strip]);

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative isolate flex h-screen w-screen flex-col overflow-hidden">
        <StageCanvas />
        <TitleBar
          page={page}
          pages={pages}
          counts={{ convert: conv.items.length, watch: watching, pipeline: 0 }}
          dark={dark}
          near={near}
          onGo={setPage}
          onSearch={() => setSearching(true)}
          onToggleTheme={toggleTheme}
        />
        <Notices list={conv.capabilities?.notices ?? []} />
        {conv.prefsError && <p role="alert" className="relative z-10 bg-sheet px-4 py-1 text-center text-[13px] text-warn">{conv.prefsError}</p>}
        {conv.historyError && (
          <div role="alert" className="relative z-10 flex shrink-0 items-center justify-center gap-2 bg-sheet px-4 py-1 text-[13px] text-warn">
            <WarningCircle size={18} className="shrink-0" />
            <span className="break-words">{conv.historyError}</span>
            {conv.canRetryHistory && <button type="button" className="btn btn-quiet shrink-0" onClick={conv.retryHistory}>{tr('重试', 'Retry')}</button>}
            {conv.historyUnreadable && page !== 'history' && (
              <button type="button" className="btn btn-quiet shrink-0" onClick={() => setPage('history')}>{tr('管理记录', 'Manage history')}</button>
            )}
          </div>
        )}
        <main tabIndex={-1} className="relative min-h-0 flex-1 outline-none">
          <ErrorBoundary resetKey={page}>
            <div key={page} className="h-full">
              {body()}
            </div>
          </ErrorBoundary>
        </main>
      </div>

      <Inspector
        item={openItem}
        conv={conv}
        live={Boolean(inspected && 'id' in inspected)}
        near={near}
        onClose={() => setInspected(null)}
        onGoConvert={goConvert}
      />
      <PasteDialog
        open={pasting}
        onClose={() => setPasting(false)}
        onSubmit={async (content, filename) => {
          setPage('convert');
          await conv.uploadRawText(content, filename);
        }}
      />
      <CommandPalette
        open={searching}
        conv={conv}
        dark={dark}
        pages={[...pages, ['settings', tr('设置', 'Settings')]]}
        onClose={() => setSearching(false)}
        onGo={setPage}
        onAdd={() => void browse()}
        onPaste={() => setPasting(true)}
        onToggleTheme={toggleTheme}
      />
      <Toast toast={conv.toast} onClose={conv.dismissToast} />
    </MotionConfig>
  );
}

/** Problems found at startup, such as a damaged settings file. */
function Notices({ list }: { list: string[] }) {
  const [closed, setClosed] = useState(false);
  if (closed || list.length === 0) return null;
  return (
    <div role="alert" className="panel relative z-20 mx-3 mb-3 flex items-start gap-3 rounded-2xl py-2.5 pl-5 pr-2">
      <WarningCircle size={18} weight="fill" className="mt-1.5 shrink-0 text-warn" />
      <div className="copyable flex-1 self-center">
        {list.map((text) => (
          <p key={text}>{said(text)}</p>
        ))}
      </div>
      <IconButton label={tr('知道了', 'Dismiss')} onClick={() => setClosed(true)}>
        <X size={16} />
      </IconButton>
    </div>
  );
}

function Toast({ toast, onClose }: { toast: ToastMessage | null; onClose: () => void }) {
  const Symbol = toast?.tone === 'success' ? CheckCircle : toast?.tone === 'error' ? WarningCircle : Info;
  return (
    <div role="status" aria-live="polite" className="pointer-events-none fixed inset-x-0 top-[66px] z-[60] flex justify-center px-6">
      <AnimatePresence mode="popLayout" onExitComplete={() => requestAnimationFrame(() => !layerOpen() && giveFocusBack(null))}>
        {toast && (
          <motion.div
            key={toast.message}
            initial={{ opacity: 0, y: -34, scale: 0.86 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -20, scale: 0.92, transition: { duration: 0.15 } }}
            transition={{ ...TOSS, opacity: { duration: 0.14 } }}
            className="toast pointer-events-auto flex max-w-[640px] items-center gap-2.5 rounded-[22px] bg-ink py-2.5 pl-4 pr-2 text-sheet shadow-[var(--lift)]"
          >
            <Symbol size={18} weight="fill" className="shrink-0" />
            <span className="copyable">{toast.message}</span>
            {toast.action && (
              <button
                type="button"
                onClick={toast.action.run}
                title="Ctrl+Z"
                aria-keyshortcuts="Control+Z"
                className="min-h-7 shrink-0 rounded-full bg-[color-mix(in_srgb,currentColor_18%,transparent)] px-3 font-semibold transition-colors hover:bg-[color-mix(in_srgb,currentColor_30%,transparent)]"
              >
                {toast.action.label}
              </button>
            )}
            <button type="button" aria-label={tr('关闭', 'Close')} onClick={onClose} className="grid size-7 shrink-0 place-items-center rounded-full opacity-80 transition-opacity hover:opacity-100">
              <X size={14} weight="bold" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}


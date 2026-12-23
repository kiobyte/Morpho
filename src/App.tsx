import { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CheckCircle, WarningCircle } from '@phosphor-icons/react';
import type { FormatDefinition, QuickConvertSettings, UploadedFileItem } from '../shared/types';
import { useTheme } from './hooks/useTheme';
import { useConverter, type HistoryRecord } from './hooks/useConverter';
import { usePresets } from './hooks/usePresets';
import { soundEngine } from './utils/soundEngine';
import type { Lang } from './i18n/strings';
import { Sidebar, type AppSection } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { ConvertWorkspace } from './components/ConvertWorkspace';
import { FormatDirectoryView } from './components/FormatDirectoryView';
import { HistoryView } from './components/HistoryView';
import { SettingsView } from './components/SettingsView';
import { InspectorDrawer } from './components/InspectorDrawer';
import { PasteCodeModal } from './components/PasteCodeModal';
import { CommandPalette } from './components/CommandPalette';

export function App() {
  const { theme, setTheme, toggleTheme } = useTheme();
  const [lang, setLang] = useState<Lang>(() => {
    try {
      return localStorage.getItem('morpho-lang') === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  });
  const [activeSection, setActiveSection] = useState<AppSection>('convert');
  const [soundOn, setSoundOn] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('morpho-sound');
      const val = saved === null ? true : saved === 'true';
      soundEngine.enabled = val;
      return val;
    } catch {
      return true;
    }
  });
  const [isGlobalDragging, setIsGlobalDragging] = useState(false);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [inspectItemId, setInspectItemId] = useState<string | null>(null);
  const [vaultInspectSnapshot, setVaultInspectSnapshot] = useState<UploadedFileItem | null>(null);
  const [quickSettings, setQuickSettings] = useState<QuickConvertSettings>({
    enabled: true,
    shortcut: 'Alt+Q',
    holdMode: 'smart',
    registered: false,
  });

  const conv = useConverter();
  const presetStore = usePresets();
  const convRef = useRef(conv);
  convRef.current = conv;
  const activeSectionRef = useRef(activeSection);
  activeSectionRef.current = activeSection;
  const pasteOpenRef = useRef(pasteOpen);
  pasteOpenRef.current = pasteOpen;
  const commandOpenRef = useRef(commandOpen);
  commandOpenRef.current = commandOpen;

  const formatById = useMemo<Record<string, FormatDefinition>>(() => {
    if (!conv.capabilities) return {};
    return Object.fromEntries(conv.capabilities.formats.map((f) => [f.id, f]));
  }, [conv.capabilities]);

  const inspectItem: UploadedFileItem | null = useMemo(() => {
    if (vaultInspectSnapshot) return vaultInspectSnapshot;
    return conv.items.find((i) => i.id === inspectItemId) ?? null;
  }, [conv.items, inspectItemId, vaultInspectSnapshot]);

  const openInspectorForItem = (item: UploadedFileItem) => {
    conv.dismissToast();
    setVaultInspectSnapshot(null);
    setInspectItemId(item.id);
  };

  const openInspectorForHistory = (rec: HistoryRecord) => {
    conv.dismissToast();
    const live = conv.items.find((i) => i.result?.jobId === rec.result.jobId);
    if (live) {
      setVaultInspectSnapshot(null);
      setInspectItemId(live.id);
      return;
    }
    setInspectItemId(null);
    setVaultInspectSnapshot({
      id: rec.uploadId,
      originalName: rec.originalName,
      sourceFormat: rec.sourceFormat,
      category: rec.sourceCategory,
      size: rec.result.sourceSize,
      mimeType: rec.result.mimeType,
      metadata: rec.sourceMetadata,
      previewUrl: rec.sourcePreviewUrl,
      textSnippet: rec.sourceTextSnippet,
      targetFormat: rec.result.outputFormat,
      options: {},
      status: 'done',
      progress: 100,
      result: rec.result,
      createdAt: rec.completedAt,
    });
  };

  const handleChangeLang = (next: Lang) => {
    setLang(next);
    try {
      localStorage.setItem('morpho-lang', next);
    } catch {}
  };

  const toggleSound = () => {
    setSoundOn((prev) => {
      const next = !prev;
      soundEngine.enabled = next;
      try {
        localStorage.setItem('morpho-sound', String(next));
      } catch {}
      if (next) soundEngine.playClick(640);
      return next;
    });
  };

  // Single global drag-and-drop, Ctrl+K, Ctrl+Enter, Ctrl+V clipboard paste
  useEffect(() => {
    let dragDepth = 0;
    const hasDraggedFiles = (dt: DataTransfer | null | undefined) =>
      Boolean(dt && (dt.files?.length > 0 || Array.from(dt.types || []).includes('Files')));

    const onDragEnter = (e: DragEvent) => {
      if (hasDraggedFiles(e.dataTransfer)) {
        dragDepth++;
        setIsGlobalDragging(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (hasDraggedFiles(e.dataTransfer)) {
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) setIsGlobalDragging(false);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (hasDraggedFiles(e.dataTransfer)) {
        e.preventDefault();
      }
    };
    const onDrop = (e: DragEvent) => {
      dragDepth = 0;
      setIsGlobalDragging(false);
      if (e.dataTransfer?.files?.length) {
        e.preventDefault();
        setActiveSection('convert');
        convRef.current.uploadFiles(e.dataTransfer.files);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandOpen((v) => !v);
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && activeSectionRef.current === 'convert') {
        e.preventDefault();
        convRef.current.convertAllPending();
      }
    };

    const onPaste = (e: ClipboardEvent) => {
      if (pasteOpenRef.current || commandOpenRef.current) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const directFiles = e.clipboardData?.files ? Array.from(e.clipboardData.files) : [];
      const itemFiles =
        directFiles.length === 0 && e.clipboardData?.items
          ? Array.from(e.clipboardData.items)
              .filter((item) => item.kind === 'file')
              .map((item) => item.getAsFile())
              .filter((f): f is File => Boolean(f))
          : [];
      const files = directFiles.length > 0 ? directFiles : itemFiles;
      if (files.length > 0) {
        e.preventDefault();
        setActiveSection('convert');
        convRef.current.uploadFiles(files);
        return;
      }
      const text = e.clipboardData?.getData('text/plain');
      if (text && text.trim().length > 0) {
        e.preventDefault();
        setActiveSection('convert');
        convRef.current.uploadRawText(text);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('paste', onPaste);

    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('paste', onPaste);
    };
  }, []);

  // Sync Explorer Quick-Convert settings & events from Electron main process
  useEffect(() => {
    const api = window.morphoDesktop;
    if (!api) return;
    api.getQuickSettings?.().then((s) => setQuickSettings(s)).catch(() => {});

    const unsubPaths = api.onLoadNativePaths?.((paths) => {
      if (paths.length > 0) {
        setActiveSection('convert');
        void convRef.current.registerNativePaths(paths);
      }
    });
    const unsubConverted = api.onQuickConverted?.(({ files, results }) => {
      convRef.current.recordQuickConversions(files, results);
    });

    return () => {
      unsubPaths?.();
      unsubConverted?.();
    };
  }, []);

  const handleUpdateQuickSettings = async (patch: Partial<QuickConvertSettings>) => {
    const api = window.morphoDesktop;
    if (!api?.updateQuickSettings) return;
    const updated = await api.updateQuickSettings(patch);
    setQuickSettings(updated);
    if (updated.enabled && updated.registered === false) {
      conv.showToast(`快捷键 ${updated.shortcut} 已被其他程序占用，请更换组合`, 'error');
    } else if (patch.shortcut) {
      conv.showToast(`资源管理器快转快捷键已更新为 ${updated.shortcut}`, 'success');
    }
  };

  const handleTestQuickOverlay = async () => {
    await window.morphoDesktop?.testQuickOverlay?.();
  };

  const activeItem = conv.selectedItem;
  const availableTargets = useMemo(() => {
    if (!activeItem || !conv.capabilities) return [];
    return conv.capabilities.conversionMap[activeItem.sourceFormat] || [];
  }, [activeItem, conv.capabilities]);

  const pendingCount = conv.items.filter((i) => i.status === 'idle' || i.status === 'error' || i.paramsDirty).length;
  const doneCount = conv.items.filter((i) => i.status === 'done').length;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-[var(--bg-canvas)] text-[var(--ink)]">
      {/* Left Spacious Navigation Sidebar (256px, 44px targets, zero quick recipes) */}
      <Sidebar
        activeSection={activeSection}
        onChangeSection={setActiveSection}
        lang={lang}
        queueCount={conv.items.length}
        historyCount={conv.history.length}
        totalFormats={conv.capabilities?.totalFormats ?? 68}
        outputMode={conv.outputMode}
        customOutputDir={conv.customOutputDir}
        defaultOutputDir={conv.defaultOutputDir}
        onPickOutputFolder={conv.pickOutputFolder}
        onOpenOutputFolder={conv.openOutputDirectory}
      />

      {/* Right Main Shell: Clean Top TitleBar + Focused Workspace */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <TitleBar
          lang={lang}
          theme={theme}
          onToggleTheme={() => {
            soundEngine.playClick(580);
            toggleTheme();
          }}
          onOpenCommand={() => setCommandOpen(true)}
        />

        <main className="min-h-0 flex-1 overflow-hidden">
          {activeSection === 'convert' && (
            <ConvertWorkspace
              items={conv.items}
              selectedId={activeItem?.id ?? null}
              conversionMap={conv.capabilities?.conversionMap || {}}
              formatById={formatById}
              hwEncoders={conv.capabilities?.hwEncoders || []}
              totalFormats={conv.capabilities?.totalFormats ?? 68}
              isGlobalDragging={isGlobalDragging}
              uploading={conv.uploading}
              pdfToolboxBusy={conv.pdfToolboxBusy}
              preferredTarget={conv.preferredTargetOverride}
              outputMode={conv.outputMode}
              customOutputDir={conv.customOutputDir}
              defaultOutputDir={conv.defaultOutputDir}
              namingTemplate={conv.namingTemplate}
              userPresets={presetStore.presets}
              quickShortcut={quickSettings.enabled && quickSettings.registered ? quickSettings.shortcut : undefined}
              lang={lang}
              onSelect={(id) => conv.setSelectedId(id)}
              onSelectTarget={(itemId, tgt) => conv.setTargetFormatForItem(itemId, tgt, false)}
              onUpdateOptions={(itemId, patch) => conv.updateItemOptions(itemId, patch)}
              onApplyPreset={(preset, scope, itemId) => conv.applyUserPreset(preset, scope, itemId)}
              onCreatePreset={async (input) => {
                try {
                  const created = await presetStore.createPreset(input);
                  if (created) {
                    conv.showToast(
                      lang === 'zh'
                        ? `已保存预设「${created.name}」${created.pinToQuickOverlay ? '（已同步至 Alt+Q）' : ''}`
                        : `Saved preset "${created.name}"`,
                      'success'
                    );
                  }
                } catch (err) {
                  conv.showToast(err instanceof Error ? err.message : '保存预设失败', 'error');
                }
              }}
              onDeletePreset={async (id) => {
                const ok = await presetStore.deletePreset(id);
                if (ok) {
                  conv.showToast(lang === 'zh' ? '已删除预设' : 'Preset deleted', 'info');
                }
              }}
              onRemove={conv.removeItem}
              onMoveItem={conv.moveItem}
              onClearAll={conv.clearQueue}
              onConvertSingle={conv.convertSingleItem}
              onCancelSingle={conv.cancelItem}
              onConvertAll={conv.convertAllPending}
              onReconvertAll={conv.reconvertAll}
              onInspect={openInspectorForItem}
              onChainBack={conv.chainOutputToInput}
              onRevealOutput={(it) => it.result && conv.revealOutput(it.result)}
              onSaveOutput={(it) => it.result && conv.saveOrDownloadResult(it.result)}
              onOpenOutputDir={conv.openOutputDirectory}
              onDownloadZip={() => conv.downloadBatchZip()}
              onMergePdfs={async (ids) => {
                const rec = await conv.mergePdfItems(ids);
                if (rec) openInspectorForHistory(rec);
              }}
              onCombineImagesToPdf={async (ids, opts) => {
                const rec = await conv.combineImagesToPdf(ids, opts);
                if (rec) openInspectorForHistory(rec);
              }}
              onChangeOutputMode={conv.setOutputMode}
              onChangeNamingTemplate={conv.setNamingTemplate}
              onPickOutputFolder={conv.pickOutputFolder}
              onClearPreferredTarget={() => conv.setPreferredTargetOverride(null)}
              onBrowseFiles={() => conv.pickNativeFiles()}
              onDropFiles={conv.uploadFiles}
              onOpenPasteModal={() => setPasteOpen(true)}
              onLoadBatchDemo={conv.loadBatchDemo}
            />
          )}

          {activeSection === 'formats' && conv.capabilities && (
            <FormatDirectoryView
              capabilities={conv.capabilities}
              lang={lang}
              onPickFilesForRoute={async (src, tgt) => {
                if (!window.morphoDesktop) return false;
                const exts = [src.ext, ...(src.aliases || [])];
                const outcome = await conv.pickNativeFiles(
                  [{ name: `${src.label} 文件`, extensions: exts }],
                  tgt
                );
                if (outcome === 'picked') setActiveSection('convert');
                return outcome !== 'unsupported';
              }}
              onDropFilesForRoute={async (_src, tgt, files) => {
                conv.setPreferredTargetOverride(tgt);
                setActiveSection('convert');
                await conv.uploadFiles(files, tgt);
              }}
              onSelectRoutePreset={(_src, tgt) => {
                conv.setPreferredTargetOverride(tgt);
                if (activeItem && conv.capabilities?.conversionMap[activeItem.sourceFormat]?.includes(tgt)) {
                  conv.setTargetFormatForItem(activeItem.id, tgt, false);
                }
                setActiveSection('convert');
                conv.showToast(
                  lang === 'zh'
                    ? `目标格式已设为 ${tgt.toUpperCase()}`
                    : `Target format set to ${tgt.toUpperCase()}`,
                  'info'
                );
              }}
            />
          )}

          {activeSection === 'history' && (
            <HistoryView
              history={conv.history}
              lang={lang}
              onDownloadAllZip={(ids) => conv.downloadBatchZip(ids)}
              onInspectHistory={openInspectorForHistory}
              onRevealHistory={(rec) => conv.revealOutput(rec.result)}
              onSaveHistory={(rec) => conv.saveOrDownloadResult(rec.result)}
              onChainBack={async (jobId) => {
                await conv.chainOutputToInput(jobId);
                setActiveSection('convert');
              }}
              onClearHistory={conv.clearHistory}
              onGoConvert={() => setActiveSection('convert')}
            />
          )}

          {activeSection === 'settings' && (
            <SettingsView
              lang={lang}
              onChangeLang={handleChangeLang}
              theme={theme}
              onChangeTheme={setTheme}
              soundOn={soundOn}
              onToggleSound={toggleSound}
              outputMode={conv.outputMode}
              customOutputDir={conv.customOutputDir}
              defaultOutputDir={conv.defaultOutputDir}
              namingTemplate={conv.namingTemplate}
              userPresets={presetStore.presets}
              capabilities={conv.capabilities}
              quickSettings={quickSettings}
              onUpdateQuickSettings={handleUpdateQuickSettings}
              onTestQuickOverlay={handleTestQuickOverlay}
              onChangeOutputMode={conv.setOutputMode}
              onChangeNamingTemplate={conv.setNamingTemplate}
              onTogglePresetPin={async (preset) => {
                await presetStore.updatePreset(preset.id, { pinToQuickOverlay: !preset.pinToQuickOverlay });
              }}
              onDeletePreset={async (id) => {
                const ok = await presetStore.deletePreset(id);
                if (ok) conv.showToast(lang === 'zh' ? '已删除预设' : 'Preset deleted', 'info');
              }}
              onImportPresets={presetStore.importPresets}
              onPickOutputFolder={conv.pickOutputFolder}
              onOpenOutputFolder={conv.openOutputDirectory}
              onRefreshCapabilities={conv.refreshCapabilities}
            />
          )}
        </main>
      </div>

      {/* Modals & Drawers */}
      <InspectorDrawer
        item={inspectItem}
        lang={lang}
        onClose={() => {
          setInspectItemId(null);
          setVaultInspectSnapshot(null);
        }}
        onChainBack={conv.chainOutputToInput}
        onRevealOutput={(it) => it.result && conv.revealOutput(it.result)}
        onSaveOutput={(it) => it.result && conv.saveOrDownloadResult(it.result)}
        onLiveReconvert={vaultInspectSnapshot ? undefined : conv.reconvertWithChanges}
      />

      <PasteCodeModal
        open={pasteOpen}
        lang={lang}
        onClose={() => setPasteOpen(false)}
        onSubmit={async (content, filename) => {
          setActiveSection('convert');
          await conv.uploadRawText(content, filename);
        }}
      />

      <CommandPalette
        open={commandOpen}
        capabilities={conv.capabilities}
        hasActiveItem={Boolean(activeItem)}
        validTargetsForActive={availableTargets}
        pendingCount={pendingCount}
        doneCount={doneCount}
        lang={lang}
        onClose={() => setCommandOpen(false)}
        onRouteTarget={(tgt) => {
          if (activeItem) conv.setTargetFormatForItem(activeItem.id, tgt, false);
          else conv.setPreferredTargetOverride(tgt);
          setActiveSection('convert');
        }}
        onLoadSample={(sid) => {
          setActiveSection('convert');
          conv.loadSample(sid);
        }}
        onOpenPaste={() => setPasteOpen(true)}
        onOpenFiles={async () => {
          const outcome = await conv.pickNativeFiles();
          if (outcome === 'picked') setActiveSection('convert');
        }}
        onConvertAll={conv.convertAllPending}
        onDownloadZip={() => conv.downloadBatchZip()}
        onClearQueue={conv.clearQueue}
        onToggleTheme={toggleTheme}
      />

      {/* Non-Overlapping Floating Status Toast (centered cleanly above sticky bottom bar) */}
      <AnimatePresence>
        {conv.toast && !inspectItem && (
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            transition={{ duration: 0.16 }}
            role="status"
            aria-live="polite"
            className="desk-toast fixed bottom-[86px] left-[calc(50%+128px)] z-40 -translate-x-1/2 flex items-center gap-2 rounded-full border border-[var(--border-strong)] bg-[var(--bg-canvas)] px-4 py-2 text-[13px] font-medium text-[var(--ink)] pointer-events-none"
          >
            {conv.toast.tone === 'success' && <CheckCircle size={16} weight="fill" className="text-[var(--success)]" />}
            {conv.toast.tone === 'error' && <WarningCircle size={16} weight="fill" className="text-[var(--danger)]" />}
            <span>{conv.toast.message}</span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowsClockwise,
  CheckCircle,
  Clock,
  FolderOpen,
  FolderSimplePlus,
  Funnel,
  Lightning,
  Play,
  Plus,
  Sparkle,
  Trash,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  FormatCategory,
  UserPreset,
  WatchActivityEvent,
  WatchFilterMode,
  WatchRule,
} from '../../shared/types';
import type { Lang } from '../i18n/strings';
import type { BackgroundSettings } from '../types/desktop';
import { formatRelativeTime } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { AnimatedCheckmark, EASE_EXPO_OUT, SPRING_FLUID, SPRING_TACTILE } from '../utils/motionConfig';

interface WatchFolderViewProps {
  userPresets: UserPreset[];
  lang: Lang;
  onActiveCountChange?: (activeCount: number) => void;
  onToast?: (msg: string, tone?: 'info' | 'success' | 'error') => void;
}

const POPULAR_TARGETS = [
  'webp',
  'jpg',
  'png',
  'avif',
  'pdf',
  'docx',
  'mp4',
  'mp3',
  'flac',
  'gif',
  'json',
  'xlsx',
  'zip',
  '7z',
];

const CATEGORY_OPTIONS: Array<{ id: FormatCategory; zh: string; en: string }> = [
  { id: 'image', zh: '图片', en: 'Image' },
  { id: 'document', zh: '文档 / PDF', en: 'Doc / PDF' },
  { id: 'video', zh: '视频', en: 'Video' },
  { id: 'audio', zh: '音频', en: 'Audio' },
  { id: 'data', zh: '表格 / 数据', en: 'Data' },
  { id: 'archive', zh: '压缩包', en: 'Archive' },
];

export function WatchFolderView({
  userPresets,
  lang,
  onActiveCountChange,
  onToast,
}: WatchFolderViewProps) {
  const [rules, setRules] = useState<WatchRule[]>([]);
  const [activity, setActivity] = useState<WatchActivityEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [creatingOpen, setCreatingOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [scanningId, setScanningId] = useState<string | null>(null);
  const [formError, setFormError] = useState('');
  const [background, setBackground] = useState<BackgroundSettings | null>(null);

  // Form state
  const [name, setName] = useState('');
  const [watchDir, setWatchDir] = useState('');
  const [outputDir, setOutputDir] = useState('');
  const [includeSubdirs, setIncludeSubdirs] = useState(false);
  const [filterMode, setFilterMode] = useState<WatchFilterMode>('category');
  const [categories, setCategories] = useState<FormatCategory[]>(['image']);
  const [extensionsRaw, setExtensionsRaw] = useState('png, jpg, heic');
  const [actionMode, setActionMode] = useState<'format' | 'preset'>('format');
  const [presetId, setPresetId] = useState('');
  const [targetFormat, setTargetFormat] = useState('webp');
  const [namingTemplate, setNamingTemplate] = useState('');

  const fetchRules = useCallback(async () => {
    try {
      const res = await fetch('/api/watch/rules');
      if (!res.ok) return;
      const data = (await res.json()) as { rules?: WatchRule[]; activity?: WatchActivityEvent[] };
      const nextRules = Array.isArray(data.rules) ? data.rules : [];
      setRules(nextRules);
      setActivity(Array.isArray(data.activity) ? data.activity : []);
      onActiveCountChange?.(nextRules.filter((r) => r.enabled).length);
    } catch {
      // ignore transient poll failure
    } finally {
      setLoading(false);
    }
  }, [onActiveCountChange]);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules]);

  useEffect(() => {
    void window.morphoDesktop?.getBackgroundSettings().then(setBackground);
  }, []);

  const updateBackground = async (patch: Partial<BackgroundSettings>) => {
    soundEngine.playClick(560);
    const next = await window.morphoDesktop?.updateBackgroundSettings(patch);
    if (next) setBackground(next);
  };

  // Live SSE activity stream
  useEffect(() => {
    let es: EventSource | null = null;
    try {
      es = new EventSource('/api/watch/events');
      es.onmessage = (e) => {
        try {
          const ev = JSON.parse(e.data) as WatchActivityEvent;
          setActivity((prev) => [ev, ...prev.filter((x) => x.id !== ev.id)].slice(0, 60));
          if (ev.status === 'done') soundEngine.playComplete();
          // Folder events (no output) also change what a rule card has to show
          if (ev.status === 'done' || ev.status === 'error' || ev.status === 'detected') void fetchRules();
        } catch {}
      };
    } catch {}
    return () => {
      es?.close();
    };
  }, [fetchRules]);

  const activeCount = useMemo(() => rules.filter((r) => r.enabled).length, [rules]);
  const totalProcessed = useMemo(
    () => rules.reduce((sum, r) => sum + (r.processedCount || 0), 0),
    [rules]
  );

  const pickFolder = async (setter: (val: string) => void) => {
    soundEngine.playClick(540);
    if (window.morphoDesktop?.openFolder) {
      const picked = await window.morphoDesktop.openFolder();
      if (picked) setter(picked);
    }
  };

  const toggleCategory = (cat: FormatCategory) => {
    soundEngine.playClick(560);
    setCategories((prev) =>
      prev.includes(cat) ? (prev.length > 1 ? prev.filter((c) => c !== cat) : prev) : [...prev, cat]
    );
  };

  const handleCreateRule = async () => {
    setFormError('');
    if (!name.trim()) {
      setFormError(lang === 'zh' ? '请填写监控规则名称' : 'Please enter a rule name');
      return;
    }
    if (!watchDir.trim()) {
      setFormError(lang === 'zh' ? '请填写或选择要监控的本地文件夹路径' : 'Please select a folder path to watch');
      return;
    }
    if (actionMode === 'preset' && !presetId) {
      setFormError(lang === 'zh' ? '请选择要绑定的个人预设' : 'Please choose a user preset');
      return;
    }

    setSubmitting(true);
    try {
      const extensions =
        filterMode === 'extensions'
          ? extensionsRaw
              .split(/[,;\s]+/)
              .map((s) => s.trim().toLowerCase().replace(/^\.+/, ''))
              .filter(Boolean)
          : undefined;

      const res = await fetch('/api/watch/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          watchDir: watchDir.trim(),
          outputDir: outputDir.trim() || undefined,
          enabled: true,
          includeSubdirs,
          filterMode,
          categories: filterMode === 'category' ? categories : undefined,
          extensions,
          presetId: actionMode === 'preset' ? presetId : undefined,
          targetFormat: actionMode === 'format' ? targetFormat : undefined,
          namingTemplate: namingTemplate.trim() || undefined,
        }),
      });
      const data = (await res.json()) as { rule?: WatchRule; error?: string };
      if (!res.ok || !data.rule) {
        throw new Error(data.error || '创建失败');
      }
      soundEngine.playComplete();
      setCreatingOpen(false);
      setName('');
      setWatchDir('');
      setOutputDir('');
      setNamingTemplate('');
      await fetchRules();
      onToast?.(
        lang === 'zh' ? `已启动监控规则「${data.rule.name}」` : `Watch rule "${data.rule.name}" started`,
        'success'
      );
    } catch (err) {
      setFormError(err instanceof Error ? err.message : '创建监控规则失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleRule = async (rule: WatchRule) => {
    soundEngine.playClick(580);
    try {
      const res = await fetch(`/api/watch/rules/${encodeURIComponent(rule.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !rule.enabled }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || (lang === 'zh' ? '更新规则失败' : 'Could not update the rule'));
      }
      await fetchRules();
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '更新规则失败', 'error');
    }
  };

  const handleScanNow = async (rule: WatchRule) => {
    if (scanningId) return;
    soundEngine.playClick(600);
    setScanningId(rule.id);
    try {
      const res = await fetch(`/api/watch/rules/${encodeURIComponent(rule.id)}/scan`, {
        method: 'POST',
      });
      const data = (await res.json()) as { events?: WatchActivityEvent[]; error?: string };
      if (!res.ok) throw new Error(data.error || '扫描失败');
      const doneCnt = (data.events || []).filter((e) => e.status === 'done').length;
      await fetchRules();
      onToast?.(
        doneCnt > 0
          ? lang === 'zh'
            ? `已自动转换目录中 ${doneCnt} 个文件`
            : `Converted ${doneCnt} file(s) from folder`
          : lang === 'zh'
            ? '扫描完成，暂无待处理的新文件'
            : 'Scan complete — no new eligible files',
        doneCnt > 0 ? 'success' : 'info'
      );
    } catch (err) {
      onToast?.(err instanceof Error ? err.message : '扫描失败', 'error');
    } finally {
      setScanningId(null);
    }
  };

  const handleDeleteRule = async (rule: WatchRule) => {
    soundEngine.playClick(420);
    try {
      const res = await fetch(`/api/watch/rules/${encodeURIComponent(rule.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        await fetchRules();
        onToast?.(lang === 'zh' ? `已移除监控规则「${rule.name}」` : `Deleted "${rule.name}"`, 'info');
      }
    } catch {}
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-canvas)] px-8 py-6 [scrollbar-gutter:stable]">
      <div className="mx-auto max-w-[960px] space-y-6 pb-8">
        {/* Top Editorial Header */}
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex items-center gap-2.5">
              <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--ink)]">
                {lang === 'zh' ? '自动监控文件夹' : 'Watch Folder Automation'}
              </h1>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                  activeCount > 0
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : 'bg-[var(--bg-surface)] text-[var(--ink-3)]'
                }`}
              >
                <span className="relative flex h-2 w-2">
                  {activeCount > 0 && (
                    <span className="morpho-radar-ring absolute inset-0 rounded-full bg-[var(--success)]" />
                  )}
                  <span
                    className={`relative inline-flex h-2 w-2 rounded-full ${
                      activeCount > 0 ? 'bg-[var(--success)]' : 'bg-[var(--ink-3)]/50'
                    }`}
                  />
                </span>
                <span>
                  {activeCount > 0
                    ? lang === 'zh'
                      ? `${activeCount} 条监控运行中`
                      : `${activeCount} Watching`
                    : lang === 'zh'
                      ? '待命中'
                      : 'Idle'}
                </span>
              </span>
            </div>
            <p className="text-[13.5px] text-[var(--ink-2)]">
              {lang === 'zh'
                ? '像静默的本地自动化哨兵：新文件落入指定目录并写稳后，自动按规则或个人预设完成转换并防止死循环。'
                : 'Drop files into a watched folder and let Morpho automatically convert them in the background with write-stability and loop protection.'}
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            {totalProcessed > 0 && (
              <span className="font-mono-tech rounded-full border border-[var(--border)] bg-[var(--bg-panel)] px-3 py-1.5 text-[12px] text-[var(--ink-2)]">
                {lang === 'zh' ? `累计自动处理 ${totalProcessed} 个` : `${totalProcessed} auto-converted`}
              </span>
            )}
            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              onClick={() => {
                soundEngine.playClick(560);
                setFormError('');
                setCreatingOpen((v) => !v);
              }}
              className="desk-btn-accent flex h-10 items-center gap-1.5 rounded-full px-5 text-[13.5px] font-semibold cursor-pointer shadow-xs"
            >
              {creatingOpen ? <X size={15} weight="bold" /> : <Plus size={15} weight="bold" />}
              <span>
                {creatingOpen
                  ? lang === 'zh'
                    ? '收起新建'
                    : 'Close Builder'
                  : lang === 'zh'
                    ? '新建监控规则'
                    : 'New Watch Rule'}
              </span>
            </motion.button>
          </div>
        </div>

        {background && (
          <div className="desk-card flex flex-wrap items-center gap-x-6 gap-y-2 rounded-2xl px-4.5 py-3 text-[12.5px] text-[var(--ink-2)]">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={background.keepWatching}
                onChange={(e) => void updateBackground({ keepWatching: e.target.checked })}
                className="accent-[var(--accent)]"
              />
              <span>
                {lang === 'zh'
                  ? '关闭窗口后继续在后台监控（缩到系统托盘）'
                  : 'Keep watching after the window is closed (stays in the tray)'}
              </span>
            </label>
            {background.canOpenAtLogin && (
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={background.openAtLogin}
                  onChange={(e) => void updateBackground({ openAtLogin: e.target.checked })}
                  className="accent-[var(--accent)]"
                />
                <span>{lang === 'zh' ? '开机时在后台自动启动' : 'Start in the background at login'}</span>
              </label>
            )}
          </div>
        )}

        {/* Collapsible New Watch Rule Builder */}
        <AnimatePresence initial={false}>
          {creatingOpen && (
            <motion.div
              key="watch-builder"
              initial={{ height: 0, opacity: 0, y: -6 }}
              animate={{ height: 'auto', opacity: 1, y: 0 }}
              exit={{ height: 0, opacity: 0, y: -6 }}
              transition={{ duration: 0.26, ease: EASE_EXPO_OUT }}
              className="overflow-hidden"
            >
              <div className="desk-card rounded-2xl border-[var(--accent-border)] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                      <FolderSimplePlus size={18} weight="duotone" />
                    </span>
                    <div>
                      <h2 className="text-[14.5px] font-semibold text-[var(--ink)]">
                        {lang === 'zh' ? '配置新文件夹监控哨兵' : 'Configure New Folder Watcher'}
                      </h2>
                      <p className="text-[12px] text-[var(--ink-3)]">
                        {lang === 'zh'
                          ? '内置写入稳定度检测，不会误处理未下载完成的临时文件；输出目录自动隔离，绝不死循环。'
                          : 'Built-in write-stability check ignores partial downloads and isolates outputs to prevent infinite loops.'}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
                  <label className="space-y-1.5">
                    <span className="block text-[12px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '规则名称' : 'Rule Name'}
                    </span>
                    <input
                      type="text"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder={lang === 'zh' ? '例如：截图自动转 WebP 压缩' : 'e.g. Screenshots to WebP'}
                      className="desk-input h-9.5 w-full rounded-xl px-3 text-[13px]"
                    />
                  </label>

                  <label className="space-y-1.5">
                    <span className="block text-[12px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '输出命名模板（可选）' : 'Naming Template (Optional)'}
                    </span>
                    <input
                      type="text"
                      value={namingTemplate}
                      onChange={(e) => setNamingTemplate(e.target.value)}
                      placeholder="{name}_{date}"
                      className="desk-input font-mono-tech h-9.5 w-full rounded-xl px-3 text-[12.5px]"
                    />
                  </label>

                  <div className="space-y-1.5">
                    <span className="block text-[12px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '监控源目录路径' : 'Watched Source Folder'}
                    </span>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={watchDir}
                        onChange={(e) => setWatchDir(e.target.value)}
                        placeholder={lang === 'zh' ? '输入或选择本地文件夹路径...' : 'Absolute folder path...'}
                        className="desk-input font-mono-tech h-9.5 min-w-0 flex-1 rounded-xl px-3 text-[12.5px]"
                      />
                      {window.morphoDesktop && (
                        <button
                          type="button"
                          onClick={() => void pickFolder(setWatchDir)}
                          className="desk-btn flex h-9.5 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-medium cursor-pointer"
                        >
                          <FolderOpen size={15} className="text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '选择' : 'Browse'}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <span className="block text-[12px] font-medium text-[var(--ink-2)]">
                      {lang === 'zh' ? '输出目录（留空则自动建 Morpho Output 子目录）' : 'Output Folder (Defaults to Morpho Output subfolder)'}
                    </span>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={outputDir}
                        onChange={(e) => setOutputDir(e.target.value)}
                        placeholder={lang === 'zh' ? '默认：<监控目录>/Morpho Output' : 'Default: <watchDir>/Morpho Output'}
                        className="desk-input font-mono-tech h-9.5 min-w-0 flex-1 rounded-xl px-3 text-[12.5px]"
                      />
                      {window.morphoDesktop && (
                        <button
                          type="button"
                          onClick={() => void pickFolder(setOutputDir)}
                          className="desk-btn flex h-9.5 shrink-0 items-center gap-1.5 rounded-xl px-3 text-[12.5px] font-medium cursor-pointer"
                        >
                          <FolderOpen size={15} className="text-[var(--accent)]" />
                          <span>{lang === 'zh' ? '选择' : 'Browse'}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* Filter Mode & Target / Preset Binding */}
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 rounded-xl border border-[var(--border)] bg-[var(--bg-panel)] p-3.5">
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                        <Funnel size={14} className="text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '触发文件过滤' : 'Incoming File Filter'}</span>
                      </span>
                      <label className="flex items-center gap-1.5 text-[11.5px] text-[var(--ink-2)] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={includeSubdirs}
                          onChange={(e) => setIncludeSubdirs(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{lang === 'zh' ? '含子文件夹' : 'Subfolders'}</span>
                      </label>
                    </div>

                    <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
                      {(
                        [
                          { id: 'all', zh: '全部支持格式', en: 'All' },
                          { id: 'category', zh: '按类别', en: 'Category' },
                          { id: 'extensions', zh: '指定后缀', en: 'Extensions' },
                        ] as Array<{ id: WatchFilterMode; zh: string; en: string }>
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            soundEngine.playClick(560);
                            setFilterMode(m.id);
                          }}
                          className={`rounded-md px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                            filterMode === m.id
                              ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs'
                              : 'text-[var(--ink-2)]'
                          }`}
                        >
                          {lang === 'zh' ? m.zh : m.en}
                        </button>
                      ))}
                    </div>

                    {filterMode === 'category' && (
                      <div className="flex flex-wrap gap-1.5">
                        {CATEGORY_OPTIONS.map((c) => {
                          const active = categories.includes(c.id);
                          return (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => toggleCategory(c.id)}
                              className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {lang === 'zh' ? c.zh : c.en}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {filterMode === 'extensions' && (
                      <input
                        type="text"
                        value={extensionsRaw}
                        onChange={(e) => setExtensionsRaw(e.target.value)}
                        placeholder="png, jpg, heic, pdf"
                        className="desk-input font-mono-tech h-8.5 w-full rounded-lg px-2.5 text-[12px]"
                      />
                    )}
                  </div>

                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--ink)]">
                        <Lightning size={14} className="text-[var(--accent)]" />
                        <span>{lang === 'zh' ? '自动执行动作' : 'Conversion Action'}</span>
                      </span>
                      <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg-surface)] p-0.5">
                        <button
                          type="button"
                          onClick={() => setActionMode('format')}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                            actionMode === 'format'
                              ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs'
                              : 'text-[var(--ink-2)]'
                          }`}
                        >
                          {lang === 'zh' ? '指定格式' : 'Format'}
                        </button>
                        <button
                          type="button"
                          disabled={userPresets.length === 0}
                          onClick={() => {
                            setActionMode('preset');
                            if (!presetId && userPresets[0]) setPresetId(userPresets[0].id);
                          }}
                          className={`rounded-md px-2 py-0.5 text-[11px] font-medium cursor-pointer disabled:opacity-40 ${
                            actionMode === 'preset'
                              ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs'
                              : 'text-[var(--ink-2)]'
                          }`}
                        >
                          {lang === 'zh' ? `绑定预设 (${userPresets.length})` : `Preset (${userPresets.length})`}
                        </button>
                      </div>
                    </div>

                    {actionMode === 'preset' && userPresets.length > 0 ? (
                      <select
                        value={presetId}
                        onChange={(e) => setPresetId(e.target.value)}
                        className="desk-input h-9 w-full rounded-lg px-2.5 text-[12.5px]"
                      >
                        {userPresets.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} → {p.targetFormat.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {POPULAR_TARGETS.map((fmt) => {
                          const active = targetFormat === fmt;
                          return (
                            <button
                              key={fmt}
                              type="button"
                              onClick={() => {
                                soundEngine.playClick(580);
                                setTargetFormat(fmt);
                              }}
                              className={`font-mono-tech rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors cursor-pointer ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {fmt.toUpperCase()}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {formError && (
                  <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--danger)]">
                    <WarningCircle size={15} weight="fill" />
                    <span>{formError}</span>
                  </p>
                )}

                <div className="flex items-center justify-end gap-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setCreatingOpen(false)}
                    className="desk-btn h-9 rounded-full px-4 text-[13px] font-medium cursor-pointer"
                  >
                    {lang === 'zh' ? '取消' : 'Cancel'}
                  </button>
                  <motion.button
                    whileTap={{ scale: 0.97 }}
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleCreateRule()}
                    className="desk-btn-accent flex h-9 items-center gap-1.5 rounded-full px-5 text-[13px] font-semibold cursor-pointer"
                  >
                    <Play size={14} weight="fill" />
                    <span>
                      {submitting
                        ? lang === 'zh'
                          ? '启动中...'
                          : 'Starting...'
                        : lang === 'zh'
                          ? '保存并开启监控'
                          : 'Save & Start Watching'}
                    </span>
                  </motion.button>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Active Watch Rules Grid */}
        {loading ? (
          <div className="desk-card rounded-2xl p-10 text-center text-[13.5px] text-[var(--ink-3)]">
            {lang === 'zh' ? '正在同步本地监控状态...' : 'Syncing watch rules...'}
          </div>
        ) : rules.length === 0 ? (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={SPRING_FLUID}
            className="desk-card flex flex-col items-center justify-center rounded-2xl px-8 py-14 text-center"
          >
            <div className="relative mb-5 flex h-14 w-14 items-center justify-center">
              <span className="morpho-radar-ring absolute inset-0 rounded-2xl border border-[var(--accent)]/40" />
              <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl border border-[var(--border)] bg-[var(--bg-panel)] text-[var(--accent)]">
                <FolderSimplePlus size={26} weight="duotone" />
              </div>
            </div>
            <h2 className="font-display text-[18px] font-bold text-[var(--ink)]">
              {lang === 'zh' ? '尚未配置任何监控目录' : 'No Watch Folders Configured'}
            </h2>
            <p className="mt-1.5 max-w-[48ch] text-[13.5px] text-[var(--ink-2)]">
              {lang === 'zh'
                ? '例如将「微信接收文件 / 截图目录 / 下载目录」设为自动哨兵，一旦出现新图片或扫描件，Morpho 静默在本地完成格式转换与瘦身。'
                : 'Point Morpho at your Screenshots, Downloads, or Scanner drop folder to automatically convert new files offline in the background.'}
            </p>
            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              onClick={() => {
                soundEngine.playClick(560);
                setCreatingOpen(true);
              }}
              className="desk-btn-primary mt-6 flex h-10 items-center gap-2 rounded-full px-6 text-[13.5px] font-medium cursor-pointer"
            >
              <Plus size={15} weight="bold" />
              <span>{lang === 'zh' ? '创建第一条监控规则' : 'Create Your First Watch Rule'}</span>
            </motion.button>
          </motion.div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5">
            <AnimatePresence initial={false}>
              {rules.map((rule) => {
                const isScanning = scanningId === rule.id;
                const boundPreset = rule.presetId
                  ? userPresets.find((p) => p.id === rule.presetId)
                  : undefined;
                const problem =
                  rule.state === 'folder-missing'
                    ? lang === 'zh'
                      ? '监控目录不可用（被移走或磁盘未连接），恢复后会自动继续'
                      : 'Watched folder is unavailable. Watching resumes when it is back.'
                    : rule.state === 'preset-missing'
                      ? lang === 'zh'
                        ? '绑定的预设已被删除，请重新建立这条规则'
                        : 'The bound preset was deleted. Please create this rule again.'
                      : '';

                return (
                  <motion.div
                    key={rule.id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.98 }}
                    transition={SPRING_FLUID}
                    className={`desk-card rounded-2xl p-4.5 transition-colors ${
                      rule.enabled ? 'border-[var(--border-strong)]' : 'opacity-80'
                    }`}
                  >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex min-w-[260px] flex-1 items-start gap-3.5">
                        {/* Live Radar Indicator */}
                        <div className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-panel)]">
                          {rule.enabled && !problem && (
                            <span className="morpho-radar-ring absolute inset-1 rounded-lg border border-[var(--success)]/45" />
                          )}
                          <span
                            className={`h-2.5 w-2.5 rounded-full ${
                              problem ? 'bg-[var(--danger)]' : rule.enabled ? 'bg-[var(--success)]' : 'bg-[var(--ink-3)]/45'
                            }`}
                          />
                        </div>

                        <div className="min-w-0 flex-1 space-y-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="truncate text-[15px] font-semibold text-[var(--ink)]">
                              {rule.name}
                            </h3>
                            <span className="font-mono-tech rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                              → {rule.targetFormat.toUpperCase()}
                            </span>
                            {boundPreset && (
                              <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)]">
                                <Sparkle size={11} className="text-[var(--accent)]" />
                                <span>{boundPreset.name}</span>
                              </span>
                            )}
                            <span className="font-mono-tech text-[11.5px] text-[var(--ink-3)]">
                              {rule.filterMode === 'all'
                                ? lang === 'zh'
                                  ? '全部格式'
                                  : 'All formats'
                                : rule.filterMode === 'category'
                                  ? (rule.categories || []).join(', ').toUpperCase()
                                  : (rule.extensions || []).map((e) => `.${e}`).join(' ')}
                            </span>
                          </div>

                          <div className="space-y-0.5 text-[12px] text-[var(--ink-2)]">
                            <p className="truncate font-mono-tech" title={rule.watchDir}>
                              <span className="text-[var(--ink-3)]">{lang === 'zh' ? '监听：' : 'In: '}</span>
                              {rule.watchDir}
                            </p>
                            <p className="truncate font-mono-tech" title={rule.outputDir || `${rule.watchDir}/Morpho Output`}>
                              <span className="text-[var(--ink-3)]">{lang === 'zh' ? '输出：' : 'Out: '}</span>
                              {rule.outputDir || `${rule.watchDir}/Morpho Output`}
                            </p>
                          </div>

                          {problem && (
                            <p className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--danger)]">
                              <WarningCircle size={14} weight="fill" />
                              <span>{problem}</span>
                            </p>
                          )}

                          <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[11.5px] text-[var(--ink-3)]">
                            <span className="font-mono-tech">
                              {lang === 'zh'
                                ? `已自动处理 ${rule.processedCount} 个文件`
                                : `${rule.processedCount} processed`}
                            </span>
                            {rule.lastTriggeredAt && (
                              <span className="flex items-center gap-1">
                                <Clock size={12} />
                                <span>{formatRelativeTime(rule.lastTriggeredAt, lang)}</span>
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      {/* Right Controls */}
                      <div className="flex shrink-0 items-center gap-2">
                        <motion.button
                          whileTap={{ scale: 0.96 }}
                          type="button"
                          disabled={isScanning}
                          onClick={() => void handleScanNow(rule)}
                          className="desk-btn flex h-8.5 items-center gap-1.5 rounded-xl px-3 text-[12px] font-medium cursor-pointer"
                        >
                          <ArrowsClockwise
                            size={14}
                            className={isScanning ? 'animate-spin text-[var(--accent)]' : 'text-[var(--ink-2)]'}
                          />
                          <span>{isScanning ? (lang === 'zh' ? '扫描中...' : 'Scanning...') : lang === 'zh' ? '立即扫描' : 'Scan Now'}</span>
                        </motion.button>

                        {window.morphoDesktop && (
                          <button
                            type="button"
                            onClick={() =>
                              window.morphoDesktop?.openPath(
                                rule.outputDir || `${rule.watchDir}/Morpho Output`
                              )
                            }
                            title={lang === 'zh' ? '打开输出目录' : 'Open output directory'}
                            className="desk-btn flex h-8.5 w-8.5 items-center justify-center rounded-xl text-[var(--ink-2)] hover:text-[var(--accent)] cursor-pointer"
                          >
                            <FolderOpen size={15} />
                          </button>
                        )}

                        {/* Tactile Spring Toggle Switch */}
                        <button
                          type="button"
                          role="switch"
                          aria-checked={rule.enabled}
                          onClick={() => void handleToggleRule(rule)}
                          className={`relative flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors cursor-pointer ${
                            rule.enabled ? 'bg-[var(--success)]' : 'bg-[var(--slider-track)]'
                          }`}
                        >
                          <motion.span
                            layout
                            transition={SPRING_TACTILE}
                            className={`block h-5 w-5 rounded-full bg-white shadow-xs ${
                              rule.enabled ? 'ml-auto' : 'mr-auto'
                            }`}
                          />
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleDeleteRule(rule)}
                          title={lang === 'zh' ? '删除规则' : 'Delete rule'}
                          className="desk-ghost flex h-8.5 w-8.5 items-center justify-center rounded-xl text-[var(--ink-3)] hover:text-[var(--danger)] cursor-pointer"
                        >
                          <Trash size={15} />
                        </button>
                      </div>
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}

        {/* Real-Time Activity Timeline */}
        <section className="space-y-2.5 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '实时监控事件流' : 'Live Automation Feed'}
            </h2>
            <span className="font-mono-tech text-[11.5px] text-[var(--ink-3)]">
              SSE · {activity.length} {lang === 'zh' ? '条动态' : 'events'}
            </span>
          </div>

          <div className="desk-card divide-y divide-[var(--border)] overflow-hidden rounded-2xl">
            {activity.length === 0 ? (
              <div className="px-5 py-7 text-center text-[13px] text-[var(--ink-3)]">
                {lang === 'zh'
                  ? '暂无实时监控事件。向已开启监控的文件夹拖入新文件，或点击规则右侧「立即扫描」即可看到实时流转记录。'
                  : 'No live events yet. Drop a file into an active watch folder or click "Scan Now".'}
              </div>
            ) : (
              <AnimatePresence initial={false}>
                {activity.slice(0, 20).map((ev) => (
                  <motion.div
                    key={ev.id}
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18, ease: EASE_EXPO_OUT }}
                    className="flex flex-wrap items-center justify-between gap-3 px-4.5 py-3 text-[12.5px]"
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      {ev.status === 'done' ? (
                        <AnimatedCheckmark size={18} className="shrink-0 text-[var(--success)]" />
                      ) : ev.status === 'error' ? (
                        <WarningCircle size={18} weight="fill" className="shrink-0 text-[var(--danger)]" />
                      ) : ev.status === 'converting' ? (
                        <ArrowsClockwise size={16} className="shrink-0 animate-spin text-[var(--accent)]" />
                      ) : (
                        <CheckCircle size={16} className="shrink-0 text-[var(--ink-3)]" />
                      )}

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate font-medium text-[var(--ink)]">{ev.fileName}</span>
                          {ev.outputName && (
                            <span className="font-mono-tech truncate text-[11.5px] text-[var(--accent)]">
                              → {ev.outputName}
                            </span>
                          )}
                          <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 text-[10.5px] text-[var(--ink-3)]">
                            {ev.ruleName}
                          </span>
                        </div>
                        {ev.error && (
                          <p
                            className={`mt-0.5 text-[11.5px] ${
                              ev.status === 'error' ? 'text-[var(--danger)]' : 'text-[var(--ink-3)]'
                            }`}
                          >
                            {ev.error}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      {ev.status === 'done' && typeof ev.sizeDeltaPercent === 'number' && (
                        <span
                          className={`font-mono-tech text-[11.5px] font-semibold ${
                            ev.sizeDeltaPercent <= -1 ? 'text-[var(--success)]' : 'text-[var(--ink-2)]'
                          }`}
                        >
                          {ev.sizeDeltaPercent > 0 ? `+${ev.sizeDeltaPercent}%` : `${ev.sizeDeltaPercent}%`}
                        </span>
                      )}
                      {ev.durationMs !== undefined && (
                        <span className="font-mono-tech text-[11px] text-[var(--ink-3)]">
                          {ev.durationMs}ms
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--ink-3)]">
                        {formatRelativeTime(ev.timestamp, lang)}
                      </span>
                      {window.morphoDesktop && ev.savedPath && (
                        <button
                          type="button"
                          onClick={() => window.morphoDesktop?.revealInFolder(ev.savedPath!)}
                          className="text-[11.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                        >
                          {lang === 'zh' ? '定位' : 'Reveal'}
                        </button>
                      )}
                    </div>
                  </motion.div>
                ))}
              </AnimatePresence>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}

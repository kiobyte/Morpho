import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookmarkSimple,
  CheckCircle,
  Command,
  CursorClick,
  DownloadSimple,
  FolderOpen,
  Lightning,
  Moon,
  Palette,
  Sparkle,
  SpeakerHigh,
  SpeakerSlash,
  Sun,
  Tag,
  Translate,
  Trash,
  UploadSimple,
  WarningCircle,
} from '@phosphor-icons/react';
import type { EngineCapabilities, QuickConvertSettings, QuickHoldMode, UserPreset } from '../../shared/types';
import {
  DEFAULT_NAMING_TEMPLATE,
  NAMING_TEMPLATE_PRESETS,
  formatOutputFilename,
} from '../../shared/namingTemplate';
import { summarizePresetOptions } from '../../shared/presets';
import type { OutputMode } from '../hooks/useConverter';
import type { ThemeMode } from '../hooks/useTheme';
import type { Lang } from '../i18n/strings';
import { soundEngine } from '../utils/soundEngine';

interface SettingsViewProps {
  lang: Lang;
  onChangeLang: (lang: Lang) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  soundOn: boolean;
  onToggleSound: () => void;
  outputMode: OutputMode;
  customOutputDir: string;
  defaultOutputDir: string;
  namingTemplate: string;
  userPresets?: UserPreset[];
  capabilities: EngineCapabilities | null;
  quickSettings: QuickConvertSettings;
  onUpdateQuickSettings: (patch: Partial<QuickConvertSettings>) => Promise<void>;
  onTestQuickOverlay: () => Promise<void>;
  onChangeOutputMode: (mode: OutputMode) => void;
  onChangeNamingTemplate: (template: string) => void;
  onTogglePresetPin?: (preset: UserPreset) => Promise<void> | void;
  onDeletePreset?: (id: string) => Promise<void> | void;
  onImportPresets?: (rawPresets: unknown[]) => Promise<number>;
  onPickOutputFolder: () => void;
  onOpenOutputFolder: () => void;
  onRefreshCapabilities?: () => Promise<unknown>;
}

const SHORTCUT_PRESETS = ['Alt+Q', 'Alt+M', 'Ctrl+Shift+M', 'Alt+E'];

function keyEventToAccelerator(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');

  const key = e.key;
  if (['Control', 'Alt', 'Shift', 'Meta'].includes(key)) return null;
  if (mods.length === 0) return null; // Require at least one modifier key for global shortcut

  let normalized = '';
  if (/^[a-zA-Z0-9]$/.test(key)) {
    normalized = key.toUpperCase();
  } else if (/^F([1-9]|1[0-2])$/.test(key)) {
    normalized = key.toUpperCase();
  } else if (key === ' ') {
    normalized = 'Space';
  } else {
    return null;
  }

  return [...mods, normalized].join('+');
}

/**
 * Apple System Settings / Microsoft Fluent 2 style Save Path & Preferences view.
 * Uniform icon column alignment, aligned 3-row radio column, and fits cleanly above the fold.
 */
export function SettingsView({
  lang,
  onChangeLang,
  theme,
  onChangeTheme,
  soundOn,
  onToggleSound,
  outputMode,
  customOutputDir,
  defaultOutputDir,
  namingTemplate,
  userPresets = [],
  capabilities,
  quickSettings,
  onUpdateQuickSettings,
  onTestQuickOverlay,
  onChangeOutputMode,
  onChangeNamingTemplate,
  onTogglePresetPin,
  onDeletePreset,
  onImportPresets,
  onPickOutputFolder,
  onOpenOutputFolder,
  onRefreshCapabilities,
}: SettingsViewProps) {
  const [recordingKey, setRecordingKey] = useState(false);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const [ffmpegInstallMsg, setFfmpegInstallMsg] = useState('');
  const [installingSevenZip, setInstallingSevenZip] = useState(false);
  const [sevenZipInstallMsg, setSevenZipInstallMsg] = useState('');
  const [sevenZipInstallPct, setSevenZipInstallPct] = useState(0);
  const [presetMsg, setPresetMsg] = useState('');
  const presetFileInputRef = useRef<HTMLInputElement>(null);
  const [ffmpegInstallPct, setFfmpegInstallPct] = useState(0);

  const samplePreviewName = useMemo(
    () =>
      formatOutputFilename(namingTemplate, {
        originalName: 'poster.png',
        targetExt: 'webp',
        targetFormat: 'webp',
        sourceFormat: 'png',
        width: 1920,
        height: 1080,
        seq: 1,
      }),
    [namingTemplate]
  );

  const handleInstallFfmpeg = async () => {
    if (installingFfmpeg) return;
    setInstallingFfmpeg(true);
    setFfmpegInstallPct(5);
    setFfmpegInstallMsg(lang === 'zh' ? '正在准备下载官方 FFmpeg 静态包...' : 'Preparing FFmpeg download...');
    const poll = window.setInterval(async () => {
      try {
        const r = await fetch('/api/engines/install-ffmpeg/status');
        if (r.ok) {
          const st = (await r.json()) as { progress?: number; message?: string };
          if (typeof st.progress === 'number') setFfmpegInstallPct(st.progress);
          if (st.message) setFfmpegInstallMsg(st.message);
        }
      } catch {}
    }, 500);
    try {
      const r = await fetch('/api/engines/install-ffmpeg', { method: 'POST' });
      const data = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || !data.ok) throw new Error(data.error || '安装失败');
      setFfmpegInstallPct(100);
      setFfmpegInstallMsg(lang === 'zh' ? '独立 FFmpeg 引擎已安装就绪' : 'Managed FFmpeg ready');
      await onRefreshCapabilities?.();
    } catch (err) {
      setFfmpegInstallMsg(err instanceof Error ? err.message : '安装失败');
    } finally {
      window.clearInterval(poll);
      setInstallingFfmpeg(false);
    }
  };

  const handleInstallSevenZip = async () => {
    if (installingSevenZip) return;
    setInstallingSevenZip(true);
    setSevenZipInstallPct(8);
    setSevenZipInstallMsg(lang === 'zh' ? '正在下载官方 7-Zip 组件包...' : 'Downloading official 7-Zip...');
    const poll = window.setInterval(async () => {
      try {
        const r = await fetch('/api/engines/install-7zip/status');
        if (r.ok) {
          const st = (await r.json()) as { progress?: number; message?: string };
          if (typeof st.progress === 'number') setSevenZipInstallPct(st.progress);
          if (st.message) setSevenZipInstallMsg(st.message);
        }
      } catch {}
    }, 500);
    try {
      const r = await fetch('/api/engines/install-7zip', { method: 'POST' });
      const data = (await r.json()) as { ok?: boolean; error?: string };
      if (!r.ok || !data.ok) throw new Error(data.error || '安装失败');
      setSevenZipInstallPct(100);
      setSevenZipInstallMsg(lang === 'zh' ? '独立 7-Zip 引擎已就绪' : 'Managed 7-Zip ready');
      await onRefreshCapabilities?.();
    } catch (err) {
      setSevenZipInstallMsg(err instanceof Error ? err.message : '安装失败');
    } finally {
      window.clearInterval(poll);
      setInstallingSevenZip(false);
    }
  };

  useEffect(() => {
    if (!recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingKey(false);
        return;
      }
      const accel = keyEventToAccelerator(e);
      if (accel) {
        setRecordingKey(false);
        soundEngine.playSnap();
        void onUpdateQuickSettings({ shortcut: accel, enabled: true });
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onUpdateQuickSettings, recordingKey]);

  const ffmpegShort = capabilities?.ffmpegVersion
    ? capabilities.ffmpegVersion.match(/ffmpeg version\s+([^\s-]+)/i)?.[1]
    : undefined;

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-canvas)] px-8 py-6">
      <div className="mx-auto max-w-[800px] space-y-6 pb-6">
        <div>
          <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--ink)]">
            {lang === 'zh' ? '保存与偏好设置' : 'Save Location & Preferences'}
          </h1>
          <p className="mt-1 text-[13.5px] text-[var(--ink-2)]">
            {lang === 'zh'
              ? '设置转换完成后文件的默认写入位置、批量输出命名规则，以及应用外观与本机引擎状态。'
              : 'Configure output location, batch filename templates, and appearance.'}
          </p>
        </div>

        {/* Section 1: Output Save Location (All 3 rows share aligned right radio column) */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '转换后保存位置与命名规则' : 'Output Location & Naming'}
            </h2>
            <button
              type="button"
              onClick={onOpenOutputFolder}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
            >
              <FolderOpen size={14} />
              <span>{lang === 'zh' ? '打开默认输出目录' : 'Open Output Folder'}</span>
            </button>
          </div>

          <div className="desk-card divide-y divide-[var(--border)] overflow-hidden rounded-2xl">
            <div
              onClick={() => {
                soundEngine.playClick(540);
                onChangeOutputMode('source');
              }}
              className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5 hover:bg-[var(--bg-panel)] transition-colors"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '保存到源文件同目录（推荐）' : 'Same folder as source file'}
                </p>
                <p className="mt-0.5 text-[12.5px] text-[var(--ink-2)]">
                  {lang === 'zh'
                    ? '转换结果生成在原文件旁边，自动编号避免覆盖；无源路径的粘贴/示例文件将保存在默认目录。'
                    : 'Saves next to the original file; clipboard/virtual items fall back to default folder.'}
                </p>
              </div>
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                  outputMode === 'source' ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
                }`}
              >
                {outputMode === 'source' && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
              </span>
            </div>

            <div
              onClick={() => {
                soundEngine.playClick(540);
                onChangeOutputMode('default');
              }}
              className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5 hover:bg-[var(--bg-panel)] transition-colors"
            >
              <div className="min-w-0">
                <p className="text-[14px] font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '统一保存到默认输出文件夹' : 'Default Morpho output folder'}
                </p>
                <p className="mt-0.5 truncate font-mono-tech text-[12px] text-[var(--ink-3)]">
                  {defaultOutputDir || 'Documents\\Morpho Output'}
                </p>
              </div>
              <span
                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                  outputMode === 'default' ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
                }`}
              >
                {outputMode === 'default' && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
              </span>
            </div>

            <div
              onClick={() => {
                soundEngine.playClick(540);
                if (customOutputDir) onChangeOutputMode('custom');
                else onPickOutputFolder();
              }}
              className="flex cursor-pointer items-center justify-between gap-4 px-5 py-3.5 hover:bg-[var(--bg-panel)] transition-colors"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[14px] font-semibold text-[var(--ink)]">
                  {lang === 'zh' ? '保存到指定自定义目录' : 'Custom output directory'}
                </p>
                <p className="mt-0.5 truncate font-mono-tech text-[12px] text-[var(--ink-3)]">
                  {customOutputDir || (lang === 'zh' ? '点击右侧按钮选择一个固定输出文件夹' : 'Click browse to choose a fixed directory')}
                </p>
              </div>

              <div className="flex shrink-0 items-center gap-3.5">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onPickOutputFolder();
                  }}
                  className="desk-btn flex h-8.5 items-center gap-1.5 rounded-xl px-3.5 text-[12.5px] font-medium cursor-pointer"
                >
                  <FolderOpen size={15} className="text-[var(--accent)]" />
                  <span>{lang === 'zh' ? '选择文件夹...' : 'Browse...'}</span>
                </button>
                <span
                  className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 ${
                    outputMode === 'custom' ? 'border-[var(--accent)]' : 'border-[var(--border-strong)]'
                  }`}
                >
                  {outputMode === 'custom' && <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />}
                </span>
              </div>
            </div>

            {/* Batch Output Naming Template Row */}
            <div className="space-y-3 px-5 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Tag size={16} />
                  </span>
                  <div>
                    <p className="text-[14px] font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '批量输出文件名模板' : 'Batch Output Naming Template'}
                    </p>
                    <p className="text-[12px] text-[var(--ink-2)]">
                      {lang === 'zh'
                        ? '自动按模板重命名导出文件；非图像/视频文件会自动忽略宽高占位符。'
                        : 'Apply dynamic tokens to output filenames; non-visual files omit width/height cleanly.'}
                    </p>
                  </div>
                </div>
                {namingTemplate !== DEFAULT_NAMING_TEMPLATE && (
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(520);
                      onChangeNamingTemplate(DEFAULT_NAMING_TEMPLATE);
                    }}
                    className="text-[12px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    {lang === 'zh' ? '恢复默认' : 'Reset'}
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={namingTemplate}
                  onChange={(e) => onChangeNamingTemplate(e.target.value)}
                  placeholder="{name}"
                  className="desk-input font-mono-tech h-9 min-w-[240px] flex-1 rounded-xl px-3 text-[12.5px]"
                />
                <div className="flex items-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)]/65 px-3 py-1.5 text-[12px]">
                  <span className="text-[var(--ink-3)]">{lang === 'zh' ? '预览：' : 'Preview:'}</span>
                  <span className="font-mono-tech font-semibold text-[var(--ink)]">{samplePreviewName}</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {NAMING_TEMPLATE_PRESETS.map((p) => {
                  const active = namingTemplate.trim() === p.template;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        soundEngine.playClick(560);
                        onChangeNamingTemplate(p.template);
                      }}
                      className={`rounded-lg border px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--bg-panel)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                      }`}
                    >
                      <span>{lang === 'zh' ? p.labelZh : p.labelEn}</span>
                      <span className="ml-1.5 font-mono-tech text-[10.5px] opacity-75">{p.template}</span>
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
                <span>{lang === 'zh' ? '点击插入变量：' : 'Insert token:'}</span>
                {['{name}', '{width}x{height}', '{date}', '{time}', '{seq:03}', '{format}'].map((tok) => (
                  <button
                    key={tok}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(580);
                      const cur = namingTemplate.trim();
                      onChangeNamingTemplate(cur ? `${cur}_${tok}` : tok);
                    }}
                    className="kbd-chip hover:border-[var(--accent)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    {tok}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Section 1b: User Custom Presets Manager (Synced with Alt+Q Radial Wheel) */}
        <section className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
              {lang === 'zh'
                ? `用户自定义预设 (${userPresets.length})`
                : `User Custom Presets (${userPresets.length})`}
            </h2>
            <div className="flex items-center gap-1.5">
              <input
                ref={presetFileInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={async (e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file || !onImportPresets) return;
                  try {
                    const parsed = JSON.parse(await file.text());
                    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.presets) ? parsed.presets : null;
                    if (!arr) throw new Error('JSON 格式无效');
                    const count = await onImportPresets(arr);
                    soundEngine.playComplete();
                    setPresetMsg(lang === 'zh' ? `已导入 ${count} 条预设` : `Imported ${count} presets`);
                  } catch (err) {
                    setPresetMsg(err instanceof Error ? err.message : '导入失败');
                  }
                }}
              />
              {onImportPresets && (
                <button
                  type="button"
                  onClick={() => presetFileInputRef.current?.click()}
                  className="desk-btn inline-flex h-7.5 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium cursor-pointer"
                >
                  <UploadSimple size={13} />
                  <span>{lang === 'zh' ? '导入 JSON' : 'Import'}</span>
                </button>
              )}
              {userPresets.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick(560);
                    const blob = new Blob([JSON.stringify({ presets: userPresets }, null, 2)], {
                      type: 'application/json',
                    });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `morpho-presets-${new Date().toISOString().slice(0, 10)}.json`;
                    a.click();
                    setTimeout(() => URL.revokeObjectURL(url), 1000);
                    setPresetMsg(lang === 'zh' ? '已导出预设 JSON 文件' : 'Exported presets JSON');
                  }}
                  className="desk-btn inline-flex h-7.5 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium cursor-pointer"
                >
                  <DownloadSimple size={13} />
                  <span>{lang === 'zh' ? '导出 JSON' : 'Export'}</span>
                </button>
              )}
            </div>
          </div>

          <div className="desk-card divide-y divide-[var(--border)] overflow-hidden rounded-2xl">
            {userPresets.length === 0 ? (
              <div className="flex items-center gap-3.5 px-5 py-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-3)]">
                  <BookmarkSimple size={16} />
                </span>
                <div>
                  <p className="text-[13.5px] font-medium text-[var(--ink)]">
                    {lang === 'zh' ? '暂无已保存的个人预设' : 'No custom presets saved yet'}
                  </p>
                  <p className="mt-0.5 text-[12px] text-[var(--ink-3)]">
                    {lang === 'zh'
                      ? '在转换工作台展开任意文件的「高级参数」，点击「存为预设」即可复用并自动同步到 Alt+Q 悬浮转盘。'
                      : 'Open "Options" on any queued file and click "Save Preset" to reuse and pin to the Alt+Q radial wheel.'}
                  </p>
                </div>
              </div>
            ) : (
              userPresets.map((preset) => (
                <div key={preset.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                        {preset.name}
                      </span>
                      <span className="rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono-tech text-[10.5px] font-semibold text-[var(--accent)]">
                        {preset.targetFormat.toUpperCase()}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono-tech text-[11.5px] text-[var(--ink-3)]">
                      {summarizePresetOptions(preset, lang)}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {onTogglePresetPin && (
                      <button
                        type="button"
                        onClick={() => {
                          soundEngine.playClick(580);
                          void onTogglePresetPin(preset);
                        }}
                        className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                          preset.pinToQuickOverlay
                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-3)] hover:text-[var(--ink)]'
                        }`}
                      >
                        <Lightning size={13} weight={preset.pinToQuickOverlay ? 'fill' : 'regular'} />
                        <span>
                          {preset.pinToQuickOverlay
                            ? lang === 'zh'
                              ? '已固定 Alt+Q'
                              : 'Pinned Alt+Q'
                            : lang === 'zh'
                              ? '未固定'
                              : 'Unpinned'}
                        </span>
                      </button>
                    )}
                    {onDeletePreset && (
                      <button
                        type="button"
                        onClick={() => {
                          soundEngine.playClick(420);
                          void onDeletePreset(preset.id);
                        }}
                        className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--ink-3)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] transition-colors cursor-pointer"
                        title={lang === 'zh' ? '删除预设' : 'Delete preset'}
                      >
                        <Trash size={15} />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
            {presetMsg && (
              <div className="bg-[var(--bg-surface)]/50 px-5 py-2 text-[11.5px] font-medium text-[var(--accent)]">
                {presetMsg}
              </div>
            )}
          </div>
        </section>

        {/* Section 2: File Explorer Global Radial Quick-Convert */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
              {lang === 'zh' ? '文件资源管理器悬浮快转' : 'Explorer Quick-Convert Wheel'}
            </h2>
            {window.morphoDesktop && (
              <button
                type="button"
                onClick={() => {
                  soundEngine.playClick(600);
                  void onTestQuickOverlay();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] transition-colors cursor-pointer"
              >
                <Sparkle size={14} weight="fill" />
                <span>{lang === 'zh' ? '预览悬浮转盘效果' : 'Preview Radial Wheel'}</span>
              </button>
            )}
          </div>

          <div className="desk-card divide-y divide-[var(--border)] overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                  <Lightning size={17} weight="fill" />
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <p className="text-[14px] font-semibold text-[var(--ink)]">
                      {lang === 'zh' ? '启用资源管理器快捷键悬浮快转' : 'Enable Explorer Quick-Convert'}
                    </p>
                    {!window.morphoDesktop ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-3)] whitespace-nowrap">
                        {lang === 'zh' ? '仅桌面客户端可用' : 'Desktop App Only'}
                      </span>
                    ) : quickSettings.enabled ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
                          quickSettings.registered
                            ? 'bg-[var(--success-soft)] text-[var(--success)]'
                            : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                        }`}
                      >
                        {quickSettings.registered ? (
                          <>
                            <CheckCircle size={12} weight="fill" />
                            <span>{lang === 'zh' ? '全局已就绪' : 'Active'}</span>
                          </>
                        ) : (
                          <>
                            <WarningCircle size={12} weight="fill" />
                            <span>{lang === 'zh' ? '快捷键未注册' : 'Conflict'}</span>
                          </>
                        )}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-[var(--ink-2)]">
                    {lang === 'zh'
                      ? '在资源管理器或桌面选中文件后按住快捷键，选中文件周围将浮现常用目标格式，鼠标点击即直接转换到当前文件夹。'
                      : 'Select files in Explorer and hold the shortcut to summon common target formats around the file.'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                disabled={!window.morphoDesktop}
                aria-checked={Boolean(window.morphoDesktop && quickSettings.enabled)}
                onClick={() => {
                  soundEngine.playClick(580);
                  void onUpdateQuickSettings({ enabled: !quickSettings.enabled });
                }}
                className={`relative h-6 w-11 shrink-0 rounded-full transition-colors ${
                  !window.morphoDesktop
                    ? 'bg-[var(--slider-track)] opacity-50 cursor-not-allowed'
                    : quickSettings.enabled
                      ? 'bg-[var(--accent)] cursor-pointer'
                      : 'bg-[var(--slider-track)] cursor-pointer'
                }`}
              >
                <span
                  className={`block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                    window.morphoDesktop && quickSettings.enabled ? 'translate-x-5.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-2)]">
                  <Command size={17} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '呼出快捷键' : 'Trigger Shortcut'}
                  </p>
                  <p className="text-[12.5px] text-[var(--ink-2)]">
                    {lang === 'zh' ? '推荐左手单手按住，右手鼠标点选目标格式' : 'Easy to hold with left hand while clicking with mouse'}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {SHORTCUT_PRESETS.map((preset) => {
                  const active = quickSettings.shortcut.toLowerCase() === preset.toLowerCase() && !recordingKey;
                  return (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRecordingKey(false);
                        soundEngine.playClick(580);
                        void onUpdateQuickSettings({ shortcut: preset, enabled: true });
                      }}
                      className={`font-mono-tech rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
                        active
                          ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                          : 'border-[var(--border)] bg-[var(--bg-panel)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                      }`}
                    >
                      {preset}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => setRecordingKey((v) => !v)}
                  className={`rounded-lg border px-3 py-1.5 text-[12px] font-medium transition-colors cursor-pointer ${
                    recordingKey
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                      : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                  }`}
                >
                  {recordingKey
                    ? lang === 'zh'
                      ? '请按下组合键...'
                      : 'Press keys...'
                    : !SHORTCUT_PRESETS.some((p) => p.toLowerCase() === quickSettings.shortcut.toLowerCase())
                      ? quickSettings.shortcut
                      : lang === 'zh'
                        ? '自定义'
                        : 'Custom'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-2)]">
                  <CursorClick size={17} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '触发方式' : 'Hold Behavior'}
                  </p>
                  <p className="text-[12.5px] text-[var(--ink-2)]">
                    {quickSettings.holdMode === 'smart'
                      ? lang === 'zh'
                        ? '按住时展示转盘、点击立即转换、松开取消；轻按一下则保持显示等待点击。'
                        : 'Hold to peek and click to convert; quick tap pins open.'
                      : quickSettings.holdMode === 'hold'
                        ? lang === 'zh'
                          ? '仅在按住快捷键期间显示转盘，松开即关闭（点击开始转换后不受影响）。'
                          : 'Visible only while holding the shortcut.'
                        : lang === 'zh'
                          ? '按一次呼出转盘，点击转换、按 Esc 或再次按键关闭。'
                          : 'Press once to open, click or press Esc to close.'}
                  </p>
                </div>
              </div>

              <div className="inline-flex rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-1">
                {(
                  [
                    { id: 'smart', zh: '智能按住', en: 'Smart Hold' },
                    { id: 'hold', zh: '仅按住', en: 'Hold Only' },
                    { id: 'toggle', zh: '按键开关', en: 'Toggle' },
                  ] as Array<{ id: QuickHoldMode; zh: string; en: string }>
                ).map((mode) => (
                  <button
                    key={mode.id}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(560);
                      void onUpdateQuickSettings({ holdMode: mode.id });
                    }}
                    className={`rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                      quickSettings.holdMode === mode.id
                        ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs'
                        : 'text-[var(--ink-2)]'
                    }`}
                  >
                    {lang === 'zh' ? mode.zh : mode.en}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>

        {/* Section 3: Appearance & Language (Uniform Left Icon Column + Subtitles) */}
        <section className="space-y-2.5">
          <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
            {lang === 'zh' ? '外观与体验' : 'Appearance & Experience'}
          </h2>

          <div className="desk-card divide-y divide-[var(--border)] overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-2)]">
                  <Palette size={17} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '界面外观' : 'Theme'}
                  </p>
                  <p className="text-[12.5px] text-[var(--ink-2)]">
                    {lang === 'zh' ? '明亮清晰的浅色模式，或低疲劳深色工作室模式' : 'Daylight clarity or calm dark studio'}
                  </p>
                </div>
              </div>
              <div className="inline-flex shrink-0 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-1">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick(580);
                    onChangeTheme('light');
                  }}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    theme === 'light' ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)]'
                  }`}
                >
                  <Sun size={14} className="shrink-0" />
                  <span>{lang === 'zh' ? '浅色' : 'Light'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick(580);
                    onChangeTheme('dark');
                  }}
                  className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    theme === 'dark' ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)]'
                  }`}
                >
                  <Moon size={14} className="shrink-0" />
                  <span>{lang === 'zh' ? '深色' : 'Dark'}</span>
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-2)]">
                  <Translate size={17} />
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '显示语言' : 'Language'}
                  </p>
                  <p className="text-[12.5px] text-[var(--ink-2)]">
                    {lang === 'zh' ? '切换界面中文或英文显示文案' : 'Switch between Simplified Chinese and English'}
                  </p>
                </div>
              </div>
              <div className="inline-flex shrink-0 rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-1">
                {(['zh', 'en'] as const).map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(560);
                      onChangeLang(code);
                    }}
                    className={`rounded-lg px-3 py-1.5 text-[12.5px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                      lang === code ? 'bg-[var(--bg-canvas)] text-[var(--ink)] shadow-xs' : 'text-[var(--ink-2)]'
                    }`}
                  >
                    {code === 'zh' ? '简体中文' : 'English'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-4 px-5 py-3.5">
              <div className="flex items-center gap-3.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-surface)] text-[var(--ink-2)]">
                  {soundOn ? <SpeakerHigh size={17} /> : <SpeakerSlash size={17} />}
                </span>
                <div>
                  <p className="text-[14px] font-semibold text-[var(--ink)]">
                    {lang === 'zh' ? '轻触反馈音效' : 'Subtle UI Sound'}
                  </p>
                  <p className="text-[12.5px] text-[var(--ink-2)]">
                    {lang === 'zh' ? '按钮点击与转换完成时播放轻柔提示音' : 'Soft audio cue on click and completion'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={soundOn}
                onClick={onToggleSound}
                className={`relative h-6 w-11 rounded-full transition-colors cursor-pointer ${
                  soundOn ? 'bg-[var(--accent)]' : 'bg-[var(--slider-track)]'
                }`}
              >
                <span
                  className={`block h-5 w-5 rounded-full bg-white shadow-xs transition-transform ${
                    soundOn ? 'translate-x-5.5' : 'translate-x-0.5'
                  }`}
                />
              </button>
            </div>
          </div>
        </section>

        {/* Section 3: Local Engine Diagnostics (with Managed FFmpeg auto-installer & GPU encoder telemetry) */}
        <section className="space-y-2.5">
          <h2 className="text-[13.5px] font-semibold text-[var(--ink)]">
            {lang === 'zh' ? '本地转换引擎状态' : 'Local Conversion Engines'}
          </h2>
          <div className="grid grid-cols-2 gap-3">
            {[
              { name: 'Sharp (libvips)', desc: lang === 'zh' ? '高清图像编解码与缩放' : 'Fast native image pipeline', ok: true, badge: '' },
              {
                name: ffmpegShort ? `FFmpeg ${ffmpegShort}` : 'FFmpeg',
                desc: capabilities?.ffmpegAvailable
                  ? capabilities.hwEncoders && capabilities.hwEncoders.length > 0
                    ? `${lang === 'zh' ? 'GPU 加速就绪：' : 'GPU Ready: '}${capabilities.hwEncoders
                        .map((h) => `${h.label} (${h.codecs.map((c) => c.toUpperCase()).join('/')})`)
                        .join(' · ')}`
                    : lang === 'zh'
                      ? '全系视频、动图与 12 种音频编码 (CPU 软编)'
                      : 'Video, GIF & 12 audio codecs (CPU)'
                  : lang === 'zh'
                    ? '未检测到系统 FFmpeg，点击下方一键自动配置独立版'
                    : 'Not found in PATH — install managed copy below',
                ok: Boolean(capabilities?.ffmpegAvailable),
                badge:
                  capabilities?.ffmpegSource === 'managed'
                    ? lang === 'zh'
                      ? '内置托管'
                      : 'Managed'
                    : capabilities?.ffmpegSource === 'bundled'
                      ? lang === 'zh'
                        ? '随包内嵌'
                        : 'Bundled'
                      : capabilities?.ffmpegSource === 'system'
                        ? 'System PATH'
                        : '',
                isFfmpeg: true,
              },
              { name: 'PDFium WASM', desc: lang === 'zh' ? 'PDF 高清栅格化、合并拆分与压缩' : 'PDF rendering, split & compression', ok: true, badge: '' },
              { name: 'Chromium Print / AST', desc: lang === 'zh' ? '中文字体 PDF 排版、Word 与表格解析' : 'CJK PDF print, DOCX & data AST', ok: Boolean(capabilities?.chromePdfAvailable), badge: '' },
              {
                name: '7-Zip (7z / RAR)',
                desc: capabilities?.sevenZipAvailable
                  ? capabilities.sevenZipVersion ||
                    (lang === 'zh' ? '支持 7z / RAR 解包与高压缩 7z 打包' : 'Supports 7z / RAR unpacking & 7z packing')
                  : lang === 'zh'
                    ? '未检测到 7-Zip，点击下方一键自动配置独立版 7-Zip'
                    : 'Not found — install managed 7-Zip below',
                ok: Boolean(capabilities?.sevenZipAvailable),
                badge:
                  capabilities?.sevenZipSource === 'managed'
                    ? lang === 'zh'
                      ? '内置托管'
                      : 'Managed'
                    : capabilities?.sevenZipSource === 'bundled'
                      ? lang === 'zh'
                        ? '随包内嵌'
                        : 'Bundled'
                      : capabilities?.sevenZipSource === 'system'
                        ? 'System PATH'
                        : '',
                isSevenZip: true,
              },
              {
                name:
                  capabilities?.ocrEngine === 'windows-ocr'
                    ? 'Windows.Media.Ocr'
                    : capabilities?.ocrEngine === 'tesseract'
                      ? 'Tesseract OCR'
                      : lang === 'zh'
                        ? '离线 OCR 引擎'
                        : 'Offline OCR',
                desc: capabilities?.ocrAvailable
                  ? `${lang === 'zh' ? '本地离线中英文字识别 · 可用语言：' : 'Offline OCR · Languages: '}${(capabilities.ocrLanguages || []).slice(0, 5).join(', ')}${
                      (capabilities.ocrLanguages || []).some((l) => /^(zh|chi_)/i.test(l))
                        ? ''
                        : lang === 'zh'
                          ? ' · 缺少中文识别包，图片里的中文无法识别'
                          : ' · No Chinese pack, Chinese text cannot be read'
                    }`
                  : lang === 'zh'
                    ? '未检测到 OCR 语言包（Windows 请添加系统语言包，Linux/macOS 可安装 tesseract）'
                    : 'No OCR language pack detected (add Windows language pack or tesseract)',
                ok: Boolean(capabilities?.ocrAvailable),
                badge:
                  capabilities?.ocrEngine === 'windows-ocr'
                    ? lang === 'zh'
                      ? 'Win 原生零体积'
                      : 'WinRT Native'
                    : capabilities?.ocrEngine === 'tesseract'
                      ? 'Local CLI'
                      : '',
              },
              {
                name: 'LibreOffice Bridge',
                desc: capabilities?.libreOfficeAvailable
                  ? capabilities.libreOfficeVersion ||
                    (lang === 'zh' ? '已解锁 PPTX / DOC / ODT 无头转换（RTF 已内置原生支持）' : 'PPTX / DOC / ODT headless bridge ready (RTF native)')
                  : lang === 'zh'
                    ? '可选组件：安装本机 LibreOffice 后自动解锁 PPTX / DOC / ODT（RTF 无需安装即可原生转换）'
                    : 'Optional: install LibreOffice locally to unlock PPTX / DOC / ODT (RTF works natively)',
                ok: Boolean(capabilities?.libreOfficeAvailable),
                badge: capabilities?.libreOfficeAvailable
                  ? 'Local Bridge'
                  : lang === 'zh'
                    ? '按需可选'
                    : 'Optional',
              },
              {
                name: 'Morpho Studio v2',
                desc:
                  lang === 'zh'
                    ? '多步可视化流水线、自动监控文件夹、个人预设同步与 morpho-cli 就绪'
                    : 'Visual multi-step pipelines, Watch Folder daemon, presets & morpho-cli ready',
                ok: true,
                badge: 'Built-in',
              },
            ].map((eng) => (
              <div
                key={eng.name}
                className="desk-card flex flex-col justify-between gap-2.5 rounded-xl px-4 py-3"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="font-mono-tech text-[13px] font-semibold text-[var(--ink)]">{eng.name}</p>
                      {eng.badge && (
                        <span className="rounded bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono-tech text-[10px] text-[var(--ink-3)]">
                          {eng.badge}
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--ink-2)]">{eng.desc}</p>
                  </div>
                  <CheckCircle
                    size={17}
                    weight="fill"
                    className={eng.ok ? 'shrink-0 text-[var(--success)]' : 'shrink-0 text-[var(--ink-3)]'}
                  />
                </div>

                {'isFfmpeg' in eng && eng.isFfmpeg && !eng.ok && (
                  <div className="space-y-1.5 border-t border-[var(--border)] pt-2">
                    <button
                      type="button"
                      disabled={installingFfmpeg}
                      onClick={handleInstallFfmpeg}
                      className="desk-btn-primary inline-flex h-7.5 items-center gap-1.5 rounded-lg px-3 text-[11.5px] font-medium cursor-pointer"
                    >
                      <DownloadSimple size={13} />
                      <span>
                        {installingFfmpeg
                          ? `${ffmpegInstallPct}%`
                          : lang === 'zh'
                            ? '一键自动配置独立 FFmpeg'
                            : 'Auto-Install Managed FFmpeg'}
                      </span>
                    </button>
                    {ffmpegInstallMsg && (
                      <p className="text-[11px] text-[var(--ink-3)]">{ffmpegInstallMsg}</p>
                    )}
                  </div>
                )}

                {'isSevenZip' in eng && eng.isSevenZip && !eng.ok && (
                  <div className="space-y-1.5 border-t border-[var(--border)] pt-2">
                    <button
                      type="button"
                      disabled={installingSevenZip}
                      onClick={handleInstallSevenZip}
                      className="desk-btn-primary inline-flex h-7.5 items-center gap-1.5 rounded-lg px-3 text-[11.5px] font-medium cursor-pointer"
                    >
                      <DownloadSimple size={13} />
                      <span>
                        {installingSevenZip
                          ? `${sevenZipInstallPct}%`
                          : lang === 'zh'
                            ? '一键自动配置 7-Zip 引擎'
                            : 'Auto-Install Managed 7-Zip'}
                      </span>
                    </button>
                    {sevenZipInstallMsg && (
                      <p className="text-[11px] text-[var(--ink-3)]">{sevenZipInstallMsg}</p>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}

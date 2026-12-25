import { useMemo, useState } from 'react';
import { motion } from 'motion/react';
import {
  BookmarkSimple,
  Check,
  Lightning,
  LockSimple,
  LockSimpleOpen,
  Sparkle,
  Stack,
  Trash,
  X,
} from '@phosphor-icons/react';
import { NumberField } from './NumberField';
import type {
  ConversionOptions,
  CropAspectPreset,
  CropGravity,
  FormatCategory,
  HardwareEncoderInfo,
  PdfCompressPreset,
  PdfSplitMode,
  UploadedFileItem,
  UserPreset,
  WatermarkPosition,
} from '../../shared/types';
import {
  audioBitratesFor,
  fitAudioBitrate,
  fitSampleRate,
  hasChannelChoice,
  sampleRatesFor,
  videoCodecsFor,
} from '../../shared/mediaLimits';
import { parsePdfPageRange } from '../../shared/pdfRange';
import { STARTER_PRESET_TEMPLATES, summarizePresetOptions } from '../../shared/presets';
import { DEFAULT_NAMING_TEMPLATE } from '../../shared/namingTemplate';
import type { Lang } from '../i18n/strings';
import { RotaryDial } from './RotaryDial';
import { soundEngine } from '../utils/soundEngine';
import { SPRING_POP } from '../utils/motionConfig';

interface ParameterConsoleProps {
  item: UploadedFileItem;
  hwEncoders?: HardwareEncoderInfo[];
  namingTemplate?: string;
  userPresets?: UserPreset[];
  sameCategoryCount?: number;
  conversionMap?: Record<string, string[]>;
  lang: Lang;
  onUpdateOptions: (patch: Partial<ConversionOptions>) => void;
  onApplyPreset?: (
    preset: Pick<UserPreset, 'name' | 'targetFormat' | 'options' | 'sourceCategories' | 'namingTemplate'>,
    scope: 'item' | 'category'
  ) => void;
  onCreatePreset?: (input: {
    name: string;
    description?: string;
    sourceCategories: FormatCategory[];
    targetFormat: string;
    options: Partial<ConversionOptions>;
    namingTemplate?: string;
    pinToQuickOverlay: boolean;
  }) => Promise<void> | void;
  onDeletePreset?: (id: string) => Promise<void> | void;
}

/** Single-select radio preset chip with tactile press detent */
function SegChip({
  label,
  title,
  active,
  onClick,
}: {
  label: string;
  title?: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <motion.button
      type="button"
      title={title}
      whileTap={{ scale: 0.96 }}
      onClick={() => {
        soundEngine.playClick(580);
        onClick();
      }}
      className={`rounded-md border px-2 py-1.5 text-center text-[11.5px] font-medium transition-colors cursor-pointer ${
        active
          ? 'border-[var(--accent)] bg-[var(--bg-active)] text-[var(--ink)]'
          : 'border-[var(--border)] bg-[var(--bg-surface)]/55 text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
      }`}
    >
      {label}
    </motion.button>
  );
}

/** Multi-select boolean toggle chip with spring-animated checkbox stamp */
function ToggleChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <motion.button
      type="button"
      role="checkbox"
      aria-checked={active}
      whileTap={{ scale: 0.97 }}
      onClick={() => {
        soundEngine.playClick(active ? 500 : 640);
        onClick();
      }}
      className={`flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11.5px] font-medium transition-colors cursor-pointer ${
        active
          ? 'border-[var(--border-strong)] bg-[var(--bg-active)] text-[var(--ink)]'
          : 'border-[var(--border)] bg-[var(--bg-surface)]/45 text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
      }`}
    >
      <span
        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border transition-colors ${
          active
            ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
            : 'border-[var(--border-strong)] bg-[var(--bg-canvas)]'
        }`}
      >
        {active && (
          <motion.span
            initial={{ scale: 0.5, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={SPRING_POP}
            className="flex items-center justify-center"
          >
            <Check size={9} weight="bold" />
          </motion.span>
        )}
      </span>
      <span className="truncate">{label}</span>
    </motion.button>
  );
}

export function ParameterConsole({
  item,
  hwEncoders = [],
  namingTemplate = DEFAULT_NAMING_TEMPLATE,
  userPresets = [],
  sameCategoryCount = 1,
  conversionMap,
  lang,
  onUpdateOptions,
  onApplyPreset,
  onCreatePreset,
  onDeletePreset,
}: ParameterConsoleProps) {
  const opts = item.options;
  const target = item.targetFormat;
  const [customDimsOpen, setCustomDimsOpen] = useState(false);
  const [lockAspect, setLockAspect] = useState(true);
  const [saveOpen, setSaveOpen] = useState(false);
  const [presetName, setPresetName] = useState('');
  const [pinToQuick, setPinToQuick] = useState(true);
  const [includeNaming, setIncludeNaming] = useState(false);
  const [savingPreset, setSavingPreset] = useState(false);

  const isImageTarget =
    ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'tga', 'ppm', 'qoi', 'jp2'].includes(target) &&
    item.category === 'image';
  const isPdfToImageTarget =
    (item.sourceFormat === 'pdf' || item.sourceFormat === 'html') &&
    ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'].includes(target);
  const pdfPageMode = opts.pdfPageMode ?? ((item.metadata?.pages ?? 1) > 8 ? 'pages' : 'stitch');
  const isPdfToolboxTarget = item.sourceFormat === 'pdf' && target === 'pdf';
  const isVideoFrameTarget =
    item.category === 'video' && ['png', 'jpg', 'bmp', 'tiff', 'avif', 'ico'].includes(target);
  const isVideoTarget =
    ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'apng', 'webp'].includes(target) &&
    item.category === 'video';
  const isAudioTarget = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'].includes(target);
  const isDataTarget = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'sql', 'ts', 'css'].includes(target);
  const isPdfOrHtmlTarget =
    (target === 'html' || (target === 'pdf' && item.sourceFormat !== 'pdf')) && item.category !== 'image';
  const isOcrTarget =
    (item.category === 'image' || item.sourceFormat === 'pdf') &&
    ['txt', 'md', 'docx'].includes(target);
  const isArchiveTarget = ['zip', 'targz', 'gz', '7z'].includes(target);

  const pdfTotalPages = item.metadata?.pages;
  const pdfRangePreview = useMemo(() => {
    if (!isPdfToolboxTarget || (opts.pdfOperation ?? 'compress') !== 'split') return null;
    if (!pdfTotalPages || pdfTotalPages < 1) return null;
    return parsePdfPageRange(opts.pdfPageRange, pdfTotalPages);
  }, [isPdfToolboxTarget, opts.pdfOperation, opts.pdfPageRange, pdfTotalPages]);

  const supportsRemux = isVideoTarget && ['mp4', 'mkv', 'mov', 'm4v', 'mpegts', 'flv'].includes(target);
  const videoCodecs = isVideoTarget ? videoCodecsFor(target) : [];
  const videoCodec = videoCodecs.includes(opts.videoCodec ?? 'auto') ? (opts.videoCodec ?? 'auto') : 'auto';
  const sampleRate = fitSampleRate(target, opts.sampleRate);
  const audioChannels = opts.channels === 'mono' ? 1 : 2;
  const audioBitrates = audioBitratesFor(target, sampleRate, audioChannels);
  const audioBitrate = fitAudioBitrate(target, opts.audioBitrate, sampleRate, audioChannels);
  const supportsGpuHw =
    isVideoTarget &&
    ['mp4', 'mkv', 'mov', 'm4v', 'flv', 'mpegts', 'webm'].includes(target) &&
    hwEncoders.length > 0;

  const qualityVal = opts.quality ?? 84;
  const qualityTier =
    qualityVal >= 92
      ? lang === 'zh'
        ? '无损近原图'
        : 'Near Lossless'
      : qualityVal >= 75
        ? lang === 'zh'
          ? '均衡'
          : 'Balanced'
        : lang === 'zh'
          ? '高压缩'
          : 'Compact';

  const origW = item.metadata?.width;
  const origH = item.metadata?.height;

  const handleCustomWidth = (w: number | undefined) => {
    if (w && lockAspect && origW && origH) {
      onUpdateOptions({ width: w, height: Math.max(1, Math.round((w / origW) * origH)), resizePercent: undefined });
    } else {
      onUpdateOptions({ width: w, resizePercent: undefined });
    }
  };

  const handleCustomHeight = (h: number | undefined) => {
    if (h && lockAspect && origW && origH) {
      onUpdateOptions({ height: h, width: Math.max(1, Math.round((h / origH) * origW)), resizePercent: undefined });
    } else {
      onUpdateOptions({ height: h, resizePercent: undefined });
    }
  };

  const allowedTargets = conversionMap?.[item.sourceFormat];
  const matchingUserPresets = useMemo(
    () =>
      userPresets.filter((p) => {
        if (p.sourceCategories.length > 0 && !p.sourceCategories.includes(item.category)) return false;
        if (allowedTargets && !allowedTargets.includes(p.targetFormat)) return false;
        return true;
      }),
    [allowedTargets, item.category, userPresets]
  );

  const matchingStarters = useMemo(
    () =>
      STARTER_PRESET_TEMPLATES.filter((t) => {
        if (!t.sourceCategories.includes(item.category)) return false;
        if (allowedTargets && !allowedTargets.includes(t.targetFormat)) return false;
        return true;
      }),
    [allowedTargets, item.category]
  );

  const handleSaveCurrentPreset = async () => {
    if (!onCreatePreset || savingPreset) return;
    const trimmed = presetName.trim();
    if (!trimmed) return;
    setSavingPreset(true);
    try {
      const cleanedOptions: Partial<ConversionOptions> = { ...opts };
      delete cleanedOptions.batchSeq;
      if (!includeNaming) delete cleanedOptions.namingTemplate;
      await onCreatePreset({
        name: trimmed,
        sourceCategories: [item.category],
        targetFormat: target,
        options: cleanedOptions,
        namingTemplate:
          includeNaming && namingTemplate.trim() && namingTemplate.trim() !== DEFAULT_NAMING_TEMPLATE
            ? namingTemplate.trim()
            : undefined,
        pinToQuickOverlay: pinToQuick,
      });
      soundEngine.playComplete();
      setPresetName('');
      setSaveOpen(false);
    } finally {
      setSavingPreset(false);
    }
  };

  return (
    <div className="space-y-3.5 border-t border-[var(--border)] pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[11px] font-semibold tracking-wide text-[var(--ink-3)]">
          {lang === 'zh' ? '参数调谐' : 'PARAMETERS'}
        </span>
        <div className="flex items-center gap-2">
          {onCreatePreset && (
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick(580);
                setSaveOpen((v) => {
                  const next = !v;
                  if (next && !presetName) {
                    setPresetName(
                      lang === 'zh'
                        ? `${target.toUpperCase()} 常用方案`
                        : `${target.toUpperCase()} Preset`
                    );
                  }
                  return next;
                });
              }}
              className={`inline-flex h-6.5 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors cursor-pointer ${
                saveOpen
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'border-[var(--border)] bg-[var(--bg-surface)]/70 text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
              }`}
            >
              <BookmarkSimple size={12} weight={saveOpen ? 'fill' : 'regular'} />
              <span>{lang === 'zh' ? '存为预设' : 'Save Preset'}</span>
            </button>
          )}
          <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
            {target.toUpperCase()}
          </span>
        </div>
      </div>

      {/* Inline Save Current Configuration as Reusable User Preset */}
      {saveOpen && onCreatePreset && (
        <div className="space-y-2.5 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--accent)]">
              <Sparkle size={13} weight="fill" />
              <span>{lang === 'zh' ? '保存当前格式与参数为自定义预设' : 'Save Current Setup as Preset'}</span>
            </span>
            <button
              type="button"
              onClick={() => setSaveOpen(false)}
              className="text-[var(--ink-3)] hover:text-[var(--ink)] cursor-pointer"
              aria-label="Close"
            >
              <X size={13} />
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              maxLength={60}
              value={presetName}
              onChange={(e) => setPresetName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSaveCurrentPreset();
                }
              }}
              placeholder={lang === 'zh' ? '如：微信 ≤200KB 轻图' : 'e.g. Web ≤200KB WebP'}
              className="desk-input h-8 min-w-[180px] flex-1 rounded-lg px-2.5 text-[12px]"
            />
            <button
              type="button"
              disabled={!presetName.trim() || savingPreset}
              onClick={() => void handleSaveCurrentPreset()}
              className="desk-btn-primary inline-flex h-8 items-center gap-1 rounded-lg px-3 text-[12px] font-semibold cursor-pointer disabled:opacity-50"
            >
              <Check size={13} weight="bold" />
              <span>{lang === 'zh' ? '保存预设' : 'Save'}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--ink-2)]">
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={pinToQuick}
                onChange={(e) => setPinToQuick(e.target.checked)}
                className="accent-[var(--accent)]"
              />
              <Lightning size={12} weight="fill" className="text-[var(--accent)]" />
              <span>{lang === 'zh' ? '同步至 Alt+Q 悬浮转盘' : 'Pin to Alt+Q Quick Wheel'}</span>
            </label>
            {namingTemplate.trim() && namingTemplate.trim() !== DEFAULT_NAMING_TEMPLATE && (
              <label className="inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeNaming}
                  onChange={(e) => setIncludeNaming(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                <span>
                  {lang === 'zh'
                    ? `附带命名模板 (${namingTemplate.trim()})`
                    : `Include naming (${namingTemplate.trim()})`}
                </span>
              </label>
            )}
          </div>
          <p className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
            {summarizePresetOptions(
              {
                targetFormat: target,
                options: opts,
                namingTemplate: includeNaming ? namingTemplate : undefined,
              },
              lang
            )}
          </p>
        </div>
      )}

      {/* Quick Apply User Presets (or Starter Templates when user has none for this category) */}
      {onApplyPreset && (matchingUserPresets.length > 0 || matchingStarters.length > 0) && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[var(--ink-3)]">
              {matchingUserPresets.length > 0
                ? lang === 'zh'
                  ? `我的预设 (${matchingUserPresets.length})`
                  : `My Presets (${matchingUserPresets.length})`
                : lang === 'zh'
                  ? '推荐快捷预设'
                  : 'Starter Presets'}
            </span>
            {sameCategoryCount > 1 && matchingUserPresets.length > 0 && (
              <span className="text-[10.5px] text-[var(--ink-3)]">
                {lang === 'zh' ? '点击右侧图标可一键套用到同类文件' : 'Use stack icon to apply to all same-type files'}
              </span>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {matchingUserPresets.map((preset) => (
              <div
                key={preset.id}
                className="group inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/65 transition-colors hover:border-[var(--accent-border)]"
              >
                <button
                  type="button"
                  onClick={() => onApplyPreset(preset, 'item')}
                  title={summarizePresetOptions(preset, lang)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink)] hover:text-[var(--accent)] cursor-pointer"
                >
                  {preset.pinToQuickOverlay && (
                    <Lightning size={11} weight="fill" className="text-[var(--accent)] shrink-0" />
                  )}
                  <span className="max-w-[140px] truncate">{preset.name}</span>
                  <span className="font-mono-tech text-[10px] text-[var(--ink-3)]">
                    {preset.targetFormat.toUpperCase()}
                  </span>
                </button>
                {sameCategoryCount > 1 && (
                  <button
                    type="button"
                    onClick={() => onApplyPreset(preset, 'category')}
                    title={lang === 'zh' ? `应用到全部 ${sameCategoryCount} 个同类文件` : `Apply to all ${sameCategoryCount} matching files`}
                    className="flex h-6 w-6 items-center justify-center border-l border-[var(--border)] text-[var(--ink-3)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <Stack size={12} />
                  </button>
                )}
                {onDeletePreset && (
                  <button
                    type="button"
                    onClick={() => void onDeletePreset(preset.id)}
                    title={lang === 'zh' ? '删除此预设' : 'Delete preset'}
                    className="flex h-6 w-6 items-center justify-center rounded-r-lg border-l border-[var(--border)] text-[var(--ink-3)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <Trash size={11} />
                  </button>
                )}
              </div>
            ))}

            {matchingUserPresets.length === 0 &&
              matchingStarters.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  title={lang === 'zh' ? tpl.descriptionZh : tpl.descriptionEn}
                  onClick={() =>
                    onApplyPreset(
                      {
                        name: lang === 'zh' ? tpl.nameZh : tpl.nameEn,
                        targetFormat: tpl.targetFormat,
                        options: tpl.options,
                        sourceCategories: tpl.sourceCategories,
                        namingTemplate: tpl.namingTemplate,
                      },
                      'item'
                    )
                  }
                  className="inline-flex items-center gap-1.5 rounded-lg border border-dashed border-[var(--border-strong)] bg-[var(--bg-surface)]/45 px-2.5 py-1 text-[11.5px] font-medium text-[var(--ink-2)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                >
                  <Sparkle size={11} weight="fill" className="text-[var(--accent)]" />
                  <span>{lang === 'zh' ? tpl.nameZh : tpl.nameEn}</span>
                </button>
              ))}
          </div>
        </div>
      )}

      {/* IMAGE PARAMETERS */}
      {isImageTarget && (
        <div className="space-y-3.5">
          {target === 'png' && (
            <ToggleChip
              label={lang === 'zh' ? '减少颜色以缩小体积（最多 256 色，有损）' : 'Reduce Colors to Shrink (256 max, lossy)'}
              active={Boolean(opts.pngPalette)}
              onClick={() => onUpdateOptions({ pngPalette: !opts.pngPalette })}
            />
          )}

          {(['jpg', 'webp', 'avif', 'tiff'].includes(target) ||
            (target === 'png' && (opts.pngPalette || opts.targetSizeKB))) && (
            <RotaryDial
              label={
                opts.targetSizeKB && ['jpg', 'webp', 'avif', 'png'].includes(target)
                  ? lang === 'zh'
                    ? '起始上限画质（目标体积自动寻优）'
                    : 'Max Quality Ceiling (Auto Target Size)'
                  : lang === 'zh'
                    ? '压缩画质'
                    : 'Quality'
              }
              value={qualityVal}
              min={10}
              max={100}
              unit="%"
              tierLabel={qualityTier}
              detents={[60, 75, 84, 95]}
              onChange={(v) => onUpdateOptions({ quality: v })}
            />
          )}

          {['jpg', 'webp', 'avif', 'png'].includes(target) && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '压缩至目标体积 (可选)' : 'Target File Size (Optional)'}
                </span>
                {opts.targetSizeKB && (
                  <span className="font-mono-tech text-[10.5px] font-semibold text-[var(--accent)]">
                    ≤ {opts.targetSizeKB} KB
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: lang === 'zh' ? '不限' : 'Off', kb: undefined },
                  { label: '≤ 100 KB', kb: 100 },
                  { label: '≤ 200 KB', kb: 200 },
                  { label: '≤ 500 KB', kb: 500 },
                  { label: '≤ 1 MB', kb: 1024 },
                ].map((preset) => (
                  <SegChip
                    key={preset.label}
                    label={preset.label}
                    active={(opts.targetSizeKB ?? undefined) === preset.kb}
                    onClick={() => onUpdateOptions({ targetSizeKB: preset.kb })}
                  />
                ))}
                <div className="inline-flex items-center gap-1">
                  <NumberField
                    min={10}
                    max={51200}
                    clearable
                    placeholder={lang === 'zh' ? '自定义 KB' : 'Custom KB'}
                    value={opts.targetSizeKB}
                    onCommit={(targetSizeKB) => onUpdateOptions({ targetSizeKB })}
                    className="desk-input font-mono-tech h-7 w-24 rounded-md px-2 text-[11.5px]"
                  />
                  <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">KB</span>
                </div>
              </div>
              {opts.targetSizeKB && (
                <p className="text-[11px] text-[var(--ink-3)]">
                  {lang === 'zh'
                    ? '将通过 4–6 次画质二分搜索精准逼近目标字节数（极端大图必要时自动轻度缩尺寸）。'
                    : 'Binary-searches encoder quality (4–6 passes) to fit under the target byte budget.'}
                </p>
              )}
            </div>
          )}

          {target === 'ico' && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? 'ICO 多尺寸打包档位 (px)' : 'ICO Icon Sizes (px)'}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {[16, 32, 48, 64, 128, 256].map((sz) => {
                  const curSizes = opts.icoSizes?.length ? opts.icoSizes : [16, 32, 48, 64, 128];
                  const active = curSizes.includes(sz);
                  return (
                    <ToggleChip
                      key={sz}
                      label={`${sz}×${sz}`}
                      active={active}
                      onClick={() => {
                        const next = active
                          ? curSizes.filter((x) => x !== sz)
                          : [...curSizes, sz].sort((a, b) => a - b);
                        if (next.length > 0) onUpdateOptions({ icoSizes: next });
                      }}
                    />
                  );
                })}
              </div>
            </div>
          )}

          {target === 'jpg' && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '透明底色填充' : 'Alpha Matte Background'}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { label: lang === 'zh' ? '纯白' : 'White', hex: '#ffffff' },
                  { label: lang === 'zh' ? '纯黑' : 'Black', hex: '#000000' },
                  { label: lang === 'zh' ? '浅灰' : 'Light Gray', hex: '#f3f4f6' },
                ].map((bg) => (
                  <SegChip
                    key={bg.hex}
                    label={bg.label}
                    active={(opts.background ?? '#ffffff').toLowerCase() === bg.hex}
                    onClick={() => onUpdateOptions({ background: bg.hex })}
                  />
                ))}
                <label className="desk-btn inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-[var(--ink-2)] cursor-pointer">
                  <input
                    type="color"
                    value={opts.background ?? '#ffffff'}
                    onChange={(e) => onUpdateOptions({ background: e.target.value })}
                    className="h-4 w-4 cursor-pointer border-0 bg-transparent p-0"
                  />
                  <span className="font-mono-tech">{(opts.background ?? '#ffffff').toUpperCase()}</span>
                </label>
              </div>
            </div>
          )}

          {target !== 'ico' && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '尺寸缩放' : 'Dimensions'}
                </span>
                <button
                  type="button"
                  onClick={() => setCustomDimsOpen((v) => !v)}
                  className="text-[11px] text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {customDimsOpen
                    ? lang === 'zh'
                      ? '收起'
                      : 'Hide'
                    : lang === 'zh'
                      ? '自定义像素'
                      : 'Custom px'}
                </button>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: lang === 'zh' ? '原尺寸' : '100%', pct: 100, w: undefined },
                  { label: '75%', pct: 75, w: undefined },
                  { label: '50%', pct: 50, w: undefined },
                  { label: '1920px', pct: undefined, w: 1920 },
                  { label: '1080px', pct: undefined, w: 1080 },
                  { label: '640px', pct: undefined, w: 640 },
                ].map((preset) => {
                  const isActive = preset.w
                    ? opts.width === preset.w
                    : !opts.width && (opts.resizePercent ?? 100) === preset.pct;
                  return (
                    <SegChip
                      key={preset.label}
                      label={preset.label}
                      active={isActive}
                      onClick={() => onUpdateOptions({ width: preset.w, height: undefined, resizePercent: preset.pct })}
                    />
                  );
                })}
              </div>

              {customDimsOpen && (
                <div className="grid grid-cols-[1fr_auto_1fr] items-end gap-1.5 pt-1">
                  <div>
                    <label className="mb-1 block text-[10.5px] text-[var(--ink-3)]">
                      {lang === 'zh' ? '宽 (px)' : 'Width'}
                    </label>
                    <NumberField
                      min={16}
                      max={8192}
                      clearable
                      placeholder={origW ? String(origW) : 'Auto'}
                      value={opts.width}
                      onCommit={handleCustomWidth}
                      className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => setLockAspect((v) => !v)}
                    title={lockAspect ? '保持宽高比' : '自由比例'}
                    className={`desk-btn flex h-7.5 w-7.5 items-center justify-center rounded-md cursor-pointer ${
                      lockAspect ? 'desk-btn-active' : 'text-[var(--ink-3)]'
                    }`}
                  >
                    {lockAspect ? <LockSimple size={13} /> : <LockSimpleOpen size={13} />}
                  </button>
                  <div>
                    <label className="mb-1 block text-[10.5px] text-[var(--ink-3)]">
                      {lang === 'zh' ? '高 (px)' : 'Height'}
                    </label>
                    <NumberField
                      min={16}
                      max={8192}
                      clearable
                      placeholder={origH ? String(origH) : 'Auto'}
                      value={opts.height}
                      onCommit={handleCustomHeight}
                      className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ASPECT-RATIO CROP */}
          {target !== 'ico' && (
            <div className="space-y-2">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '宽高比裁剪' : 'Aspect-Ratio Crop'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'none', label: lang === 'zh' ? '不裁剪' : 'None' },
                    { id: '1:1', label: '1:1' },
                    { id: '4:3', label: '4:3' },
                    { id: '3:2', label: '3:2' },
                    { id: '16:9', label: '16:9' },
                    { id: '9:16', label: '9:16' },
                    { id: '4:5', label: '4:5' },
                    { id: 'custom', label: lang === 'zh' ? '自定义' : 'Custom' },
                  ] as Array<{ id: CropAspectPreset; label: string }>
                ).map((ratio) => (
                  <SegChip
                    key={ratio.id}
                    label={ratio.label}
                    active={(opts.cropAspect ?? 'none') === ratio.id}
                    onClick={() =>
                      onUpdateOptions({
                        cropAspect: ratio.id,
                        ...(ratio.id === 'custom' && !opts.cropCustomRatio ? { cropCustomRatio: '21:9' } : {}),
                      })
                    }
                  />
                ))}
              </div>

              {opts.cropAspect === 'custom' && (
                <input
                  type="text"
                  value={opts.cropCustomRatio ?? '21:9'}
                  onChange={(e) => onUpdateOptions({ cropCustomRatio: e.target.value })}
                  placeholder={lang === 'zh' ? '例如 21:9 或 2.35:1' : 'e.g. 21:9 or 2.35:1'}
                  className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2.5 text-[12px]"
                />
              )}

              {opts.cropAspect && opts.cropAspect !== 'none' && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--ink-3)]">
                    {lang === 'zh' ? '裁剪对齐：' : 'Anchor:'}
                  </span>
                  {(
                    [
                      { id: 'center', zh: '居中', en: 'Center' },
                      { id: 'top', zh: '顶部', en: 'Top' },
                      { id: 'bottom', zh: '底部', en: 'Bottom' },
                      { id: 'left', zh: '左侧', en: 'Left' },
                      { id: 'right', zh: '右侧', en: 'Right' },
                    ] as Array<{ id: CropGravity; zh: string; en: string }>
                  ).map((g) => (
                    <SegChip
                      key={g.id}
                      label={lang === 'zh' ? g.zh : g.en}
                      active={(opts.cropGravity ?? 'center') === g.id}
                      onClick={() => onUpdateOptions({ cropGravity: g.id })}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TEXT WATERMARK */}
          {target !== 'ico' && (
            <div className="space-y-2">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '文字水印（可选）' : 'Text Watermark (Optional)'}
              </span>
              <input
                type="text"
                maxLength={120}
                value={opts.watermarkText ?? ''}
                onChange={(e) => onUpdateOptions({ watermarkText: e.target.value })}
                placeholder={
                  lang === 'zh'
                    ? '输入水印文字（如 © Morpho / 仅限内部审阅，留空不添加）'
                    : 'Watermark text (e.g. © Morpho · leave blank to disable)'
                }
                className="desk-input h-8 w-full rounded-md px-2.5 text-[12px]"
              />

              {opts.watermarkText && opts.watermarkText.trim().length > 0 && (
                <div className="space-y-2 rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/45 p-2.5">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        { id: 'bottom-right', zh: '右下', en: 'Bottom Right' },
                        { id: 'bottom-left', zh: '左下', en: 'Bottom Left' },
                        { id: 'top-right', zh: '右上', en: 'Top Right' },
                        { id: 'top-left', zh: '左上', en: 'Top Left' },
                        { id: 'center', zh: '居中', en: 'Center' },
                        { id: 'tile', zh: '全图斜铺', en: 'Tiled' },
                      ] as Array<{ id: WatermarkPosition; zh: string; en: string }>
                    ).map((pos) => (
                      <SegChip
                        key={pos.id}
                        label={lang === 'zh' ? pos.zh : pos.en}
                        active={(opts.watermarkPosition ?? 'bottom-right') === pos.id}
                        onClick={() => onUpdateOptions({ watermarkPosition: pos.id })}
                      />
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--ink-3)]">{lang === 'zh' ? '透明度：' : 'Opacity:'}</span>
                    {[0.25, 0.48, 0.7, 0.9].map((op) => (
                      <SegChip
                        key={op}
                        label={`${Math.round(op * 100)}%`}
                        active={Math.abs((opts.watermarkOpacity ?? 0.48) - op) < 0.05}
                        onClick={() => onUpdateOptions({ watermarkOpacity: op })}
                      />
                    ))}
                    <span className="ml-1 text-[11px] text-[var(--ink-3)]">{lang === 'zh' ? '字号：' : 'Size:'}</span>
                    {[
                      { label: lang === 'zh' ? '小' : 'S', val: 3 },
                      { label: lang === 'zh' ? '中' : 'M', val: 4.5 },
                      { label: lang === 'zh' ? '大' : 'L', val: 7 },
                    ].map((sz) => (
                      <SegChip
                        key={sz.label}
                        label={sz.label}
                        active={Math.abs((opts.watermarkSize ?? 4.5) - sz.val) < 0.4}
                        onClick={() => onUpdateOptions({ watermarkSize: sz.val })}
                      />
                    ))}
                    <label className="desk-btn ml-auto inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11px] text-[var(--ink-2)] cursor-pointer">
                      <input
                        type="color"
                        value={opts.watermarkColor ?? '#ffffff'}
                        onChange={(e) => onUpdateOptions({ watermarkColor: e.target.value })}
                        className="h-3.5 w-3.5 cursor-pointer border-0 bg-transparent p-0"
                      />
                      <span className="font-mono-tech">{(opts.watermarkColor ?? '#ffffff').toUpperCase()}</span>
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="space-y-2">
            <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '图像与元数据' : 'Transforms & Metadata'}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <ToggleChip
                label={lang === 'zh' ? '黑白灰度' : 'Grayscale'}
                active={Boolean(opts.grayscale)}
                onClick={() => onUpdateOptions({ grayscale: !opts.grayscale })}
              />
              <ToggleChip
                label={lang === 'zh' ? '边缘锐化' : 'Sharpen'}
                active={Boolean(opts.sharpen)}
                onClick={() => onUpdateOptions({ sharpen: !opts.sharpen })}
              />
              <ToggleChip
                label={opts.rotate ? `${lang === 'zh' ? '旋转' : 'Rot'} ${opts.rotate}°` : lang === 'zh' ? '旋转 90°' : 'Rotate 90°'}
                active={Boolean(opts.rotate)}
                onClick={() => {
                  const next = (((opts.rotate ?? 0) + 90) % 360) as 0 | 90 | 180 | 270;
                  onUpdateOptions({ rotate: next });
                }}
              />
              <ToggleChip
                label={lang === 'zh' ? '水平镜像' : 'Mirror'}
                active={Boolean(opts.flop)}
                onClick={() => onUpdateOptions({ flop: !opts.flop })}
              />
              <div className="col-span-2">
                <ToggleChip
                  label={lang === 'zh' ? '清除 EXIF 隐私元数据' : 'Strip EXIF Metadata'}
                  active={Boolean(opts.stripMetadata)}
                  onClick={() => onUpdateOptions({ stripMetadata: !opts.stripMetadata })}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PDF / HTML -> IMAGE PARAMETERS */}
      {isPdfToImageTarget && (
        <div className="space-y-3.5">
          {['jpg', 'webp', 'avif', 'tiff'].includes(target) && (
            <RotaryDial
              label={lang === 'zh' ? '渲染画质' : 'Render Quality'}
              value={qualityVal}
              min={40}
              max={100}
              unit="%"
              tierLabel={qualityTier}
              detents={[65, 80, 90, 100]}
              onChange={(v) => onUpdateOptions({ quality: v })}
            />
          )}
          <div className="space-y-2">
            <span className="block text-[12px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '多页导出方式' : 'Multi-Page Export'}
            </span>
            <div className="grid grid-cols-3 gap-2">
              <SegChip
                label={lang === 'zh' ? '每页一张 (ZIP)' : 'One per Page (ZIP)'}
                active={pdfPageMode === 'pages'}
                onClick={() => onUpdateOptions({ pdfPageMode: 'pages' })}
              />
              <SegChip
                label={lang === 'zh' ? '拼接长图' : 'Stitched Image'}
                active={pdfPageMode === 'stitch'}
                onClick={() => onUpdateOptions({ pdfPageMode: 'stitch' })}
              />
              <SegChip
                label={lang === 'zh' ? '仅第 1 页' : 'First Page Only'}
                active={pdfPageMode === 'first'}
                onClick={() => onUpdateOptions({ pdfPageMode: 'first' })}
              />
            </div>
            {!opts.pdfPageMode && (
              <p className="text-[11px] text-[var(--ink-3)]">
                {lang === 'zh'
                  ? '默认：8 页以内拼成长图，超过 8 页每页一张并打包为 ZIP。'
                  : 'Default: up to 8 pages are stitched; longer documents export one image per page in a ZIP.'}
              </p>
            )}
          </div>
        </div>
      )}

      {/* VIDEO KEYFRAME EXTRACT PARAMETERS */}
      {isVideoFrameTarget && (
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '抽帧时间点 (秒)' : 'Frame Timestamp (sec)'}
            </span>
            {item.metadata?.duration && (
              <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
                {lang === 'zh' ? `总时长 ${item.metadata.duration}s` : `Duration ${item.metadata.duration}s`}
              </span>
            )}
          </div>
          <NumberField
            min={0}
            max={item.metadata?.duration ?? 36000}
            step={0.1}
            integer={false}
            clearable
            placeholder={lang === 'zh' ? '默认自动取前 25% 关键帧' : 'Auto (25% into clip)'}
            value={opts.frameTime}
            onCommit={(frameTime) => onUpdateOptions({ frameTime })}
            className="desk-input font-mono-tech h-8 w-full rounded-md px-2.5 text-[12px]"
          />
        </div>
      )}

      {/* VIDEO PARAMETERS */}
      {isVideoTarget && (
        <div className="space-y-3">
          {supportsRemux && (
            <div className="space-y-1.5">
              <ToggleChip
                label={
                  lang === 'zh'
                    ? '无损极速换封装 Remux (-c:v copy，零画质损失)'
                    : 'Lossless Remux (-c:v copy, instant rewrap)'
                }
                active={Boolean(opts.remuxCopy)}
                onClick={() =>
                  onUpdateOptions({
                    remuxCopy: !opts.remuxCopy,
                    ...(!opts.remuxCopy ? { resolution: 'original', fps: 0 } : {}),
                  })
                }
              />
              {opts.remuxCopy && (
                <p className="text-[11px] text-[var(--success)]">
                  {lang === 'zh'
                    ? '已开启直拷模式：跳过视频重编码实现毫秒级封装转换（若源编码与容器不兼容将自动回退重编码）。'
                    : 'Stream copy active: skips video re-encoding for instant lossless rewrapping.'}
                </p>
              )}
            </div>
          )}

          {!opts.remuxCopy && (
            <>
              {['mp4', 'webm', 'mkv', 'mov', 'flv', 'm4v', 'mpegts', '3gp'].includes(target) && (
                <RotaryDial
                  label={lang === 'zh' ? 'CRF 编码系数 (越小越清晰)' : 'CRF Quality'}
                  value={opts.crf ?? 23}
                  min={16}
                  max={34}
                  onChange={(v) => onUpdateOptions({ crf: v })}
                />
              )}

              {videoCodecs.length > 0 && (
                <div className="space-y-1.5">
                  <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                    {lang === 'zh' ? '视频编码器' : 'Video Codec'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {videoCodecs.map((codec) => (
                      <SegChip
                        key={codec}
                        label={
                          codec === 'auto'
                            ? lang === 'zh'
                              ? '自动'
                              : 'Auto'
                            : codec === 'h265'
                              ? 'H.265 (HEVC)'
                              : codec.toUpperCase()
                        }
                        active={videoCodec === codec}
                        onClick={() => onUpdateOptions({ videoCodec: codec })}
                      />
                    ))}
                  </div>
                </div>
              )}

              {supportsGpuHw && (
                <div className="space-y-1.5">
                  <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                    {lang === 'zh' ? 'GPU 硬件加速' : 'GPU Hardware Acceleration'}
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    <SegChip
                      label={lang === 'zh' ? 'CPU 软编' : 'CPU'}
                      active={(opts.hardwareAccel ?? 'cpu') === 'cpu'}
                      onClick={() => onUpdateOptions({ hardwareAccel: 'cpu' })}
                    />
                    <SegChip
                      label={lang === 'zh' ? '自动 GPU' : 'Auto GPU'}
                      active={opts.hardwareAccel === 'auto'}
                      onClick={() => onUpdateOptions({ hardwareAccel: 'auto' })}
                    />
                    {hwEncoders.map((hw) => (
                      <SegChip
                        key={hw.vendor}
                        label={hw.label}
                        active={opts.hardwareAccel === hw.vendor}
                        onClick={() => onUpdateOptions({ hardwareAccel: hw.vendor })}
                      />
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '分辨率' : 'Resolution'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {(['original', '1080p', '720p', '480p', '360p'] as const).map((res) => (
                    <SegChip
                      key={res}
                      label={res === 'original' ? (lang === 'zh' ? '原画' : 'Original') : res}
                      active={(opts.resolution ?? (['gif', 'webp', 'apng'].includes(target) ? '480p' : 'original')) === res}
                      onClick={() => onUpdateOptions({ resolution: res })}
                    />
                  ))}
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '帧率与音轨' : 'FPS & Audio'}
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {[0, 60, 30, 24, 15, 10].map((fps) => (
                    <SegChip
                      key={fps}
                      label={fps === 0 ? (lang === 'zh' ? '原帧率' : 'Auto') : `${fps}fps`}
                      active={(opts.fps || (['gif', 'webp', 'apng'].includes(target) ? 15 : 0)) === fps}
                      onClick={() => onUpdateOptions({ fps })}
                    />
                  ))}
                  {!['gif', 'webp', 'apng'].includes(target) && (
                    <SegChip
                      label={lang === 'zh' ? '移除音轨' : 'Mute'}
                      active={Boolean(opts.muteAudio)}
                      onClick={() => onUpdateOptions({ muteAudio: !opts.muteAudio })}
                    />
                  )}
                </div>
              </div>
            </>
          )}

          {opts.remuxCopy && (
            <div className="flex flex-wrap gap-1.5">
              <SegChip
                label={lang === 'zh' ? '移除音轨' : 'Mute Audio'}
                active={Boolean(opts.muteAudio)}
                onClick={() => onUpdateOptions({ muteAudio: !opts.muteAudio })}
              />
            </div>
          )}

          {/* Video Time Range Trim */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '时间段裁剪 (秒，可选)' : 'Trim Range (sec, optional)'}
              </span>
              {item.metadata?.duration && (
                <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
                  0 ~ {item.metadata.duration}s
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                min={0}
                step={0.1}
                integer={false}
                clearable
                placeholder={lang === 'zh' ? '起始秒数 (0)' : 'Start (s)'}
                value={opts.trimStart}
                onCommit={(trimStart) => onUpdateOptions({ trimStart })}
                className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
              />
              <NumberField
                min={0}
                step={0.1}
                integer={false}
                clearable
                placeholder={
                  item.metadata?.duration
                    ? `${lang === 'zh' ? '结束秒数' : 'End'} (${item.metadata.duration})`
                    : lang === 'zh'
                      ? '结束秒数'
                      : 'End (s)'
                }
                value={opts.trimEnd}
                onCommit={(trimEnd) => onUpdateOptions({ trimEnd })}
                className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
              />
            </div>
          </div>
        </div>
      )}

      {/* AUDIO PARAMETERS */}
      {isAudioTarget && (
        <div className="space-y-3">
          {audioBitrates.length > 0 && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '比特率' : 'Bitrate'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {audioBitrates.map((br) => (
                  <SegChip
                    key={br}
                    label={br}
                    active={audioBitrate === br}
                    onClick={() => onUpdateOptions({ audioBitrate: br })}
                  />
                ))}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '采样率与声道' : 'Sample Rate & Channels'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {sampleRatesFor(target).map((sr) => (
                <SegChip
                  key={sr}
                  label={`${sr / 1000}kHz`}
                  active={sampleRate === sr}
                  onClick={() => onUpdateOptions({ sampleRate: sr })}
                />
              ))}
              {hasChannelChoice(target) && (
                <>
                  <SegChip
                    label={lang === 'zh' ? '立体声' : 'Stereo'}
                    active={(opts.channels ?? 'stereo') === 'stereo'}
                    onClick={() => onUpdateOptions({ channels: 'stereo' })}
                  />
                  <SegChip
                    label={lang === 'zh' ? '单声道' : 'Mono'}
                    active={opts.channels === 'mono'}
                    onClick={() => onUpdateOptions({ channels: 'mono' })}
                  />
                </>
              )}
              <SegChip
                label={lang === 'zh' ? '响度均衡' : 'Loudnorm'}
                active={Boolean(opts.normalizeAudio)}
                onClick={() => onUpdateOptions({ normalizeAudio: !opts.normalizeAudio })}
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '播放倍速 (Tempo)' : 'Playback Speed (Tempo)'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((sp) => (
                <SegChip
                  key={sp}
                  label={`${sp}×`}
                  active={(opts.tempo ?? 1) === sp}
                  onClick={() => onUpdateOptions({ tempo: sp })}
                />
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '音频片段裁剪 (秒，可选)' : 'Audio Trim (sec, optional)'}
              </span>
              {item.metadata?.duration && (
                <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
                  0 ~ {item.metadata.duration}s
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                min={0}
                step={0.1}
                integer={false}
                clearable
                placeholder={lang === 'zh' ? '起始秒数 (0)' : 'Start (s)'}
                value={opts.trimStart}
                onCommit={(trimStart) => onUpdateOptions({ trimStart })}
                className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
              />
              <NumberField
                min={0}
                step={0.1}
                integer={false}
                clearable
                placeholder={lang === 'zh' ? '结束秒数' : 'End (s)'}
                value={opts.trimEnd}
                onCommit={(trimEnd) => onUpdateOptions({ trimEnd })}
                className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
              />
            </div>
          </div>
        </div>
      )}

      {/* DATA & CODE PARAMETERS */}
      {isDataTarget && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap gap-1.5">
            {['json', 'xml', 'css'].includes(target) && (
              <>
                <SegChip
                  label={lang === 'zh' ? '缩进美化' : 'Pretty'}
                  active={opts.pretty !== false}
                  onClick={() => onUpdateOptions({ pretty: true })}
                />
                <SegChip
                  label={lang === 'zh' ? '压缩单行' : 'Minify'}
                  active={opts.pretty === false}
                  onClick={() => onUpdateOptions({ pretty: false })}
                />
              </>
            )}
            {['json', 'yaml', 'xml', 'css'].includes(target) && opts.pretty !== false && (
              <>
                <SegChip
                  label="2 Spaces"
                  active={(opts.indent ?? 2) === 2}
                  onClick={() => onUpdateOptions({ indent: 2 })}
                />
                <SegChip
                  label="4 Spaces"
                  active={opts.indent === 4}
                  onClick={() => onUpdateOptions({ indent: 4 })}
                />
              </>
            )}
            {item.category === 'data' && (
              <SegChip
                label={lang === 'zh' ? '键名排序' : 'Sort Keys'}
                active={Boolean(opts.sortKeys)}
                onClick={() => onUpdateOptions({ sortKeys: !opts.sortKeys })}
              />
            )}
          </div>

          {target === 'csv' && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? 'CSV 列分隔符' : 'CSV Delimiter'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { val: ',', label: lang === 'zh' ? '逗号 (,)' : 'Comma (,)' },
                    { val: ';', label: lang === 'zh' ? '分号 (;)' : 'Semicolon (;)' },
                    { val: '\t', label: lang === 'zh' ? '制表符 (Tab)' : 'Tab' },
                  ] as const
                ).map((d) => (
                  <SegChip
                    key={d.val}
                    label={d.label}
                    active={(opts.csvDelimiter ?? ',') === d.val}
                    onClick={() => onUpdateOptions({ csvDelimiter: d.val })}
                  />
                ))}
              </div>
            </div>
          )}

          {(target === 'csv' || target === 'tsv') && (
            <SegChip
              label={lang === 'zh' ? '防止公式运行' : 'Block Formulas'}
              title={
                lang === 'zh'
                  ? '在以 =、+、-、@ 开头的单元格前加单引号，避免 Excel 打开时当成公式运行（数字不受影响）'
                  : 'Puts a quote before cells starting with =, +, - or @ so that Excel does not run them (numbers stay as they are)'
              }
              active={Boolean(opts.csvBlockFormulas)}
              onClick={() => onUpdateOptions({ csvBlockFormulas: !opts.csvBlockFormulas })}
            />
          )}

          {target === 'sql' && (
            <input
              type="text"
              value={opts.sqlTableName ?? 'morpho_records'}
              onChange={(e) => onUpdateOptions({ sqlTableName: e.target.value })}
              placeholder="SQL table name"
              className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2.5 text-[12px]"
            />
          )}

          {target === 'ts' && (
            <input
              type="text"
              value={opts.tsInterfaceName ?? 'MorphoRoot'}
              onChange={(e) => onUpdateOptions({ tsInterfaceName: e.target.value })}
              placeholder="Root Interface"
              className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2.5 text-[12px]"
            />
          )}
        </div>
      )}

      {/* SINGLE-PDF TOOLBOX: COMPRESS & PAGE-RANGE SPLIT */}
      {isPdfToolboxTarget && (
        <div className="space-y-3.5">
          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? 'PDF 工具模式' : 'PDF Toolbox Mode'}
            </span>
            <div className="grid grid-cols-2 gap-1.5">
              <SegChip
                label={lang === 'zh' ? 'PDF 体积压缩' : 'Compress PDF'}
                active={(opts.pdfOperation ?? 'compress') === 'compress'}
                onClick={() => onUpdateOptions({ pdfOperation: 'compress' })}
              />
              <SegChip
                label={lang === 'zh' ? '按页范围拆分' : 'Split / Extract'}
                active={opts.pdfOperation === 'split'}
                onClick={() => onUpdateOptions({ pdfOperation: 'split' })}
              />
            </div>
          </div>

          {(opts.pdfOperation ?? 'compress') === 'compress' ? (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '压缩方式' : 'Method'}
                </span>
                <div className="grid grid-cols-2 gap-1.5">
                  <SegChip
                    label={lang === 'zh' ? '保留文字（推荐）' : 'Keep text (recommended)'}
                    active={!opts.pdfCompressRasterize}
                    onClick={() => onUpdateOptions({ pdfCompressRasterize: false })}
                  />
                  <SegChip
                    label={lang === 'zh' ? '整页转图片' : 'Pages as pictures'}
                    active={Boolean(opts.pdfCompressRasterize)}
                    onClick={() => onUpdateOptions({ pdfCompressRasterize: true })}
                  />
                </div>
                <p className="text-[11px] text-[var(--ink-3)]">
                  {opts.pdfCompressRasterize
                    ? lang === 'zh'
                      ? '每一页都会变成一张图片：文字不能再选中、搜索或复制，链接和表单也会失效。'
                      : 'Every page becomes a picture: text, links and forms stop working.'
                    : lang === 'zh'
                      ? '只压缩文档里的图片，文字、链接和表单保持可用。'
                      : 'Only pictures inside the document are compressed. Text, links and forms keep working.'}
                </p>
              </div>

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '压缩档位预设' : 'Compression Preset'}
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'screen', zh: '极限瘦身 (96 DPI)', en: 'Compact (96 DPI)', dpi: 96, quality: 55 },
                      { id: 'balanced', zh: '均衡阅读 (144 DPI)', en: 'Balanced (144 DPI)', dpi: 144, quality: 72 },
                      { id: 'print', zh: '高清保真 (200 DPI)', en: 'Print (200 DPI)', dpi: 200, quality: 85 },
                    ] as Array<{ id: PdfCompressPreset; zh: string; en: string; dpi: number; quality: number }>
                  ).map((p) => (
                    <SegChip
                      key={p.id}
                      label={lang === 'zh' ? p.zh : p.en}
                      active={(opts.pdfCompressPreset ?? 'balanced') === p.id}
                      onClick={() =>
                        onUpdateOptions({
                          pdfCompressPreset: p.id,
                          pdfCompressDpi: p.dpi,
                          pdfCompressQuality: p.quality,
                        })
                      }
                    />
                  ))}
                </div>
              </div>

              <RotaryDial
                label={lang === 'zh' ? '重采样分辨率 (DPI)' : 'Resample DPI'}
                value={opts.pdfCompressDpi ?? 144}
                min={72}
                max={240}
                unit=" DPI"
                detents={[72, 96, 144, 200]}
                onChange={(v) =>
                  onUpdateOptions({
                    pdfCompressPreset: 'custom',
                    pdfCompressDpi: v,
                  })
                }
              />

              <RotaryDial
                label={lang === 'zh' ? 'JPEG 图像压缩画质' : 'JPEG Image Quality'}
                value={opts.pdfCompressQuality ?? 72}
                min={25}
                max={95}
                unit="%"
                detents={[45, 65, 72, 85]}
                onChange={(v) =>
                  onUpdateOptions({
                    pdfCompressPreset: 'custom',
                    pdfCompressQuality: v,
                  })
                }
              />

              <ToggleChip
                label={
                  opts.pdfCompressRasterize
                    ? lang === 'zh'
                      ? '转为黑白灰度（扫描文档/合同可进一步减小体积）'
                      : 'Convert to Grayscale (smaller scanned documents)'
                    : lang === 'zh'
                      ? '图片转为黑白灰度（文字和线条颜色不变）'
                      : 'Pictures in Grayscale (text and lines keep their colour)'
                }
                active={Boolean(opts.pdfCompressGrayscale)}
                onClick={() => onUpdateOptions({ pdfCompressGrayscale: !opts.pdfCompressGrayscale })}
              />
            </div>
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
                    {lang === 'zh' ? '页码范围（1 起步，留空表示全部页）' : 'Page Range (1-based, blank = all)'}
                  </span>
                  {pdfTotalPages && (
                    <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
                      {lang === 'zh' ? `共 ${pdfTotalPages} 页` : `${pdfTotalPages} pages`}
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={opts.pdfPageRange ?? ''}
                  onChange={(e) => onUpdateOptions({ pdfPageRange: e.target.value })}
                  placeholder={lang === 'zh' ? '例如: 1-3, 5, 8-10 或 odd / even' : 'e.g. 1-3, 5, 8-10 or odd / even'}
                  className="desk-input font-mono-tech h-8 w-full rounded-md px-2.5 text-[12px]"
                />
                {pdfRangePreview && (
                  pdfRangePreview.ok ? (
                    <p className="text-[11px] text-[var(--success)]">
                      {lang === 'zh'
                        ? `将处理 ${pdfRangePreview.value.pages.length} 页：第 ${pdfRangePreview.value.pages.slice(0, 12).join(', ')}${pdfRangePreview.value.pages.length > 12 ? ' ...' : ''} 页`
                        : `Selected ${pdfRangePreview.value.pages.length} page(s): ${pdfRangePreview.value.pages.slice(0, 12).join(', ')}${pdfRangePreview.value.pages.length > 12 ? ' ...' : ''}`}
                    </p>
                  ) : (
                    <p className="text-[11px] text-[var(--danger)]">{pdfRangePreview.error}</p>
                  )
                )}
              </div>

              {pdfTotalPages && pdfTotalPages >= 2 && (
                <div className="flex flex-wrap gap-1.5">
                  {[
                    { label: lang === 'zh' ? '第 1 页' : 'Page 1', range: '1' },
                    {
                      label: lang === 'zh' ? '前半部分' : 'First Half',
                      range: `1-${Math.ceil(pdfTotalPages / 2)}`,
                    },
                    {
                      label: lang === 'zh' ? '后半部分' : 'Second Half',
                      range: `${Math.ceil(pdfTotalPages / 2) + 1}-${pdfTotalPages}`,
                    },
                    { label: lang === 'zh' ? '奇数页' : 'Odd', range: 'odd' },
                    { label: lang === 'zh' ? '偶数页' : 'Even', range: 'even' },
                    { label: lang === 'zh' ? '全部页面' : 'All', range: '' },
                  ].map((q) => (
                    <SegChip
                      key={q.label}
                      label={q.label}
                      active={(opts.pdfPageRange ?? '').trim() === q.range}
                      onClick={() => onUpdateOptions({ pdfPageRange: q.range })}
                    />
                  ))}
                </div>
              )}

              <div className="space-y-1.5">
                <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '拆分导出方式' : 'Split Output Mode'}
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'extract', zh: '提取为单份 PDF', en: 'Single PDF' },
                      { id: 'burst', zh: '逐页独立 PDF (ZIP)', en: 'Per-Page ZIP' },
                      { id: 'ranges', zh: '按分段独立 (ZIP)', en: 'Per-Range ZIP' },
                    ] as Array<{ id: PdfSplitMode; zh: string; en: string }>
                  ).map((m) => (
                    <SegChip
                      key={m.id}
                      label={lang === 'zh' ? m.zh : m.en}
                      active={(opts.pdfSplitMode ?? 'extract') === m.id}
                      onClick={() => onUpdateOptions({ pdfSplitMode: m.id })}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* DOCUMENT THEME & PAGE SIZE */}
      {isPdfOrHtmlTarget && (
        <div className="space-y-3">
          <div className="space-y-1.5">
            <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '排版风格' : 'Document Style'}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { id: 'swiss', zh: '瑞士极简', en: 'Swiss' },
                  { id: 'classic', zh: '经典衬线', en: 'Classic' },
                  { id: 'mono', zh: '等宽代码', en: 'Mono' },
                ] as const
              ).map((themeOpt) => (
                <SegChip
                  key={themeOpt.id}
                  label={lang === 'zh' ? themeOpt.zh : themeOpt.en}
                  active={(opts.pdfTheme ?? 'swiss') === themeOpt.id}
                  onClick={() => onUpdateOptions({ pdfTheme: themeOpt.id })}
                />
              ))}
            </div>
          </div>

          {target === 'pdf' && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? 'PDF 纸张尺寸' : 'PDF Page Size'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(['A4', 'Letter'] as const).map((sz) => (
                  <SegChip
                    key={sz}
                    label={sz === 'A4' ? 'A4 (210×297mm)' : 'Letter (8.5×11")'}
                    active={(opts.pageSize ?? 'A4') === sz}
                    onClick={() => onUpdateOptions({ pageSize: sz })}
                  />
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* OFFLINE OCR OPTIONS (Image / Scanned PDF -> TXT / MD / DOCX) */}
      {isOcrTarget && (
        <div className="space-y-3">
          {item.sourceFormat === 'pdf' && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '扫描件 PDF 文字识别策略' : 'PDF Text / OCR Strategy'}
              </span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'auto', zh: '自动检测扫描件', en: 'Auto Scanned' },
                    { id: 'force', zh: '强制离线 OCR', en: 'Force OCR' },
                    { id: 'off', zh: '仅提取文字层', en: 'Text Layer Only' },
                  ] as const
                ).map((m) => (
                  <SegChip
                    key={m.id}
                    label={lang === 'zh' ? m.zh : m.en}
                    active={(opts.ocrMode ?? 'auto') === m.id}
                    onClick={() => onUpdateOptions({ ocrMode: m.id })}
                  />
                ))}
              </div>
            </div>
          )}

          {(item.category === 'image' || (opts.ocrMode ?? 'auto') !== 'off') && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '离线 OCR 识别语言' : 'Offline OCR Language'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    { id: 'auto', zh: '自动识别', en: 'Auto' },
                    { id: 'zh-Hans', zh: '简体中文', en: 'Chinese (Simp)' },
                    { id: 'zh+en', zh: '中英混合', en: 'ZH + EN' },
                    { id: 'zh-Hant', zh: '繁體中文', en: 'Chinese (Trad)' },
                    { id: 'en', zh: 'English', en: 'English' },
                    { id: 'ja', zh: '日本語', en: 'Japanese' },
                  ] as const
                ).map((l) => (
                  <SegChip
                    key={l.id}
                    label={lang === 'zh' ? l.zh : l.en}
                    active={(opts.ocrLanguage ?? 'auto') === l.id}
                    onClick={() => onUpdateOptions({ ocrLanguage: l.id })}
                  />
                ))}
              </div>
              <p className="text-[11px] text-[var(--ink-3)]">
                {lang === 'zh'
                  ? '纯本地离线识别，Windows 10/11 优先调用原生 Windows.Media.Ocr，其余平台自动回退本地 Tesseract。'
                  : '100% offline recognition via native Windows.Media.Ocr on Windows 10/11 or local Tesseract fallback.'}
              </p>
            </div>
          )}
        </div>
      )}

      {/* ARCHIVE COMPRESSION */}
      {isArchiveTarget && (
        <RotaryDial
          label={lang === 'zh' ? '压缩等级' : 'Compression Level'}
          value={opts.compressionLevel ?? 6}
          min={1}
          max={9}
          onChange={(v) => onUpdateOptions({ compressionLevel: v })}
        />
      )}

      {!isImageTarget && !isPdfToImageTarget && !isPdfToolboxTarget && !isVideoFrameTarget && !isVideoTarget && !isAudioTarget && !isDataTarget && !isPdfOrHtmlTarget && !isOcrTarget && !isArchiveTarget && (
        <p className="text-[11.5px] text-[var(--ink-3)]">
          {lang === 'zh' ? '已启用最佳无损默认参数，无需额外配置。' : 'Optimal defaults active.'}
        </p>
      )}
    </div>
  );
}

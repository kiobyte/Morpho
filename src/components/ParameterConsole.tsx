import { useState } from 'react';
import { Check, LockSimple, LockSimpleOpen } from '@phosphor-icons/react';
import type { ConversionOptions, UploadedFileItem } from '../../shared/types';
import type { Lang } from '../i18n/strings';
import { RotaryDial } from './RotaryDial';
import { soundEngine } from '../utils/soundEngine';

interface ParameterConsoleProps {
  item: UploadedFileItem;
  lang: Lang;
  onUpdateOptions: (patch: Partial<ConversionOptions>) => void;
}

/** Single-select radio preset chip */
function SegChip({
  label,
  active,
  onClick,
}: {
  label: string;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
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
    </button>
  );
}

/** Multi-select boolean toggle chip with unmistakable checkbox indicator */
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
    <button
      type="button"
      role="checkbox"
      aria-checked={active}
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
        {active && <Check size={9} weight="bold" />}
      </span>
      <span className="truncate">{label}</span>
    </button>
  );
}

export function ParameterConsole({ item, lang, onUpdateOptions }: ParameterConsoleProps) {
  const opts = item.options;
  const target = item.targetFormat;
  const [customDimsOpen, setCustomDimsOpen] = useState(false);
  const [lockAspect, setLockAspect] = useState(true);

  const isImageTarget =
    ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'tga', 'ppm', 'qoi', 'jp2'].includes(target) &&
    item.category === 'image';
  const isPdfToImageTarget =
    (item.sourceFormat === 'pdf' || item.sourceFormat === 'html') &&
    ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'].includes(target);
  const isVideoTarget =
    ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'apng', 'webp'].includes(target) &&
    item.category === 'video';
  const isAudioTarget = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'].includes(target);
  const isDataTarget = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'sql', 'ts', 'css'].includes(target);
  const isPdfOrHtmlTarget = ['pdf', 'html'].includes(target) && item.category !== 'image';
  const isArchiveTarget = ['zip', 'targz', 'gz'].includes(target);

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

  const handleCustomWidth = (raw: string) => {
    const w = raw ? Number(raw) : undefined;
    if (w && lockAspect && origW && origH) {
      onUpdateOptions({ width: w, height: Math.max(1, Math.round((w / origW) * origH)), resizePercent: undefined });
    } else {
      onUpdateOptions({ width: w, resizePercent: undefined });
    }
  };

  const handleCustomHeight = (raw: string) => {
    const h = raw ? Number(raw) : undefined;
    if (h && lockAspect && origW && origH) {
      onUpdateOptions({ height: h, width: Math.max(1, Math.round((h / origH) * origW)), resizePercent: undefined });
    } else {
      onUpdateOptions({ height: h, resizePercent: undefined });
    }
  };

  return (
    <div className="space-y-3.5 border-t border-[var(--border)] pt-4">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wide text-[var(--ink-3)]">
          {lang === 'zh' ? '参数调谐' : 'PARAMETERS'}
        </span>
        <span className="font-mono-tech text-[10.5px] text-[var(--ink-3)]">
          {target.toUpperCase()}
        </span>
      </div>

      {/* IMAGE PARAMETERS */}
      {isImageTarget && (
        <div className="space-y-3.5">
          {['jpg', 'webp', 'avif', 'png', 'tiff'].includes(target) && (
            <RotaryDial
              label={lang === 'zh' ? '压缩画质' : 'Quality'}
              value={qualityVal}
              min={10}
              max={100}
              unit="%"
              tierLabel={qualityTier}
              detents={[60, 75, 84, 95]}
              onChange={(v) => onUpdateOptions({ quality: v })}
            />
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
                    <input
                      type="number"
                      min={16}
                      max={8192}
                      placeholder={origW ? String(origW) : 'Auto'}
                      value={opts.width ?? ''}
                      onChange={(e) => handleCustomWidth(e.target.value)}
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
                    <input
                      type="number"
                      min={16}
                      max={8192}
                      placeholder={origH ? String(origH) : 'Auto'}
                      value={opts.height ?? ''}
                      onChange={(e) => handleCustomHeight(e.target.value)}
                      className="desk-input font-mono-tech h-7.5 w-full rounded-md px-2 text-[12px]"
                    />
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
            <div className="grid grid-cols-2 gap-2">
              <SegChip
                label={lang === 'zh' ? '多页纵向拼接长图' : 'Stitch Pages Vertically'}
                active={(opts.pdfPageMode ?? 'stitch') === 'stitch'}
                onClick={() => onUpdateOptions({ pdfPageMode: 'stitch' })}
              />
              <SegChip
                label={lang === 'zh' ? '仅导出第 1 页' : 'First Page Only'}
                active={opts.pdfPageMode === 'first'}
                onClick={() => onUpdateOptions({ pdfPageMode: 'first' })}
              />
            </div>
          </div>
        </div>
      )}

      {/* VIDEO PARAMETERS */}
      {isVideoTarget && (
        <div className="space-y-3">
          {['mp4', 'webm', 'mkv', 'mov', 'flv'].includes(target) && (
            <RotaryDial
              label={lang === 'zh' ? 'CRF 编码系数 (越小越清晰)' : 'CRF Quality'}
              value={opts.crf ?? 23}
              min={16}
              max={34}
              onChange={(v) => onUpdateOptions({ crf: v })}
            />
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
                  active={(opts.resolution ?? 'original') === res}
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
                  active={(opts.fps ?? 0) === fps}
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
        </div>
      )}

      {/* AUDIO PARAMETERS */}
      {isAudioTarget && (
        <div className="space-y-3">
          {!['wav', 'flac', 'aiff'].includes(target) && (
            <div className="space-y-1.5">
              <span className="block text-[11.5px] font-medium text-[var(--ink-2)]">
                {lang === 'zh' ? '比特率' : 'Bitrate'}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {(['320k', '256k', '192k', '128k', '64k'] as const).map((br) => (
                  <SegChip
                    key={br}
                    label={br}
                    active={(opts.audioBitrate ?? '192k') === br}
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
              {(target === 'opus' ? ([48000] as const) : ([48000, 44100, 22050] as const)).map((sr) => (
                <SegChip
                  key={sr}
                  label={`${sr / 1000}kHz`}
                  active={(opts.sampleRate ?? (target === 'opus' ? 48000 : 44100)) === sr}
                  onClick={() => onUpdateOptions({ sampleRate: sr })}
                />
              ))}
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
              <SegChip
                label={lang === 'zh' ? '响度均衡' : 'Loudnorm'}
                active={Boolean(opts.normalizeAudio)}
                onClick={() => onUpdateOptions({ normalizeAudio: !opts.normalizeAudio })}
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

      {/* DOCUMENT THEME */}
      {isPdfOrHtmlTarget && (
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

      {!isImageTarget && !isPdfToImageTarget && !isVideoTarget && !isAudioTarget && !isDataTarget && !isPdfOrHtmlTarget && !isArchiveTarget && (
        <p className="text-[11.5px] text-[var(--ink-3)]">
          {lang === 'zh' ? '已启用最佳无损默认参数，无需额外配置。' : 'Optimal defaults active.'}
        </p>
      )}
    </div>
  );
}

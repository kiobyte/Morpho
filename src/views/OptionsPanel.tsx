import { useMemo, useState, type ReactNode } from 'react';
import { LockSimple, LockSimpleOpen } from '@phosphor-icons/react';
import type {
  ConversionOptions,
  CropAspectPreset,
  CropGravity,
  EngineCapabilities,
  OcrLanguage,
  PdfCompressPreset,
  PdfSplitMode,
  UploadedFileItem,
  WatermarkPosition,
} from '../../shared/types';
import {
  audioBitratesFor,
  fitAudioBitrate,
  fitSampleRate,
  hasChannelChoice,
  MAX_VOLUME,
  REMUX_TARGETS,
  remuxOptions,
  sampleRatesFor,
  videoCodecsFor,
} from '../../shared/mediaLimits';
import { parsePdfPageRange } from '../../shared/pdfRange';
import { plural, said, tr } from '../i18n/lang';
import { NumberField } from '../ui/NumberField';
import { Choice, IconButton, Ruler, Setting, SettingRows, SwitchLine, Toggle } from '../ui/controls';
import { formatBytes } from '../utils/formatUtils';

const IMAGE_TARGETS = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'tga', 'ppm', 'qoi', 'jp2'];
const PAGE_IMAGE_TARGETS = ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'];
const FRAME_TARGETS = ['png', 'jpg', 'bmp', 'tiff', 'avif', 'ico'];
const VIDEO_TARGETS = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'apng', 'webp'];
const AUDIO_TARGETS = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'];
const DATA_TARGETS = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'sql', 'ts', 'css'];
const ANIMATED = ['gif', 'webp', 'apng'];

interface OptionsPanelProps {
  item: UploadedFileItem;
  capabilities: EngineCapabilities;
  onChange: (patch: Partial<ConversionOptions>) => void;
}

interface GroupProps {
  item: UploadedFileItem;
  target: string;
  opts: ConversionOptions;
  set: (patch: Partial<ConversionOptions>) => void;
}

/** Which settings a conversion has, by what goes in and what comes out. */
export function OptionsPanel({ item, capabilities, onChange }: OptionsPanelProps) {
  const { targetFormat: target, options: opts, category, sourceFormat } = item;
  const group: GroupProps = { item, target, opts, set: onChange };
  const paged = sourceFormat === 'pdf' || sourceFormat === 'html';
  const parts: ReactNode[] = [];

  if (category === 'image' && IMAGE_TARGETS.includes(target)) parts.push(<ImageOptions key="image" {...group} />);
  if (paged && PAGE_IMAGE_TARGETS.includes(target)) parts.push(<PageImageOptions key="pages" {...group} />);
  if (category === 'video' && FRAME_TARGETS.includes(target)) parts.push(<FrameOptions key="frame" {...group} />);
  if (category === 'video' && VIDEO_TARGETS.includes(target)) {
    parts.push(<VideoOptions key="video" {...group} capabilities={capabilities} />);
  }
  if (AUDIO_TARGETS.includes(target)) parts.push(<AudioOptions key="audio" {...group} />);
  if (DATA_TARGETS.includes(target)) parts.push(<DataOptions key="data" {...group} />);
  if (sourceFormat === 'pdf' && target === 'pdf') parts.push(<PdfTools key="pdf" {...group} />);
  // LibreOffice lays these out as they are, on the paper that they were written for
  const keepsLayout =
    ['doc', 'odt', 'pptx'].includes(sourceFormat) || (['docx', 'rtf'].includes(sourceFormat) && capabilities?.libreOfficeAvailable);
  if (category !== 'image' && (target === 'html' || (target === 'pdf' && sourceFormat !== 'pdf' && !keepsLayout))) {
    parts.push(<LayoutOptions key="layout" {...group} />);
  }
  if ((category === 'image' || sourceFormat === 'pdf') && ['txt', 'md', 'docx'].includes(target)) {
    parts.push(<OcrOptions key="ocr" {...group} />);
  }
  if (['zip', 'targz', 'gz', '7z'].includes(target)) {
    parts.push(
      <Ruler
        key="archive"
        label={tr('压缩力度', 'Compression')}
        value={opts.compressionLevel ?? 6}
        min={1}
        max={9}
        note={tr('越大越小，也越慢', 'Higher is smaller, slower')}
        onChange={(compressionLevel) => onChange({ compressionLevel })}
      />
    );
  }

  if (parts.length === 0) {
    return <p className="text-soft">{tr('这种转换没有要调的设置。', 'Nothing to set up for this conversion.')}</p>;
  }
  return (
    <SettingRows>
      <div className="setting-rows">{parts}</div>
    </SettingRows>
  );
}

const qualityNote = (quality: number) =>
  quality >= 92 ? tr('几乎无损', 'Nearly lossless') : quality >= 75 ? tr('均衡', 'Balanced') : tr('体积优先', 'Small file');

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  return (
    <label className="chip inline-flex items-center gap-2 pl-1.5">
      <input
        type="color"
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="size-5 cursor-pointer appearance-none overflow-hidden rounded-md border-0 bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:border-0"
      />
      {value.toUpperCase()}
    </label>
  );
}

function ImageOptions({ item, target, opts, set }: GroupProps) {
  const [exact, setExact] = useState(Boolean(opts.width || opts.height));
  const [locked, setLocked] = useState(true);
  const quality = opts.quality ?? 84;
  const lossy = ['jpg', 'webp', 'avif', 'tiff'].includes(target) || (target === 'png' && Boolean(opts.pngPalette || opts.targetSizeKB));
  const canLimit = ['jpg', 'webp', 'avif', 'png'].includes(target);
  const [w0, h0] = [item.metadata?.width, item.metadata?.height];
  const watermark = opts.watermarkText?.trim();

  if (target === 'ico') {
    const sizes = opts.icoSizes?.length ? opts.icoSizes : [16, 32, 48, 64, 128];
    return (
      <>
        <Setting label={tr('图标里包含的尺寸', 'Sizes in the icon')} now={sizes.join(', ')}>
          <div className="flex flex-wrap gap-1.5">
            {[16, 32, 48, 64, 128, 256].map((size) => (
              <Toggle
                key={size}
                label={String(size)}
                on={sizes.includes(size)}
                onChange={(on) => {
                  const next = on ? [...sizes, size].sort((a, b) => a - b) : sizes.filter((s) => s !== size);
                  if (next.length > 0) set({ icoSizes: next });
                }}
              />
            ))}
          </div>
        </Setting>
        <Adjustments opts={opts} set={set} />
      </>
    );
  }

  const setWidth = (width: number | undefined) =>
    set({ width, resizePercent: undefined, ...(width && locked && w0 && h0 ? { height: Math.max(1, Math.round((width / w0) * h0)) } : {}) });
  const setHeight = (height: number | undefined) =>
    set({ height, resizePercent: undefined, ...(height && locked && w0 && h0 ? { width: Math.max(1, Math.round((height / h0) * w0)) } : {}) });

  return (
    <>
      {target === 'png' && (
        <SwitchLine
          label={tr('减少颜色', 'Reduce colours')}
          hint={tr('最多 256 色，体积小很多，但有损', 'At most 256 colours: much smaller, but lossy')}
          checked={Boolean(opts.pngPalette)}
          onChange={(pngPalette) => set({ pngPalette })}
        />
      )}
      {lossy && (
        <Ruler
          label={opts.targetSizeKB && canLimit ? tr('画质上限', 'Quality at most') : tr('画质', 'Quality')}
          value={quality}
          min={10}
          max={100}
          note={qualityNote(quality)}
          marks={[60, 75, 84, 95]}
          onChange={(v) => set({ quality: v })}
        />
      )}
      {canLimit && (
        <Setting
          label={tr('文件不超过', 'File size at most')}
          now={opts.targetSizeKB ? formatBytes(opts.targetSizeKB * 1024) : undefined}
          hint={opts.targetSizeKB ? tr('会自动找到刚好放得下的画质，必要时缩小尺寸。', 'Finds the best quality that fits, and scales down if it has to.') : undefined}
        >
          <Choice
            label={tr('文件不超过', 'File size at most')}
            value={opts.targetSizeKB}
            options={[
              { value: undefined, label: tr('不限', 'Any') },
              { value: 100, label: '100 KB' },
              { value: 200, label: '200 KB' },
              { value: 500, label: '500 KB' },
              { value: 1024, label: '1 MB' },
            ]}
            onChange={(targetSizeKB) => set({ targetSizeKB })}
          />
          <NumberField
            aria-label={tr('自定大小，单位 KB', 'Own limit in KB')}
            min={10}
            max={51200}
            clearable
            placeholder={tr('或者填一个 KB 数', 'Or type a number of KB')}
            value={opts.targetSizeKB}
            onCommit={(targetSizeKB) => set({ targetSizeKB })}
          />
        </Setting>
      )}
      <Setting
        label={tr('尺寸', 'Size')}
        value={w0 && h0 ? tr(`原来 ${w0}×${h0}`, `Now ${w0}×${h0}`) : undefined}
        now={exact && (opts.width || opts.height) ? `${opts.width ?? tr('自动', 'auto')}×${opts.height ?? tr('自动', 'auto')}` : undefined}
      >
        <Choice
          label={tr('尺寸', 'Size')}
          value={exact ? 'exact' : opts.width ? `${opts.width}px` : `${opts.resizePercent ?? 100}%`}
          options={[
            { value: '100%', label: tr('原尺寸', 'Original') },
            { value: '75%', label: '75%' },
            { value: '50%', label: '50%' },
            { value: '1920px', label: tr('宽 1920', '1920 wide') },
            { value: '1080px', label: tr('宽 1080', '1080 wide') },
            { value: '640px', label: tr('宽 640', '640 wide') },
            { value: 'exact', label: tr('指定', 'Exact') },
          ]}
          onChange={(v) => {
            setExact(v === 'exact');
            if (v === 'exact') return;
            const n = parseInt(v, 10);
            set(v.endsWith('%') ? { width: undefined, height: undefined, resizePercent: n } : { width: n, height: undefined, resizePercent: undefined });
          }}
        />
        {exact && (
          <div className="flex items-center gap-1.5">
            <NumberField aria-label={tr('宽', 'Width')} min={16} max={8192} clearable placeholder={w0 ? String(w0) : tr('宽', 'Width')} value={opts.width} onCommit={setWidth} />
            <IconButton label={locked ? tr('保持比例', 'Keep proportions') : tr('宽高各自设', 'Free proportions')} aria-pressed={locked} onClick={() => setLocked(!locked)}>
              {locked ? <LockSimple size={16} weight="fill" /> : <LockSimpleOpen size={16} />}
            </IconButton>
            <NumberField aria-label={tr('高', 'Height')} min={16} max={8192} clearable placeholder={h0 ? String(h0) : tr('高', 'Height')} value={opts.height} onCommit={setHeight} />
          </div>
        )}
      </Setting>
      <CropSetting opts={opts} set={set} />
      <Setting label={tr('文字水印', 'Text watermark')} now={watermark || tr('没有', 'None')}>
        <input
          className="field"
          aria-label={tr('水印文字', 'Watermark text')}
          maxLength={120}
          value={opts.watermarkText ?? ''}
          placeholder={tr('留空就不加', 'Leave empty for none')}
          onChange={(e) => set({ watermarkText: e.target.value })}
        />
        {watermark && (
          <>
            <Choice
              label={tr('水印位置', 'Watermark position')}
              value={opts.watermarkPosition ?? 'bottom-right'}
              options={(
                [
                  ['bottom-right', tr('右下', 'Bottom right')],
                  ['bottom-left', tr('左下', 'Bottom left')],
                  ['top-right', tr('右上', 'Top right')],
                  ['top-left', tr('左上', 'Top left')],
                  ['center', tr('正中', 'Centre')],
                  ['tile', tr('斜铺满图', 'Tiled')],
                ] as Array<[WatermarkPosition, string]>
              ).map(([value, label]) => ({ value, label }))}
              onChange={(watermarkPosition) => set({ watermarkPosition })}
            />
            <Ruler
              label={tr('水印不透明度', 'Watermark opacity')}
              value={Math.round((opts.watermarkOpacity ?? 0.48) * 100)}
              min={10}
              max={100}
              unit="%"
              onChange={(v) => set({ watermarkOpacity: v / 100 })}
            />
            <div className="flex flex-wrap items-center gap-1.5">
              <Choice
                label={tr('水印大小', 'Watermark size')}
                value={opts.watermarkSize ?? 4.5}
                options={[
                  { value: 3, label: tr('小', 'Small') },
                  { value: 4.5, label: tr('中', 'Medium') },
                  { value: 7, label: tr('大', 'Large') },
                ]}
                onChange={(watermarkSize) => set({ watermarkSize })}
              />
              <ColorField label={tr('水印颜色', 'Watermark colour')} value={opts.watermarkColor ?? '#ffffff'} onChange={(watermarkColor) => set({ watermarkColor })} />
            </div>
          </>
        )}
      </Setting>
      {target === 'jpg' && (
        <Setting label={tr('透明处填成', 'Fill transparency with')}>
          <div className="flex flex-wrap items-center gap-1.5">
            <Choice
              label={tr('透明处填成', 'Fill transparency with')}
              value={(opts.background ?? '#ffffff').toLowerCase()}
              options={[
                { value: '#ffffff', label: tr('白', 'White') },
                { value: '#000000', label: tr('黑', 'Black') },
                { value: '#f3f4f6', label: tr('浅灰', 'Light grey') },
              ]}
              onChange={(background) => set({ background })}
            />
            <ColorField label={tr('其他颜色', 'Another colour')} value={opts.background ?? '#ffffff'} onChange={(background) => set({ background })} />
          </div>
        </Setting>
      )}
      <Adjustments opts={opts} set={set} />
    </>
  );
}

/** For pictures and videos alike. */
function CropSetting({ opts, set }: Pick<GroupProps, 'opts' | 'set'>) {
  return (
    <Setting label={tr('裁剪', 'Crop')}>
      <Choice
        label={tr('裁剪', 'Crop')}
        value={opts.cropAspect ?? 'none'}
        options={(
          [
            ['none', tr('不裁', 'None')],
            ['1:1', '1:1'],
            ['4:3', '4:3'],
            ['3:2', '3:2'],
            ['16:9', '16:9'],
            ['9:16', '9:16'],
            ['4:5', '4:5'],
            ['custom', tr('自定', 'Other')],
          ] as Array<[CropAspectPreset, string]>
        ).map(([value, label]) => ({ value, label }))}
        onChange={(cropAspect) => set({ cropAspect, ...(cropAspect === 'custom' && !opts.cropCustomRatio ? { cropCustomRatio: '21:9' } : {}) })}
      />
      {opts.cropAspect === 'custom' && (
        <input
          className="field"
          aria-label={tr('宽高比', 'Aspect ratio')}
          value={opts.cropCustomRatio ?? '21:9'}
          placeholder="21:9"
          onChange={(e) => set({ cropCustomRatio: e.target.value })}
        />
      )}
      {opts.cropAspect && opts.cropAspect !== 'none' && (
        <Choice
          label={tr('保留哪一部分', 'Part to keep')}
          value={opts.cropGravity ?? 'center'}
          options={(
            [
              ['center', tr('中间', 'Middle')],
              ['top', tr('上边', 'Top')],
              ['bottom', tr('下边', 'Bottom')],
              ['left', tr('左边', 'Left')],
              ['right', tr('右边', 'Right')],
            ] as Array<[CropGravity, string]>
          ).map(([value, label]) => ({ value, label }))}
          onChange={(cropGravity) => set({ cropGravity })}
        />
      )}
    </Setting>
  );
}

function VideoEdits({ opts, set }: Pick<GroupProps, 'opts' | 'set'>) {
  const on = [opts.rotate && `${opts.rotate}°`, opts.flop && tr('左右翻转', 'Mirror')].filter(Boolean);
  return (
    <>
      <CropSetting opts={opts} set={set} />
      <Setting label={tr('转个方向', 'Turn')} now={on.join(tr('、', ', ')) || tr('不转', 'As it is')}>
        <div className="flex flex-wrap gap-1.5">
          <TurnButtons opts={opts} set={set} />
        </div>
      </Setting>
    </>
  );
}

function TurnButtons({ opts, set }: Pick<GroupProps, 'opts' | 'set'>) {
  return (
    <>
      <Toggle
        label={opts.rotate ? tr(`旋转 ${opts.rotate}°`, `Turned ${opts.rotate}°`) : tr('旋转 90°', 'Turn 90°')}
        on={Boolean(opts.rotate)}
        onChange={() => set({ rotate: (((opts.rotate ?? 0) + 90) % 360) as 0 | 90 | 180 | 270 })}
      />
      <Toggle label={tr('左右翻转', 'Mirror')} on={Boolean(opts.flop)} onChange={(flop) => set({ flop })} />
    </>
  );
}

function VolumeRuler({ opts, set }: Pick<GroupProps, 'opts' | 'set'>) {
  const volume = opts.volume ?? 100;
  return (
    <Ruler
      label={tr('音量', 'Volume')}
      value={volume}
      min={0}
      max={MAX_VOLUME}
      unit="%"
      note={volume === 100 ? tr('原样', 'As it is') : volume === 0 ? tr('没有声音', 'Silent') : volume > 100 ? tr('更响', 'Louder') : tr('更轻', 'Quieter')}
      marks={[50, 100, 200]}
      onChange={(v) => set({ volume: v === 100 ? undefined : v })}
    />
  );
}

function Adjustments({ opts, set }: Pick<GroupProps, 'opts' | 'set'>) {
  const on = [
    opts.grayscale && tr('黑白', 'Black and white'),
    opts.sharpen && tr('锐化', 'Sharpen'),
    opts.rotate && `${opts.rotate}°`,
    opts.flop && tr('左右翻转', 'Mirror'),
    opts.stripMetadata && tr('去掉拍摄信息', 'Without photo details'),
  ].filter(Boolean);
  return (
    <Setting label={tr('调整', 'Adjust')} now={on.join(tr('、', ', ')) || tr('没有', 'None')}>
      <div className="flex flex-wrap gap-1.5">
        <Toggle label={tr('黑白', 'Black and white')} on={Boolean(opts.grayscale)} onChange={(grayscale) => set({ grayscale })} />
        <Toggle label={tr('锐化', 'Sharpen')} on={Boolean(opts.sharpen)} onChange={(sharpen) => set({ sharpen })} />
        <TurnButtons opts={opts} set={set} />
        <Toggle
          label={tr('去掉拍摄信息', 'Remove photo details')}
          title={tr('拍摄地点、时间、相机型号等', 'Place, time, camera and so on')}
          on={Boolean(opts.stripMetadata)}
          onChange={(stripMetadata) => set({ stripMetadata })}
        />
      </div>
    </Setting>
  );
}

function PageImageOptions({ item, target, opts, set }: GroupProps) {
  const quality = opts.quality ?? 84;
  return (
    <>
      <Setting
        label={tr('多页怎么存', 'Several pages')}
        hint={opts.pdfPageMode ? undefined : tr('不选的话，8 页以内拼成长图，再多就每页一张。', 'By default up to 8 pages become one tall picture, more become one picture each.')}
      >
        <Choice
          label={tr('多页怎么存', 'Several pages')}
          value={opts.pdfPageMode ?? ((item.metadata?.pages ?? 1) > 8 ? 'pages' : 'stitch')}
          options={[
            { value: 'pages', label: tr('每页一张', 'One each') },
            { value: 'stitch', label: tr('拼成长图', 'One tall picture') },
            { value: 'first', label: tr('只要第一页', 'First page only') },
          ]}
          onChange={(pdfPageMode) => set({ pdfPageMode: pdfPageMode as ConversionOptions['pdfPageMode'] })}
        />
      </Setting>
      {['jpg', 'webp', 'avif', 'tiff'].includes(target) && (
        <Ruler label={tr('画质', 'Quality')} value={quality} min={40} max={100} note={qualityNote(quality)} marks={[65, 80, 90]} onChange={(v) => set({ quality: v })} />
      )}
    </>
  );
}

function FrameOptions({ item, opts, set }: GroupProps) {
  const length = item.metadata?.duration;
  return (
    <>
      <Setting
        label={tr('取哪一秒的画面', 'Which moment')}
        now={opts.frameTime === undefined ? tr('自动', 'Automatic') : tr(`第 ${opts.frameTime} 秒`, `At ${opts.frameTime} s`)}
        value={length ? tr(`全长 ${length} 秒`, `${length} s long`) : undefined}
      >
        <NumberField
          aria-label={tr('秒', 'Seconds')}
          min={0}
          max={length ?? 36000}
          step={0.1}
          integer={false}
          clearable
          placeholder={tr('留空取前四分之一处', 'Empty: a quarter of the way in')}
          value={opts.frameTime}
          onCommit={(frameTime) => set({ frameTime })}
        />
      </Setting>
      <VideoEdits opts={opts} set={set} />
    </>
  );
}

function TrimFields({ item, opts, set }: Pick<GroupProps, 'item' | 'opts' | 'set'>) {
  const length = item.metadata?.duration;
  return (
    <Setting
      label={tr('只要一段', 'Only a part')}
      now={
        opts.trimStart === undefined && opts.trimEnd === undefined
          ? tr('全部', 'All of it')
          : tr(`${opts.trimStart ?? 0} 到 ${opts.trimEnd ?? length ?? '末尾'} 秒`, `${opts.trimStart ?? 0} to ${opts.trimEnd ?? length ?? 'the end'} s`)
      }
      value={length ? tr(`全长 ${length} 秒`, `${length} s long`) : undefined}
    >
      <div className="flex items-center gap-2">
        <NumberField aria-label={tr('从第几秒', 'From second')} min={0} step={0.1} integer={false} clearable placeholder={tr('从 0 秒', 'From 0 s')} value={opts.trimStart} onCommit={(trimStart) => set({ trimStart })} />
        <NumberField aria-label={tr('到第几秒', 'To second')} min={0} step={0.1} integer={false} clearable placeholder={length ? tr(`到 ${length} 秒`, `To ${length} s`) : tr('到结尾', 'To the end')} value={opts.trimEnd} onCommit={(trimEnd) => set({ trimEnd })} />
      </div>
    </Setting>
  );
}

function VideoOptions({ item, target, opts, set, capabilities }: GroupProps & { capabilities: EngineCapabilities }) {
  const animated = ANIMATED.includes(target);
  const canCopy = REMUX_TARGETS.has(target);
  const codecs = videoCodecsFor(target);
  const codec = codecs.includes(opts.videoCodec ?? 'auto') ? (opts.videoCodec ?? 'auto') : 'auto';
  const gpus = capabilities.hwEncoders ?? [];
  const crf = opts.crf ?? 23;
  const limit = opts.targetSizeKB && opts.targetSizeKB / 1024;
  const shownLimit = limit && Math.round(limit * 10) / 10;
  return (
    <>
      {canCopy && (
        <SwitchLine
          label={tr('只换外壳', 'Keep the video as it is')}
          hint={tr('画面原样搬过去，很快，没有损失', 'Moves it into the new container: fast, nothing lost')}
          checked={Boolean(opts.remuxCopy)}
          onChange={(remuxCopy) => set(remuxOptions(remuxCopy))}
        />
      )}
      {(!canCopy || !opts.remuxCopy) && (
        <>
          {!animated && (
            <Setting
              label={tr('文件不超过', 'File size at most')}
              now={shownLimit ? `${shownLimit} MB` : undefined}
              hint={
                limit
                  ? tr('按片长算出放得下的画质，必要时缩小画面，要多花一倍时间。', 'Works out the quality that fits its length, and scales down if it has to. Takes twice as long.')
                  : undefined
              }
            >
              <Choice
                label={tr('文件不超过', 'File size at most')}
                value={limit}
                options={[
                  { value: undefined, label: tr('不限', 'Any') },
                  ...[10, 25, 50, 100].map((value) => ({ value, label: `${value} MB` })),
                ]}
                onChange={(mb) => set({ targetSizeKB: mb && mb * 1024 })}
              />
              <NumberField
                aria-label={tr('自定大小，单位 MB', 'Own limit in MB')}
                min={1}
                max={51200}
                clearable
                placeholder={tr('或者填一个 MB 数', 'Or type a number of MB')}
                value={shownLimit || undefined}
                onCommit={(mb) => set({ targetSizeKB: mb && mb * 1024 })}
              />
            </Setting>
          )}
          {!limit && ['mp4', 'webm', 'mkv', 'mov', 'flv', 'm4v', 'mpegts', '3gp'].includes(target) && (
            // CRF counts the other way round; what people set is quality
            <Ruler
              label={tr('画质', 'Quality')}
              value={50 - crf}
              min={16}
              max={34}
              note={crf <= 19 ? tr('很清晰', 'Very sharp') : crf <= 25 ? tr('均衡', 'Balanced') : tr('体积优先', 'Small file')}
              marks={[27]}
              onChange={(v) => set({ crf: 50 - v })}
            />
          )}
          <Setting label={tr('清晰度', 'Resolution')}>
            <Choice
              label={tr('清晰度', 'Resolution')}
              value={opts.resolution ?? (animated ? '480p' : 'original')}
              options={(['original', '1080p', '720p', '480p', '360p'] as const).map((value) => ({ value, label: value === 'original' ? tr('原样', 'Original') : value }))}
              onChange={(resolution) => set({ resolution })}
            />
          </Setting>
          <Setting label={tr('每秒帧数', 'Frames per second')}>
            <Choice
              label={tr('每秒帧数', 'Frames per second')}
              value={opts.fps || (animated ? 15 : 0)}
              options={[0, 60, 30, 24, 15, 10].map((value) => ({ value, label: value ? String(value) : tr('原样', 'Original') }))}
              onChange={(fps) => set({ fps })}
            />
          </Setting>
          {codecs.length > 0 && (
            <Setting label={tr('编码', 'Codec')}>
              <Choice
                label={tr('编码', 'Codec')}
                value={codec}
                options={codecs.map((value) => ({
                  value,
                  label: value === 'auto' ? tr('自动', 'Automatic') : value === 'h265' ? 'H.265' : value === 'h264' ? 'H.264' : value.toUpperCase(),
                }))}
                onChange={(videoCodec) => set({ videoCodec })}
              />
            </Setting>
          )}
          {gpus.length > 0 && ['mp4', 'mkv', 'mov', 'm4v', 'flv', 'mpegts', 'webm'].includes(target) && (
            <Setting label={tr('用什么算', 'Encode with')} hint={tr('显卡快得多，同样体积下画质略低。', 'The graphics card is much faster at slightly lower quality.')}>
              <Choice
                label={tr('用什么算', 'Encode with')}
                value={opts.hardwareAccel ?? 'cpu'}
                options={[
                  { value: 'cpu', label: tr('处理器', 'Processor') },
                  { value: 'auto', label: tr('自动选显卡', 'Any graphics card') },
                  ...gpus.map((g) => ({ value: g.vendor, label: g.label })),
                ]}
                onChange={(hardwareAccel) => set({ hardwareAccel: hardwareAccel as ConversionOptions['hardwareAccel'] })}
              />
            </Setting>
          )}
        </>
      )}
      <TrimFields item={item} opts={opts} set={set} />
      {(!canCopy || !opts.remuxCopy) && <VideoEdits opts={opts} set={set} />}
      {!animated && !opts.muteAudio && <VolumeRuler opts={opts} set={set} />}
      {!animated && <SwitchLine label={tr('去掉声音', 'Remove the sound')} checked={Boolean(opts.muteAudio)} onChange={(muteAudio) => set({ muteAudio })} />}
    </>
  );
}

function AudioOptions({ item, target, opts, set }: GroupProps) {
  const rate = fitSampleRate(target, opts.sampleRate);
  const channels = opts.channels === 'mono' ? 1 : 2;
  const bitrates = audioBitratesFor(target, rate, channels);
  return (
    <>
      {bitrates.length > 0 && (
        <Setting label={tr('音质', 'Bit rate')} value="kbps" now={`${fitAudioBitrate(target, opts.audioBitrate, rate, channels)?.replace('k', '')} kbps`}>
          <Choice
            label={tr('音质', 'Bit rate')}
            value={fitAudioBitrate(target, opts.audioBitrate, rate, channels)}
            options={bitrates.map((value) => ({ value, label: value.replace('k', '') }))}
            onChange={(audioBitrate) => set({ audioBitrate })}
          />
        </Setting>
      )}
      <Setting label={tr('采样率', 'Sample rate')} value="kHz" now={`${rate / 1000} kHz`}>
        <Choice label={tr('采样率', 'Sample rate')} value={rate} options={sampleRatesFor(target).map((value) => ({ value, label: String(value / 1000) }))} onChange={(sampleRate) => set({ sampleRate })} />
      </Setting>
      {hasChannelChoice(target) && (
        <Setting label={tr('声道', 'Channels')}>
          <Choice
            label={tr('声道', 'Channels')}
            value={opts.channels ?? 'stereo'}
            options={[
              { value: 'stereo', label: tr('立体声', 'Stereo') },
              { value: 'mono', label: tr('单声道', 'Mono') },
            ]}
            onChange={(v) => set({ channels: v as ConversionOptions['channels'] })}
          />
        </Setting>
      )}
      <Setting label={tr('速度', 'Speed')}>
        <Choice label={tr('速度', 'Speed')} value={opts.tempo ?? 1} options={[0.5, 0.75, 1, 1.25, 1.5, 2].map((value) => ({ value, label: `${value}×` }))} onChange={(tempo) => set({ tempo })} />
      </Setting>
      <TrimFields item={item} opts={opts} set={set} />
      {!opts.normalizeAudio && <VolumeRuler opts={opts} set={set} />}
      <SwitchLine
        label={tr('音量拉平', 'Even out the volume')}
        hint={tr('统一到广播常用的响度', 'To the loudness used in broadcasting')}
        checked={Boolean(opts.normalizeAudio)}
        onChange={(normalizeAudio) => set({ normalizeAudio })}
      />
    </>
  );
}

function DataOptions({ item, target, opts, set }: GroupProps) {
  const indented = ['json', 'yaml', 'xml', 'css'].includes(target);
  return (
    <>
      {indented && (
        <Setting label={tr('排版', 'Layout')}>
          <Choice
            label={tr('排版', 'Layout')}
            value={opts.pretty === false ? 0 : (opts.indent ?? 2)}
            options={[
              { value: 2, label: tr('缩进 2 格', 'Indent by 2') },
              { value: 4, label: tr('缩进 4 格', 'Indent by 4') },
              ...(target === 'yaml' ? [] : [{ value: 0, label: tr('压成一行', 'One line') }]),
            ]}
            onChange={(v) => set(v === 0 ? { pretty: false } : { pretty: true, indent: v as 2 | 4 })}
          />
        </Setting>
      )}
      {target === 'csv' && (
        <Setting label={tr('列之间用', 'Between columns')}>
          <Choice
            label={tr('列之间用', 'Between columns')}
            value={opts.csvDelimiter ?? ','}
            options={[
              { value: ',', label: tr('逗号', 'Comma') },
              { value: ';', label: tr('分号', 'Semicolon') },
              { value: '\t', label: tr('制表符', 'Tab') },
            ]}
            onChange={(csvDelimiter) => set({ csvDelimiter: csvDelimiter as ConversionOptions['csvDelimiter'] })}
          />
        </Setting>
      )}
      {target === 'sql' && (
        <Setting label={tr('表名', 'Table name')} now={opts.sqlTableName ?? 'mutabo_records'}>
          <input className="field" aria-label={tr('表名', 'Table name')} value={opts.sqlTableName ?? 'mutabo_records'} onChange={(e) => set({ sqlTableName: e.target.value })} />
        </Setting>
      )}
      {target === 'ts' && (
        <Setting label={tr('最外层类型的名字', 'Name of the outer type')} now={opts.tsInterfaceName ?? 'MutaboRoot'}>
          <input className="field" aria-label={tr('类型名', 'Type name')} value={opts.tsInterfaceName ?? 'MutaboRoot'} onChange={(e) => set({ tsInterfaceName: e.target.value })} />
        </Setting>
      )}
      {item.category === 'data' && <SwitchLine label={tr('按名字排序', 'Sort by name')} checked={Boolean(opts.sortKeys)} onChange={(sortKeys) => set({ sortKeys })} />}
      {(target === 'csv' || target === 'tsv') && (
        <SwitchLine
          label={tr('防止公式运行', 'Keep formulas from running')}
          hint={tr('给以 =、+、-、@ 开头的单元格加上单引号', 'Puts a quote before cells that start with =, +, - or @')}
          checked={Boolean(opts.csvBlockFormulas)}
          onChange={(csvBlockFormulas) => set({ csvBlockFormulas })}
        />
      )}
    </>
  );
}

function PdfTools({ item, opts, set }: GroupProps) {
  const split = opts.pdfOperation === 'split';
  const pages = item.metadata?.pages;
  const range = useMemo(() => (split && pages ? parsePdfPageRange(opts.pdfPageRange, pages) : null), [split, pages, opts.pdfPageRange]);
  const custom = (patch: Partial<ConversionOptions>) => set({ pdfCompressPreset: 'custom', ...patch });

  return (
    <>
      <Setting label={tr('做什么', 'What to do')}>
        <Choice
          label={tr('做什么', 'What to do')}
          value={split ? 'split' : 'compress'}
          options={[
            { value: 'compress', label: tr('压缩', 'Compress') },
            { value: 'split', label: tr('拆分', 'Split') },
          ]}
          onChange={(v) => set({ pdfOperation: v as ConversionOptions['pdfOperation'] })}
        />
      </Setting>
      {split ? (
        <>
          <Setting
            label={tr('要哪些页', 'Which pages')}
            now={opts.pdfPageRange?.trim() || tr('全部', 'All')}
            value={pages && tr(`共 ${pages} 页`, plural(pages, 'page'))}
            hint={
              range &&
              (range.ok ? (
                tr(`选中 ${range.value.pages.length} 页`, `${plural(range.value.pages.length, 'page')} picked`)
              ) : (
                <span className="text-bad">{said(range.error)}</span>
              ))
            }
          >
            <input
              className="field"
              aria-label={tr('页码', 'Pages')}
              value={opts.pdfPageRange ?? ''}
              placeholder={tr('全部，或 1-3, 5, 8-10', 'All, or 1-3, 5, 8-10')}
              onChange={(e) => set({ pdfPageRange: e.target.value })}
            />
            {pages !== undefined && pages > 1 && (
              <Choice
                label={tr('快速选页', 'Quick picks')}
                value={(opts.pdfPageRange ?? '').trim()}
                options={[
                  { value: '', label: tr('全部', 'All') },
                  { value: '1', label: tr('第一页', 'First') },
                  { value: `1-${Math.ceil(pages / 2)}`, label: tr('前一半', 'First half') },
                  { value: `${Math.ceil(pages / 2) + 1}-${pages}`, label: tr('后一半', 'Second half') },
                  { value: 'odd', label: tr('单数页', 'Odd') },
                  { value: 'even', label: tr('双数页', 'Even') },
                ].filter((o, i, all) => all.findIndex((x) => x.value === o.value) === i)}
                onChange={(pdfPageRange) => set({ pdfPageRange })}
              />
            )}
          </Setting>
          <Setting label={tr('存成', 'Save as')}>
            <Choice
              label={tr('存成', 'Save as')}
              value={opts.pdfSplitMode ?? 'extract'}
              options={(
                [
                  ['extract', tr('一个 PDF', 'One PDF')],
                  ['burst', tr('每页一个', 'One per page')],
                  ['ranges', tr('每段一个', 'One per range')],
                ] as Array<[PdfSplitMode, string]>
              ).map(([value, label]) => ({ value, label }))}
              onChange={(pdfSplitMode) => set({ pdfSplitMode })}
            />
          </Setting>
        </>
      ) : (
        <>
          <Setting label={tr('压到什么程度', 'How far')}>
            <Choice
              label={tr('压到什么程度', 'How far')}
              value={opts.pdfCompressPreset ?? 'balanced'}
              options={(
                [
                  ['screen', tr('最小', 'Smallest')],
                  ['balanced', tr('均衡', 'Balanced')],
                  ['print', tr('清晰', 'Sharp')],
                  ...(opts.pdfCompressPreset === 'custom' ? [['custom', tr('自定', 'Own')]] : []),
                ] as Array<[PdfCompressPreset, string]>
              ).map(([value, label]) => ({ value, label }))}
              onChange={(preset) => {
                const [dpi, quality] = { screen: [96, 55], balanced: [144, 72], print: [200, 85] }[preset as string] ?? [opts.pdfCompressDpi, opts.pdfCompressQuality];
                set({ pdfCompressPreset: preset, pdfCompressDpi: dpi, pdfCompressQuality: quality });
              }}
            />
          </Setting>
          <Ruler label={tr('图片精细度', 'Picture detail')} value={opts.pdfCompressDpi ?? 144} min={72} max={240} unit="DPI" marks={[96, 144, 200]} onChange={(pdfCompressDpi) => custom({ pdfCompressDpi })} />
          <Ruler label={tr('图片画质', 'Picture quality')} value={opts.pdfCompressQuality ?? 72} min={25} max={95} marks={[55, 72, 85]} onChange={(pdfCompressQuality) => custom({ pdfCompressQuality })} />
          <SwitchLine label={tr('图片变黑白', 'Pictures in black and white')} checked={Boolean(opts.pdfCompressGrayscale)} onChange={(pdfCompressGrayscale) => set({ pdfCompressGrayscale })} />
          <SwitchLine
            label={tr('整页变成图片', 'Turn pages into pictures')}
            hint={
              opts.pdfCompressRasterize
                ? tr('文字不能再选中、搜索，链接和表单也会失效。', 'Text can no longer be selected or searched; links and forms stop working.')
                : tr('关着时文字、链接和表单都照常可用。', 'While off, text, links and forms keep working.')
            }
            checked={Boolean(opts.pdfCompressRasterize)}
            onChange={(pdfCompressRasterize) => set({ pdfCompressRasterize })}
          />
        </>
      )}
    </>
  );
}

function LayoutOptions({ target, opts, set }: GroupProps) {
  return (
    <>
      <Setting label={tr('版式', 'Style')}>
        <Choice
          label={tr('版式', 'Style')}
          value={opts.pdfTheme ?? 'swiss'}
          options={[
            { value: 'swiss', label: tr('简洁', 'Plain') },
            { value: 'classic', label: tr('书籍', 'Book') },
            { value: 'mono', label: tr('等宽', 'Typewriter') },
          ]}
          onChange={(pdfTheme) => set({ pdfTheme: pdfTheme as ConversionOptions['pdfTheme'] })}
        />
      </Setting>
      {target === 'pdf' && (
        <Setting label={tr('纸张', 'Paper')}>
          <Choice
            label={tr('纸张', 'Paper')}
            value={opts.pageSize ?? 'A4'}
            options={[
              { value: 'A4', label: 'A4' },
              { value: 'Letter', label: 'Letter' },
            ]}
            onChange={(pageSize) => set({ pageSize: pageSize as ConversionOptions['pageSize'] })}
          />
        </Setting>
      )}
    </>
  );
}

function OcrOptions({ item, opts, set }: GroupProps) {
  return (
    <>
      {item.sourceFormat === 'pdf' && (
        <Setting label={tr('文字从哪来', 'Where the text comes from')}>
          <Choice
            label={tr('文字从哪来', 'Where the text comes from')}
            value={opts.ocrMode ?? 'auto'}
            options={[
              { value: 'auto', label: tr('自动判断', 'Automatic') },
              { value: 'force', label: tr('全部重新识别', 'Read every page') },
              { value: 'off', label: tr('只取现成文字', 'Existing text only') },
            ]}
            onChange={(ocrMode) => set({ ocrMode: ocrMode as ConversionOptions['ocrMode'] })}
          />
        </Setting>
      )}
      {(item.category === 'image' || (opts.ocrMode ?? 'auto') !== 'off') && (
        <Setting label={tr('图里的文字是', 'Language in the picture')} hint={tr('识别在这台电脑上完成，不联网。', 'Read on this computer, without the internet.')}>
          <Choice
            label={tr('图里的文字是', 'Language in the picture')}
            value={opts.ocrLanguage ?? 'auto'}
            options={(
              [
                ['auto', tr('自动', 'Automatic')],
                ['zh-Hans', '简体中文'],
                ['zh+en', tr('中英混排', 'Chinese and English')],
                ['zh-Hant', '繁體中文'],
                ['en', 'English'],
                ['ja', '日本語'],
              ] as Array<[OcrLanguage, string]>
            ).map(([value, label]) => ({ value, label }))}
            onChange={(ocrLanguage) => set({ ocrLanguage })}
          />
        </Setting>
      )}
    </>
  );
}

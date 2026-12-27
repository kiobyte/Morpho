import type { ConversionOptions, CropAspectPreset, PdfCompressPreset, PdfImageEncoding, PdfImagePageSize, PipelineStep } from '../../shared/types';
import { labelOf } from '../form/formats';
import { REMUX_TARGETS, remuxOptions } from '../../shared/mediaLimits';
import { tr } from '../i18n/lang';
import { NumberField } from '../ui/NumberField';
import { Choice, Ruler, Setting, SwitchLine } from '../ui/controls';

interface StepOptionsProps {
  step: PipelineStep;
  onStep: (patch: Partial<PipelineStep>) => void;
  onOptions: (patch: Partial<ConversionOptions>) => void;
}

const FORMATS: Partial<Record<PipelineStep['type'], string[]>> = {
  'image-convert': ['webp', 'jpg', 'png', 'avif', 'tiff', 'ico'],
  'ocr-extract': ['md', 'txt', 'docx'],
  'media-transcode': ['mp4', 'webm', 'mkv', 'gif', 'mp3', 'flac', 'wav', 'opus'],
  'data-convert': ['json', 'yaml', 'toml', 'csv', 'xlsx', 'xml', 'sql', 'ts', 'md'],
};

const VIDEO_TARGETS = ['mp4', 'webm', 'mkv'];

export function StepOptions({ step, onStep, onOptions }: StepOptionsProps) {
  const o = step.options ?? {};
  const formats = FORMATS[step.type];
  const canCopy = REMUX_TARGETS.has(step.targetFormat ?? 'mp4');
  return (
    <div className="space-y-6">
      {formats && (
        <Setting label={tr('变成', 'Turn into')}>
          <Choice
            label={tr('变成', 'Turn into')}
            value={step.targetFormat ?? formats[0]}
            options={formats.map((value) => ({ value, label: labelOf(value) }))}
            onChange={(targetFormat) => onStep(step.type === 'media-transcode' && o.remuxCopy && !REMUX_TARGETS.has(targetFormat)
              ? { targetFormat, options: { ...o, remuxCopy: false } }
              : { targetFormat })}
          />
        </Setting>
      )}
      {step.type === 'image-transform' && (
        <>
          <Setting label={tr('裁剪', 'Crop')}>
            <Choice
              label={tr('裁剪', 'Crop')}
              value={o.cropAspect ?? 'none'}
              options={(['none', '1:1', '4:3', '3:2', '16:9', '9:16'] as CropAspectPreset[]).map((value) => ({ value, label: value === 'none' ? tr('不裁', 'None') : value }))}
              onChange={(cropAspect) => onOptions({ cropAspect })}
            />
          </Setting>
          <Ruler label={tr('缩放', 'Scale')} value={o.resizePercent ?? 100} min={10} max={200} unit="%" marks={[50, 75, 100]} onChange={(resizePercent) => onOptions({ resizePercent })} />
          <Setting label={tr('文字水印', 'Text watermark')}>
            <input className="field" aria-label={tr('水印文字', 'Watermark text')} maxLength={120} value={o.watermarkText ?? ''} placeholder={tr('留空就不加', 'Leave empty for none')} onChange={(e) => onOptions({ watermarkText: e.target.value })} />
          </Setting>
          <SwitchLine label={tr('去掉拍摄信息', 'Remove photo details')} hint={tr('地点、时间、相机型号', 'Place, time, camera')} checked={Boolean(o.stripMetadata)} onChange={(stripMetadata) => onOptions({ stripMetadata })} />
          <SwitchLine label={tr('变成黑白', 'Black and white')} checked={Boolean(o.grayscale)} onChange={(grayscale) => onOptions({ grayscale })} />
        </>
      )}
      {step.type === 'image-convert' && (
        <>
          <Ruler label={tr('画质', 'Quality')} value={o.quality ?? 84} min={10} max={100} marks={[60, 75, 84, 95]} onChange={(quality) => onOptions({ quality })} />
          <Setting label={tr('文件不超过', 'File size at most')} value="KB">
            <NumberField aria-label={tr('文件不超过多少 KB', 'File size at most, in KB')} min={10} max={50000} clearable placeholder={tr('不限', 'Any size')} value={o.targetSizeKB} onCommit={(targetSizeKB) => onOptions({ targetSizeKB })} />
          </Setting>
        </>
      )}
      {step.type === 'images-to-pdf' && (
        <>
          <Setting label={tr('页面', 'Page')}>
            <Choice
              label={tr('页面', 'Page')}
              value={step.pdfPageSize ?? 'A4'}
              options={[
                { value: 'A4', label: 'A4' },
                { value: 'Letter', label: 'Letter' },
                { value: 'original', label: tr('和图片一样大', 'Same as picture') },
              ]}
              onChange={(v) => onStep({ pdfPageSize: v as PdfImagePageSize })}
            />
          </Setting>
          <Setting label={tr('图片存成', 'Store pictures as')}>
            <Choice
              label={tr('图片存成', 'Store pictures as')}
              value={step.pdfImageEncoding ?? 'jpeg'}
              options={[
                { value: 'jpeg', label: 'JPEG' },
                { value: 'png', label: tr('PNG，无损', 'PNG, lossless') },
              ]}
              onChange={(v) => onStep({ pdfImageEncoding: v as PdfImageEncoding })}
            />
          </Setting>
          {step.pdfImageEncoding !== 'png' && <Ruler label={tr('画质', 'Quality')} value={step.pdfImageQuality ?? 85} min={40} max={100} marks={[72, 85]} onChange={(pdfImageQuality) => onStep({ pdfImageQuality })} />}
        </>
      )}
      {step.type === 'pdf-merge' && <p className="text-soft">{tr('这一步没有要设置的。页面、文字和链接都保持原样。', 'Nothing to set. Pages, text and links stay as they are.')}</p>}
      {step.type === 'pdf-split' && (
        <>
          <Setting label={tr('要哪些页', 'Which pages')}>
            <input className="field" aria-label={tr('页码', 'Pages')} value={o.pdfPageRange ?? ''} placeholder={tr('全部，或 1-3, 5', 'All, or 1-3, 5')} onChange={(e) => onOptions({ pdfPageRange: e.target.value })} />
          </Setting>
          <Setting label={tr('存成', 'Save as')}>
            <Choice
              label={tr('存成', 'Save as')}
              value={o.pdfSplitMode ?? 'extract'}
              options={[
                { value: 'extract', label: tr('一个 PDF', 'One PDF') },
                { value: 'burst', label: tr('每页一个', 'One per page') },
              ]}
              onChange={(v) => onOptions({ pdfSplitMode: v as ConversionOptions['pdfSplitMode'] })}
            />
          </Setting>
        </>
      )}
      {step.type === 'pdf-compress' && (
        <>
          <Setting label={tr('压到什么程度', 'How far')}>
            <Choice
              label={tr('压到什么程度', 'How far')}
              value={o.pdfCompressPreset ?? 'balanced'}
              options={[
                { value: 'screen', label: tr('最小', 'Smallest') },
                { value: 'ebook', label: tr('适合阅读', 'For reading') },
                { value: 'balanced', label: tr('均衡', 'Balanced') },
                { value: 'print', label: tr('清晰', 'Sharp') },
              ]}
              onChange={(v) => onOptions({ pdfCompressPreset: v as PdfCompressPreset })}
            />
          </Setting>
          <SwitchLine label={tr('图片变黑白', 'Pictures in black and white')} checked={Boolean(o.pdfCompressGrayscale)} onChange={(pdfCompressGrayscale) => onOptions({ pdfCompressGrayscale })} />
          <SwitchLine
            label={tr('整页变成图片', 'Turn pages into pictures')}
            hint={tr('最小，但文字不能再选中', 'Smallest, but text can no longer be selected')}
            checked={Boolean(o.pdfCompressRasterize)}
            onChange={(pdfCompressRasterize) => onOptions({ pdfCompressRasterize })}
          />
        </>
      )}
      {step.type === 'ocr-extract' && (
        <Setting label={tr('图里的文字是', 'Language in the picture')}>
          <Choice
            label={tr('图里的文字是', 'Language in the picture')}
            value={o.ocrLanguage ?? 'auto'}
            options={[
              { value: 'auto', label: tr('自动', 'Automatic') },
              { value: 'zh-Hans', label: '简体中文' },
              { value: 'zh-Hant', label: '繁體中文' },
              { value: 'en', label: 'English' },
              { value: 'ja', label: '日本語' },
            ]}
            onChange={(v) => onOptions({ ocrLanguage: v as ConversionOptions['ocrLanguage'] })}
          />
        </Setting>
      )}
      {step.type === 'media-transcode' && (
        <>
          {canCopy && (
            <SwitchLine label={tr('只换外壳', 'Keep the video as it is')} hint={tr('很快，没有损失', 'Fast, nothing lost')} checked={Boolean(o.remuxCopy)} onChange={(remuxCopy) => onOptions(remuxOptions(remuxCopy))} />
          )}
          {(!canCopy || !o.remuxCopy) && (
            <Setting label={tr('清晰度', 'Resolution')}>
              <Choice
                label={tr('清晰度', 'Resolution')}
                value={o.resolution ?? 'original'}
                options={(['original', '1080p', '720p', '480p'] as const).map((value) => ({ value, label: value === 'original' ? tr('原样', 'Original') : value }))}
                onChange={(resolution) => onOptions({ resolution })}
              />
            </Setting>
          )}
          {VIDEO_TARGETS.includes(step.targetFormat ?? 'mp4') && !o.remuxCopy && (
            <Setting label={tr('文件不超过', 'File size at most')} value="MB">
              <NumberField
                aria-label={tr('文件不超过多少 MB', 'File size at most, in MB')}
                min={1}
                max={51200}
                clearable
                placeholder={tr('不限', 'Any')}
                value={o.targetSizeKB && Math.round((o.targetSizeKB / 1024) * 10) / 10}
                onCommit={(mb) => onOptions({ targetSizeKB: mb && mb * 1024 })}
              />
            </Setting>
          )}
        </>
      )}
      {step.type === 'data-convert' && (
        <>
          <SwitchLine label={tr('缩进排版', 'Indent')} checked={o.pretty !== false} onChange={(pretty) => onOptions({ pretty })} />
          <SwitchLine label={tr('按名字排序', 'Sort by name')} checked={Boolean(o.sortKeys)} onChange={(sortKeys) => onOptions({ sortKeys })} />
        </>
      )}
      {step.type === 'archive-pack' && (
        <>
          <Setting label={tr('打包成', 'Pack into')}>
            <Choice
              label={tr('打包成', 'Pack into')}
              value={step.archiveFormat ?? 'zip'}
              options={[
                { value: 'zip', label: 'ZIP' },
                { value: 'targz', label: 'TAR.GZ' },
                { value: '7z', label: '7Z' },
              ]}
              onChange={(v) => onStep({ archiveFormat: v as PipelineStep['archiveFormat'] })}
            />
          </Setting>
          <Setting label={tr('压缩包名字', 'Name of the archive')}>
            <input className="field" aria-label={tr('压缩包名字', 'Name of the archive')} value={step.archiveName ?? ''} placeholder="mutabo-results" onChange={(e) => onStep({ archiveName: e.target.value })} />
          </Setting>
          <Ruler label={tr('压缩力度', 'Compression')} value={o.compressionLevel ?? 6} min={1} max={9} onChange={(compressionLevel) => onOptions({ compressionLevel })} />
        </>
      )}
    </div>
  );
}

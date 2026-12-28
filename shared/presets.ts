import type { ConversionOptions, FormatCategory, UserPreset } from './types.js';
import { partsOfTemplate } from './namingTemplate.js';

export interface StarterPresetTemplate {
  id: string;
  nameZh: string;
  nameEn: string;
  descriptionZh: string;
  descriptionEn: string;
  sourceCategories: FormatCategory[];
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
}

export const STARTER_PRESET_TEMPLATES: StarterPresetTemplate[] = [
  {
    id: 'starter-share',
    nameZh: '分享照片 · 去掉定位',
    nameEn: 'Share a photo without location',
    descriptionZh: '导出 JPG，移除并复查拍摄信息，保留原图比例',
    descriptionEn: 'Export a JPG at the original aspect ratio and verify removal of camera data',
    sourceCategories: ['image'],
    targetFormat: 'jpg',
    options: { quality: 90, stripMetadata: true },
  },
  {
    id: 'starter-webp-200k',
    nameZh: 'WEBP · 目标 200 KB',
    nameEn: 'WEBP · 200 KB target',
    descriptionZh: '去掉拍摄信息，适合公众号和网页',
    descriptionEn: 'Without camera data, for websites and newsletters',
    sourceCategories: ['image'],
    targetFormat: 'webp',
    options: { quality: 88, targetSizeKB: 200, stripMetadata: true },
  },
  {
    id: 'starter-square-social',
    nameZh: '方形 JPG',
    nameEn: 'Square JPG',
    descriptionZh: '从中间裁成 1:1，适合头像、小红书和商品图',
    descriptionEn: 'Cropped 1:1 from the middle, for profiles and shops',
    sourceCategories: ['image'],
    targetFormat: 'jpg',
    options: { cropAspect: '1:1', cropGravity: 'center', quality: 88, stripMetadata: true },
    namingTemplate: '{name}_{width}x{height}',
  },
  {
    id: 'starter-video-remux-mp4',
    nameZh: '不重压的 MP4',
    nameEn: 'MP4 without re-encoding',
    descriptionZh: '几秒换好，画质不变',
    descriptionEn: 'Takes seconds and keeps the quality',
    sourceCategories: ['video'],
    targetFormat: 'mp4',
    options: { remuxCopy: true },
  },
  {
    id: 'starter-pdf-balanced',
    nameZh: '小一点的 PDF',
    nameEn: 'Smaller PDF',
    descriptionZh: '图片压到 150 DPI，屏幕上看不出差别',
    descriptionEn: 'Pictures at 150 DPI, looks the same on screen',
    sourceCategories: ['document'],
    targetFormat: 'pdf',
    options: { pdfOperation: 'compress', pdfCompressPreset: 'balanced' },
  },
];

export function summarizePresetOptions(
  preset: Pick<UserPreset, 'targetFormat' | 'options' | 'namingTemplate'>,
  lang: 'zh' | 'en' = 'zh'
): string {
  const tags: string[] = [preset.targetFormat.toUpperCase()];
  const o = preset.options || {};

  if (o.targetSizeKB) tags.push(`≤${o.targetSizeKB >= 1024 ? `${Math.round((o.targetSizeKB / 1024) * 10) / 10}MB` : `${o.targetSizeKB}KB`}`);
  else if (typeof o.quality === 'number') tags.push(lang === 'zh' ? `画质 ${o.quality}` : `quality ${o.quality}`);

  if (o.cropAspect && o.cropAspect !== 'none') {
    tags.push(o.cropAspect === 'custom' && o.cropCustomRatio ? o.cropCustomRatio : o.cropAspect);
  }
  if (o.resizePercent && o.resizePercent !== 100) tags.push(`${o.resizePercent}%`);
  else if (o.width || o.height) tags.push(`${o.width ?? 'auto'}×${o.height ?? 'auto'}`);

  if (o.rotate) tags.push(lang === 'zh' ? `旋转 ${o.rotate}°` : `turned ${o.rotate}°`);
  if (o.flop) tags.push(lang === 'zh' ? '左右翻转' : 'mirrored');

  if (o.watermarkText && o.watermarkText.trim()) tags.push(lang === 'zh' ? '加水印' : 'watermark');
  if (o.stripMetadata) tags.push(lang === 'zh' ? '去掉拍摄信息' : 'no camera data');
  if (o.grayscale) tags.push(lang === 'zh' ? '黑白' : 'black and white');

  if (o.remuxCopy) tags.push(lang === 'zh' ? '不重压' : 'no re-encoding');
  else if (o.resolution && o.resolution !== 'original') tags.push(o.resolution);
  if (o.videoCodec && o.videoCodec !== 'auto') tags.push(o.videoCodec.toUpperCase());
  if (o.muteAudio) tags.push(lang === 'zh' ? '去掉声音' : 'no sound');
  else if (o.volume !== undefined && o.volume !== 100) tags.push(lang === 'zh' ? `音量 ${o.volume}%` : `volume ${o.volume}%`);

  if (o.audioBitrate) tags.push(o.audioBitrate);
  if (o.normalizeAudio) tags.push(lang === 'zh' ? '音量拉平' : 'even loudness');
  if (o.tempo && o.tempo !== 1) tags.push(`${o.tempo}x`);

  if (o.pdfOperation === 'compress') {
    const [zh, en] = {
      screen: ['压到最小', 'smallest size'],
      ebook: ['适合看电子书', 'for e-readers'],
      balanced: ['压缩', 'compressed'],
      print: ['适合打印', 'for printing'],
      custom: ['自定压缩', 'custom compression'],
    }[o.pdfCompressPreset ?? 'balanced'];
    tags.push(lang === 'zh' ? zh : en);
  } else if (o.pdfOperation === 'split') {
    tags.push(lang === 'zh' ? `取第 ${o.pdfPageRange || '全部'} 页` : `pages ${o.pdfPageRange || 'all'}`);
  }

  if (preset.namingTemplate && preset.namingTemplate.trim() && preset.namingTemplate.trim() !== '{name}') {
    const rule = partsOfTemplate(preset.namingTemplate.trim(), lang).map((part) => part.text).join('');
    tags.push(lang === 'zh' ? `命名为 ${rule}` : `named ${rule}`);
  }

  return tags.slice(0, 5).join(lang === 'zh' ? '，' : ', ');
}

export function doesPresetMatchSources(
  preset: Pick<UserPreset, 'sourceCategories' | 'targetFormat'>,
  sources: Array<{ sourceFormat: string; category: FormatCategory }>,
  conversionMap: Record<string, string[]>
): boolean {
  if (sources.length === 0) return false;
  for (const src of sources) {
    const allowed = conversionMap[src.sourceFormat] || [];
    if (!allowed.includes(preset.targetFormat)) return false;
    if (
      preset.sourceCategories.length > 0 &&
      !preset.sourceCategories.includes(src.category)
    ) {
      return false;
    }
  }
  return true;
}

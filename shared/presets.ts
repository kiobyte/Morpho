import type { ConversionOptions, FormatCategory, UserPreset } from './types.js';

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
    id: 'starter-webp-200k',
    nameZh: 'WebP 轻图 ≤200KB',
    nameEn: 'WebP ≤200KB',
    descriptionZh: '自动二分画质至 200 KB 内并去除 EXIF，适合公众号与网页',
    descriptionEn: 'Target <=200 KB WebP with EXIF stripped for web delivery',
    sourceCategories: ['image'],
    targetFormat: 'webp',
    options: { quality: 88, targetSizeKB: 200, stripMetadata: true },
  },
  {
    id: 'starter-square-social',
    nameZh: '1:1 社媒方图',
    nameEn: '1:1 Social Square',
    descriptionZh: '居中 1:1 裁剪输出高清 JPG，适合头像/小红书/电商主图',
    descriptionEn: 'Center 1:1 crop to crisp JPG for social and storefront cards',
    sourceCategories: ['image'],
    targetFormat: 'jpg',
    options: { cropAspect: '1:1', cropGravity: 'center', quality: 88, stripMetadata: true },
    namingTemplate: '{name}_{width}x{height}',
  },
  {
    id: 'starter-video-remux-mp4',
    nameZh: 'MP4 无损直转',
    nameEn: 'Lossless MP4 Remux',
    descriptionZh: '视频流零重编码秒换 MP4 封装，画质零损失',
    descriptionEn: 'Instant stream-copy remux to MP4 with zero re-encoding loss',
    sourceCategories: ['video'],
    targetFormat: 'mp4',
    options: { remuxCopy: true },
  },
  {
    id: 'starter-pdf-balanced',
    nameZh: 'PDF 均衡压缩',
    nameEn: 'Balanced PDF Compress',
    descriptionZh: '150 DPI + MozJPEG 平衡清晰度与体积',
    descriptionEn: '150 DPI + MozJPEG balanced PDF compression',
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

  if (o.targetSizeKB) tags.push(`≤${o.targetSizeKB}KB`);
  else if (typeof o.quality === 'number') tags.push(`Q${o.quality}`);

  if (o.cropAspect && o.cropAspect !== 'none') {
    tags.push(o.cropAspect === 'custom' && o.cropCustomRatio ? o.cropCustomRatio : o.cropAspect);
  }
  if (o.resizePercent && o.resizePercent !== 100) tags.push(`${o.resizePercent}%`);
  else if (o.width || o.height) tags.push(`${o.width ?? 'auto'}×${o.height ?? 'auto'}`);

  if (o.watermarkText && o.watermarkText.trim()) tags.push(lang === 'zh' ? '水印' : 'WM');
  if (o.stripMetadata) tags.push(lang === 'zh' ? '去EXIF' : 'NoEXIF');
  if (o.grayscale) tags.push(lang === 'zh' ? '灰度' : 'Gray');

  if (o.remuxCopy) tags.push(lang === 'zh' ? '无损直转' : 'Remux');
  else if (o.resolution && o.resolution !== 'original') tags.push(o.resolution);
  if (o.videoCodec && o.videoCodec !== 'auto') tags.push(o.videoCodec.toUpperCase());
  if (o.muteAudio) tags.push(lang === 'zh' ? '静音' : 'Mute');

  if (o.audioBitrate) tags.push(o.audioBitrate);
  if (o.normalizeAudio) tags.push('LoudNorm');
  if (o.tempo && o.tempo !== 1) tags.push(`${o.tempo}x`);

  if (o.pdfOperation === 'compress') {
    tags.push(lang === 'zh' ? `压缩(${o.pdfCompressPreset || 'balanced'})` : `Compress(${o.pdfCompressPreset || 'balanced'})`);
  } else if (o.pdfOperation === 'split') {
    tags.push(lang === 'zh' ? `拆分(${o.pdfPageRange || 'all'})` : `Split(${o.pdfPageRange || 'all'})`);
  }

  if (preset.namingTemplate && preset.namingTemplate.trim() && preset.namingTemplate.trim() !== '{name}') {
    tags.push(preset.namingTemplate.trim());
  }

  return tags.slice(0, 5).join(' · ');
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

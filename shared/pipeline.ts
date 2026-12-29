import type { PipelineDefinition, PipelineStep, PipelineStepType } from './types.js';
import { REMUX_TARGETS, SIZED_VIDEOS } from './mediaLimits.js';

export interface PipelineStepMeta {
  type: PipelineStepType;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  mode: 'per-file' | 'aggregate';
  defaultStep: Omit<PipelineStep, 'id'>;
}

export const PIPELINE_STEP_CATALOG: PipelineStepMeta[] = [
  {
    type: 'image-transform',
    titleZh: '裁剪、缩放、加水印',
    titleEn: 'Crop, scale, watermark',
    descZh: '按比例裁剪，改大小，加文字水印，去掉拍摄信息',
    descEn: 'Crop to a ratio, change the size, add text, remove photo details',
    mode: 'per-file',
    defaultStep: {
      type: 'image-transform',
      enabled: true,
      options: { cropAspect: 'none', resizePercent: 100, stripMetadata: true },
    },
  },
  {
    type: 'image-convert',
    titleZh: '换图片格式、压体积',
    titleEn: 'Change picture format',
    descZh: '存成 WebP、JPG、AVIF 或 PNG，可以限定文件大小',
    descEn: 'Save as WebP, JPG, AVIF or PNG, within a size if you like',
    mode: 'per-file',
    defaultStep: {
      type: 'image-convert',
      enabled: true,
      targetFormat: 'webp',
      options: { quality: 84, targetSizeKB: 200 },
    },
  },
  {
    type: 'images-to-pdf',
    titleZh: '图片合成一个 PDF',
    titleEn: 'Pictures into one PDF',
    descZh: '前面传来的图片，每张一页',
    descEn: 'One page for each picture that comes in',
    mode: 'aggregate',
    defaultStep: {
      type: 'images-to-pdf',
      enabled: true,
      pdfPageSize: 'A4',
      pdfImageEncoding: 'jpeg',
      pdfImageQuality: 85,
    },
  },
  {
    type: 'pdf-merge',
    titleZh: '合并 PDF',
    titleEn: 'Merge PDFs',
    descZh: '前面传来的 PDF 按顺序接成一份',
    descEn: 'Joins the PDFs that come in, in order',
    mode: 'aggregate',
    defaultStep: {
      type: 'pdf-merge',
      enabled: true,
    },
  },
  {
    type: 'pdf-split',
    titleZh: '拆分 PDF',
    titleEn: 'Split a PDF',
    descZh: '取出几页，或者每页存成一份',
    descEn: 'Take out some pages, or save each page by itself',
    mode: 'per-file',
    defaultStep: {
      type: 'pdf-split',
      enabled: true,
      options: { pdfPageRange: '1-3', pdfSplitMode: 'extract' },
    },
  },
  {
    type: 'pdf-compress',
    titleZh: '压缩 PDF',
    titleEn: 'Compress a PDF',
    descZh: '缩小里面的图片，文字不受影响',
    descEn: 'Makes the pictures inside smaller, text stays as it is',
    mode: 'per-file',
    defaultStep: {
      type: 'pdf-compress',
      enabled: true,
      options: { pdfCompressPreset: 'balanced' },
    },
  },
  {
    type: 'ocr-extract',
    titleZh: '认出文字',
    titleEn: 'Read the text',
    descZh: '把图片或扫描件里的字变成可编辑的文档',
    descEn: 'Turns text in pictures or scans into a document',
    mode: 'per-file',
    defaultStep: {
      type: 'ocr-extract',
      enabled: true,
      targetFormat: 'md',
      options: { ocrLanguage: 'auto', ocrMode: 'auto' },
    },
  },
  {
    type: 'media-transcode',
    titleZh: '转换视频、音频',
    titleEn: 'Convert video and audio',
    descZh: '换格式、改清晰度，或者只留声音',
    descEn: 'Another format or resolution, or only the sound',
    mode: 'per-file',
    defaultStep: {
      type: 'media-transcode',
      enabled: true,
      targetFormat: 'mp4',
      options: { resolution: '1080p', crf: 23 },
    },
  },
  {
    type: 'data-convert',
    titleZh: '转换数据、表格',
    titleEn: 'Convert data and tables',
    descZh: 'JSON、YAML、CSV、Excel 等互相转换',
    descEn: 'Between JSON, YAML, CSV, Excel and others',
    mode: 'per-file',
    defaultStep: {
      type: 'data-convert',
      enabled: true,
      targetFormat: 'json',
      options: { pretty: true, indent: 2 },
    },
  },
  {
    type: 'archive-pack',
    titleZh: '打成一个压缩包',
    titleEn: 'Pack into an archive',
    descZh: '把前面的结果全部装进 ZIP、TAR.GZ 或 7Z',
    descEn: 'Puts all results into one ZIP, TAR.GZ or 7Z',
    mode: 'aggregate',
    defaultStep: {
      type: 'archive-pack',
      enabled: true,
      archiveFormat: 'zip',
      archiveName: 'mutabo-results',
      options: { compressionLevel: 6 },
    },
  },
];

export const PIPELINE_STEP_META_BY_TYPE: Record<PipelineStepType, PipelineStepMeta> = Object.fromEntries(
  PIPELINE_STEP_CATALOG.map((m) => [m.type, m])
) as Record<PipelineStepType, PipelineStepMeta>;

export const BUILTIN_PIPELINE_TEMPLATES: PipelineDefinition[] = [
  {
    id: 'tpl-scan-to-slim-pdf',
    name: '照片整理成一份 PDF',
    nameEn: 'Photos into one PDF',
    description: '去掉拍摄信息，每张一页，再压小体积',
    descriptionEn: 'Removes photo details, one page each, then compresses',
    builtin: true,
    createdAt: 1700000000001,
    updatedAt: 1700000000001,
    steps: [
      {
        id: 'st-1',
        type: 'image-transform',
        enabled: true,
        options: { stripMetadata: true, resizePercent: 100 },
      },
      {
        id: 'st-2',
        type: 'images-to-pdf',
        enabled: true,
        pdfPageSize: 'A4',
        pdfImageEncoding: 'jpeg',
        pdfImageQuality: 86,
      },
      {
        id: 'st-3',
        type: 'pdf-compress',
        enabled: true,
        options: { pdfCompressPreset: 'balanced' },
      },
    ],
  },
  {
    id: 'tpl-ecommerce-pack',
    name: '商品图裁方压小',
    nameEn: 'Square product pictures',
    description: '裁成 1:1，每张以 200 KB 为目标，装进一个 ZIP',
    descriptionEn: 'Cropped 1:1, targeting 200 KB each, in one ZIP',
    builtin: true,
    createdAt: 1700000000002,
    updatedAt: 1700000000002,
    namingTemplate: '{name}_{width}x{height}_{seq:03}',
    steps: [
      {
        id: 'st-1',
        type: 'image-transform',
        enabled: true,
        options: { cropAspect: '1:1', cropGravity: 'center', stripMetadata: true },
      },
      {
        id: 'st-2',
        type: 'image-convert',
        enabled: true,
        targetFormat: 'webp',
        options: { quality: 88, targetSizeKB: 200 },
      },
      {
        id: 'st-3',
        type: 'archive-pack',
        enabled: true,
        archiveFormat: 'zip',
        archiveName: 'product-photos',
        options: { compressionLevel: 6 },
      },
    ],
  },
  {
    id: 'tpl-pdf-merge-slim',
    name: '合并并压缩 PDF',
    nameEn: 'Merge and compress PDFs',
    description: '按顺序接成一份，再压缩里面的图片',
    descriptionEn: 'Joined in order, then the pictures inside are made smaller',
    builtin: true,
    createdAt: 1700000000003,
    updatedAt: 1700000000003,
    steps: [
      { id: 'st-1', type: 'pdf-merge', enabled: true },
      { id: 'st-2', type: 'pdf-compress', enabled: true, options: { pdfCompressPreset: 'ebook' } },
    ],
  },
  {
    id: 'tpl-img-ocr-md',
    name: '截图变成文字',
    nameEn: 'Screenshots into text',
    description: '认出图片或扫描件里的字，存成 Markdown',
    descriptionEn: 'Reads the text in pictures or scans and saves it as Markdown',
    builtin: true,
    createdAt: 1700000000004,
    updatedAt: 1700000000004,
    steps: [
      {
        id: 'st-1',
        type: 'ocr-extract',
        enabled: true,
        targetFormat: 'md',
        options: { ocrLanguage: 'auto', ocrMode: 'auto' },
      },
    ],
  },
  {
    id: 'tpl-data-json-pack',
    name: '表格统一成 JSON',
    nameEn: 'Tables into JSON',
    description: 'CSV、Excel、YAML 都变成 JSON，装进一个 7Z',
    descriptionEn: 'CSV, Excel and YAML become JSON, packed into one 7Z',
    builtin: true,
    createdAt: 1700000000005,
    updatedAt: 1700000000005,
    steps: [
      {
        id: 'st-1',
        type: 'data-convert',
        enabled: true,
        targetFormat: 'json',
        options: { pretty: true, indent: 2, sortKeys: true },
      },
      {
        id: 'st-2',
        type: 'archive-pack',
        enabled: true,
        archiveFormat: '7z',
        archiveName: 'tables',
        options: { compressionLevel: 7 },
      },
    ],
  },
];

/** What a step does, in a few words. */
export function summarizePipelineStep(step: PipelineStep, lang: 'zh' | 'en' = 'zh'): string {
  const o = step.options || {};
  const zh = lang === 'zh';
  const parts: string[] = [];
  switch (step.type) {
    case 'image-transform':
      if (o.cropAspect && o.cropAspect !== 'none') {
        const ratio = o.cropAspect === 'custom' ? o.cropCustomRatio : o.cropAspect;
        parts.push(zh ? `裁成 ${ratio}` : `crop to ${ratio}`);
      }
      if (o.resizePercent && o.resizePercent !== 100) parts.push(zh ? `缩放到 ${o.resizePercent}%` : `scale to ${o.resizePercent}%`);
      if (o.grayscale) parts.push(zh ? '变黑白' : 'black and white');
      if (o.watermarkText?.trim()) parts.push(zh ? `水印“${o.watermarkText.trim().slice(0, 10)}”` : `watermark "${o.watermarkText.trim().slice(0, 10)}"`);
      if (o.stripMetadata) parts.push(zh ? '去掉拍摄信息' : 'remove photo details');
      if (parts.length === 0) parts.push(zh ? '还没有设置' : 'nothing set yet');
      break;
    case 'image-convert':
      parts.push((step.targetFormat || 'webp').toUpperCase());
      parts.push(o.targetSizeKB ? (zh ? `不超过 ${o.targetSizeKB} KB` : `at most ${o.targetSizeKB} KB`) : zh ? `画质 ${o.quality ?? 84}` : `quality ${o.quality ?? 84}`);
      break;
    case 'images-to-pdf':
      parts.push(step.pdfPageSize === 'original' ? (zh ? '和图片一样大' : 'same as picture') : step.pdfPageSize || 'A4');
      break;
    case 'pdf-merge':
      parts.push(zh ? '按进来的顺序' : 'in the order they come');
      break;
    case 'pdf-split':
      parts.push(o.pdfPageRange?.trim() ? (zh ? `第 ${o.pdfPageRange.trim()} 页` : `pages ${o.pdfPageRange.trim()}`) : zh ? '全部页' : 'all pages');
      if (o.pdfSplitMode === 'burst') parts.push(zh ? '每页一份' : 'one file each');
      break;
    case 'pdf-compress': {
      const how = { screen: ['最小', 'smallest'], ebook: ['适合阅读', 'for reading'], balanced: ['均衡', 'balanced'], print: ['清晰', 'sharp'], custom: ['自定', 'own settings'] };
      parts.push(how[o.pdfCompressPreset || 'balanced'][zh ? 0 : 1]);
      if (o.pdfCompressGrayscale) parts.push(zh ? '图片变黑白' : 'black and white');
      break;
    }
    case 'ocr-extract':
    case 'data-convert':
      parts.push((step.targetFormat || (step.type === 'ocr-extract' ? 'md' : 'json')).toUpperCase());
      break;
    case 'media-transcode':
      parts.push((step.targetFormat || 'mp4').toUpperCase());
      if (o.remuxCopy && REMUX_TARGETS.has(step.targetFormat || 'mp4')) parts.push(zh ? '只换外壳' : 'video kept as it is');
      else {
        if (o.resolution && o.resolution !== 'original') parts.push(o.resolution);
        if (o.targetSizeKB && SIZED_VIDEOS.includes(step.targetFormat || 'mp4')) {
          const megabytes = Math.round((o.targetSizeKB / 1024) * 10) / 10;
          parts.push(zh ? `不超过 ${megabytes} MB` : `at most ${megabytes} MB`);
        }
      }
      break;
    case 'archive-pack':
      parts.push(step.archiveFormat === 'targz' ? 'TAR.GZ' : (step.archiveFormat || 'zip').toUpperCase());
      break;
  }
  return parts.join(zh ? '，' : ', ');
}

/** More steps than this are refused by the server. */
export const MAX_PIPELINE_STEPS = 12;

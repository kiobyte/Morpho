import type { PipelineDefinition, PipelineStep, PipelineStepType } from './types.js';

export interface PipelineStepMeta {
  type: PipelineStepType;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  badge: string;
  mode: 'per-file' | 'aggregate';
  defaultStep: Omit<PipelineStep, 'id'>;
}

export const PIPELINE_STEP_CATALOG: PipelineStepMeta[] = [
  {
    type: 'image-transform',
    titleZh: '图像几何与水印处理',
    titleEn: 'Image Crop, Resize & Watermark',
    descZh: '按比例裁剪、缩放、旋转、去 EXIF、灰度或叠加文字水印',
    descEn: 'Aspect crop, resize, rotate, strip EXIF, grayscale or text watermark',
    badge: 'IMG',
    mode: 'per-file',
    defaultStep: {
      type: 'image-transform',
      enabled: true,
      options: { cropAspect: 'none', resizePercent: 100, stripMetadata: true },
    },
  },
  {
    type: 'image-convert',
    titleZh: '图像编码与目标体积压缩',
    titleEn: 'Image Encode & Target KB',
    descZh: '转码为 WebP / JPG / AVIF / PNG，支持画质或目标 KB 二分压缩',
    descEn: 'Encode to WebP/JPG/AVIF/PNG with quality or target KB search',
    badge: 'ENC',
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
    titleZh: '多图合单份多页 PDF',
    titleEn: 'Combine Images to PDF',
    descZh: '将上游所有图片按顺序合成为单份多页 PDF 文档',
    descEn: 'Aggregate all upstream images in order into one multi-page PDF',
    badge: 'PDF+',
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
    titleZh: '多 PDF 按序合并',
    titleEn: 'Merge Multiple PDFs',
    descZh: '将上游多个 PDF 无损按序合并为单个 PDF 文档',
    descEn: 'Losslessly merge all upstream PDFs into one document',
    badge: 'MERGE',
    mode: 'aggregate',
    defaultStep: {
      type: 'pdf-merge',
      enabled: true,
    },
  },
  {
    type: 'pdf-split',
    titleZh: 'PDF 按页范围拆分',
    titleEn: 'Split PDF by Page Range',
    descZh: '提取指定页码（如 1-3, 5）或拆分为独立文档',
    descEn: 'Extract page ranges (e.g. 1-3, 5) or burst into separate pages',
    badge: 'SPLIT',
    mode: 'per-file',
    defaultStep: {
      type: 'pdf-split',
      enabled: true,
      options: { pdfPageRange: '1-3', pdfSplitMode: 'extract' },
    },
  },
  {
    type: 'pdf-compress',
    titleZh: 'PDF 体积深度压缩',
    titleEn: 'Compress PDF Size',
    descZh: 'PDFium 重采样 + MozJPEG 压缩扫描件，自动保护矢量文档',
    descEn: 'PDFium resample + MozJPEG with automatic vector anti-bloat guard',
    badge: 'SLIM',
    mode: 'per-file',
    defaultStep: {
      type: 'pdf-compress',
      enabled: true,
      options: { pdfCompressPreset: 'balanced' },
    },
  },
  {
    type: 'ocr-extract',
    titleZh: '离线 OCR 提取文字文档',
    titleEn: 'Offline OCR Extract',
    descZh: '将图片或扫描 PDF 离线识别为可编辑 TXT / Markdown / Word',
    descEn: 'Recognize text from images or scanned PDFs into TXT / MD / DOCX',
    badge: 'OCR',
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
    titleZh: '音视频转码与提取',
    titleEn: 'Video / Audio Transcode',
    descZh: 'FFmpeg 转码、无损 Remux、静音、分辨率缩放或提取音频轨',
    descEn: 'FFmpeg transcode, lossless remux, mute, scale or audio extract',
    badge: 'AV',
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
    titleZh: '结构化数据转换',
    titleEn: 'Structured Data Transform',
    descZh: 'JSON / YAML / TOML / CSV / XLSX / SQL / TS 之间批量互转',
    descEn: 'Convert between JSON, YAML, TOML, CSV, XLSX, SQL & TypeScript',
    badge: 'DATA',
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
    titleZh: '聚合打包为归档压缩包',
    titleEn: 'Pack Outputs to Archive',
    descZh: '将整条流水线所有产物统一打包为单个 ZIP / TAR.GZ / 7Z',
    descEn: 'Bundle all pipeline outputs into one ZIP, TAR.GZ or 7Z archive',
    badge: 'PACK',
    mode: 'aggregate',
    defaultStep: {
      type: 'archive-pack',
      enabled: true,
      archiveFormat: 'zip',
      archiveName: 'morpho-pipeline-bundle',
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
    name: '多图去EXIF → 合单份 PDF → 压缩交付',
    description: '适合发票/合同/设计稿：先统一缩图清隐私并可加水印，再按序合成 A4 PDF 并压缩体积',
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
    name: '电商主图 1:1 裁剪 → ≤200KB WebP → ZIP 打包',
    description: '一键将多张商品原图统一裁为 1:1 方图，自动二分压至 200KB 内并打包交付',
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
        archiveName: 'ecommerce-assets',
        options: { compressionLevel: 6 },
      },
    ],
  },
  {
    id: 'tpl-pdf-merge-slim',
    name: '多份 PDF 合并 → 均衡压缩归档',
    description: '将多个章节/附件 PDF 按序拼接为总文档，并自动压缩扫描图体积',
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
    name: '图片/截图 → 离线 OCR 提取 Markdown',
    description: '纯本地离线识别多张图片或扫描件文字，批量导出干净的 Markdown 文档',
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
    name: '表格/配置 → 规范 JSON → 7Z 高压打包',
    description: '将 CSV / XLSX / YAML / TOML 统一格式化为 JSON 并用 7-Zip LZMA2 打包归档',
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
        archiveName: 'structured-data-pack',
        options: { compressionLevel: 7 },
      },
    ],
  },
];

export function summarizePipelineStep(step: PipelineStep, lang: 'zh' | 'en' = 'zh'): string {
  const o = step.options || {};
  switch (step.type) {
    case 'image-transform': {
      const parts: string[] = [];
      if (o.cropAspect && o.cropAspect !== 'none') {
        parts.push(o.cropAspect === 'custom' && o.cropCustomRatio ? o.cropCustomRatio : o.cropAspect);
      }
      if (o.resizePercent && o.resizePercent !== 100) parts.push(`${o.resizePercent}%`);
      else if (o.width || o.height) parts.push(`${o.width ?? 'auto'}×${o.height ?? 'auto'}`);
      if (o.rotate) parts.push(`${o.rotate}°`);
      if (o.grayscale) parts.push(lang === 'zh' ? '灰度' : 'Gray');
      if (o.watermarkText?.trim()) parts.push(lang === 'zh' ? `水印「${o.watermarkText.trim().slice(0, 10)}」` : 'Watermark');
      if (o.stripMetadata) parts.push(lang === 'zh' ? '去EXIF' : 'NoEXIF');
      return parts.length > 0 ? parts.join(' · ') : lang === 'zh' ? '保持原画幅' : 'Pass-through';
    }
    case 'image-convert': {
      const fmt = (step.targetFormat || 'webp').toUpperCase();
      return o.targetSizeKB ? `${fmt} · ≤${o.targetSizeKB} KB` : `${fmt} · Q${o.quality ?? 84}`;
    }
    case 'images-to-pdf':
      return `${step.pdfPageSize || 'A4'} · ${(step.pdfImageEncoding || 'jpeg').toUpperCase()} Q${step.pdfImageQuality ?? 85}`;
    case 'pdf-merge':
      return lang === 'zh' ? '按队列顺序无损拼接' : 'Lossless ordered merge';
    case 'pdf-split':
      return `${o.pdfPageRange?.trim() || (lang === 'zh' ? '全部页' : 'All pages')} · ${o.pdfSplitMode || 'extract'}`;
    case 'pdf-compress':
      return `${o.pdfCompressPreset || 'balanced'}${o.pdfCompressGrayscale ? (lang === 'zh' ? ' · 灰度' : ' · Gray') : ''}`;
    case 'ocr-extract':
      return `${(step.targetFormat || 'md').toUpperCase()} · ${o.ocrLanguage || 'auto'}`;
    case 'media-transcode':
      return `${(step.targetFormat || 'mp4').toUpperCase()}${o.remuxCopy ? ' · Remux' : o.resolution && o.resolution !== 'original' ? ` · ${o.resolution}` : ''}`;
    case 'data-convert':
      return `${(step.targetFormat || 'json').toUpperCase()}${o.pretty ? ' · Pretty' : ''}`;
    case 'archive-pack':
      return `${(step.archiveFormat || 'zip').toUpperCase()} · L${o.compressionLevel ?? 6}`;
    default:
      return '';
  }
}

import type {
  ConversionRecipe,
  FormatCategory,
  FormatDefinition,
  SamplePreset,
} from '../../shared/types.js';

export const FORMAT_REGISTRY: FormatDefinition[] = [
  // ==================== IMAGE ====================
  {
    id: 'png',
    label: 'PNG',
    ext: 'png',
    category: 'image',
    mimeTypes: ['image/png'],
    descriptionZh: '无损透明位图，适合 UI、截图与图标',
    descriptionEn: 'Lossless bitmap with alpha transparency',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'jpg',
    label: 'JPG',
    ext: 'jpg',
    aliases: ['jpeg', 'jpe', 'jfif'],
    category: 'image',
    mimeTypes: ['image/jpeg'],
    descriptionZh: '高兼容有损摄影图像，支持 MozJPEG 优化',
    descriptionEn: 'Universal lossy photo format with MozJPEG',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'webp',
    label: 'WEBP',
    ext: 'webp',
    category: 'image',
    mimeTypes: ['image/webp'],
    descriptionZh: '现代 Web 首选图像，兼顾高压缩与透明通道',
    descriptionEn: 'Modern web image balancing size and alpha',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'avif',
    label: 'AVIF',
    ext: 'avif',
    category: 'image',
    mimeTypes: ['image/avif'],
    descriptionZh: '下一代 AV1 图像编码，极限压缩体积',
    descriptionEn: 'Next-gen AV1 image codec with ultra compression',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    recommended: true,
  },
  {
    id: 'gif',
    label: 'GIF',
    ext: 'gif',
    category: 'image',
    mimeTypes: ['image/gif'],
    descriptionZh: '经典调色板动图与简图格式',
    descriptionEn: 'Palette-based graphic and animated format',
    canInput: true,
    canOutput: true,
    engine: 'Sharp / FFmpeg',
    animated: true,
  },
  {
    id: 'tiff',
    label: 'TIFF',
    ext: 'tiff',
    aliases: ['tif'],
    category: 'image',
    mimeTypes: ['image/tiff'],
    descriptionZh: '印刷与摄影归档级无损图像格式',
    descriptionEn: 'Print and archival lossless raster format',
    canInput: true,
    canOutput: true,
    engine: 'Sharp (libvips)',
    lossless: true,
  },
  {
    id: 'bmp',
    label: 'BMP',
    ext: 'bmp',
    category: 'image',
    mimeTypes: ['image/bmp', 'image/x-ms-bmp'],
    descriptionZh: '未压缩标准 Windows 位图',
    descriptionEn: 'Uncompressed Windows bitmap image',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg / Morpho BMP',
    lossless: true,
  },
  {
    id: 'ico',
    label: 'ICO',
    ext: 'ico',
    category: 'image',
    mimeTypes: ['image/x-icon', 'image/vnd.microsoft.icon'],
    descriptionZh: '多分辨率 Windows / 网页 Favicon 图标',
    descriptionEn: 'Multi-size favicon and desktop icon bundle',
    canInput: true,
    canOutput: true,
    engine: 'Morpho ICO Packer',
    recommended: true,
  },
  {
    id: 'svg',
    label: 'SVG',
    ext: 'svg',
    category: 'image',
    mimeTypes: ['image/svg+xml'],
    descriptionZh: '可缩放矢量图形，支持光栅化与 SVGO 精简',
    descriptionEn: 'Scalable vector graphics with SVGO & rasterize',
    canInput: true,
    canOutput: true,
    engine: 'SVGO / Sharp',
  },
  {
    id: 'heif',
    label: 'HEIF',
    ext: 'heif',
    aliases: ['heic'],
    category: 'image',
    mimeTypes: ['image/heif', 'image/heic'],
    descriptionZh: '苹果设备高效图像容器，支持解码转主流格式',
    descriptionEn: 'High Efficiency Image File Format',
    canInput: true,
    canOutput: false,
    engine: 'Sharp / FFmpeg',
  },
  {
    id: 'tga',
    label: 'TGA',
    ext: 'tga',
    category: 'image',
    mimeTypes: ['image/x-tga'],
    descriptionZh: '游戏贴图与影视后期常见 Truevision 图像',
    descriptionEn: 'Truevision TGA texture image',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'ppm',
    label: 'PPM',
    ext: 'ppm',
    category: 'image',
    mimeTypes: ['image/x-portable-pixmap'],
    descriptionZh: '便携式纯像素图像格式 (Netpbm)',
    descriptionEn: 'Portable Pixmap raw raster format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'qoi',
    label: 'QOI',
    ext: 'qoi',
    category: 'image',
    mimeTypes: ['image/qoi'],
    descriptionZh: '超高速无损现代图像格式 (Quite OK Image)',
    descriptionEn: 'Fast lossless Quite OK Image format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'jp2',
    label: 'JP2',
    ext: 'jp2',
    aliases: ['j2k'],
    category: 'image',
    mimeTypes: ['image/jp2'],
    descriptionZh: 'JPEG 2000 影视与医学小波图像格式',
    descriptionEn: 'JPEG 2000 wavelet image format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (OpenJPEG)',
  },
  {
    id: 'ascii',
    label: 'ASCII ART',
    ext: 'txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '将图像映射为高对比度等宽字符画',
    descriptionEn: 'Monospace luminance ASCII art rendering',
    canInput: false,
    canOutput: true,
    engine: 'Morpho Luminance Map',
  },

  // ==================== VIDEO ====================
  {
    id: 'mp4',
    label: 'MP4',
    ext: 'mp4',
    category: 'video',
    mimeTypes: ['video/mp4'],
    descriptionZh: '全平台通用视频封装 (H.264 / H.265)',
    descriptionEn: 'Universal H.264/H.265 video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    recommended: true,
  },
  {
    id: 'webm',
    label: 'WEBM',
    ext: 'webm',
    category: 'video',
    mimeTypes: ['video/webm'],
    descriptionZh: '开源 Web 视频格式 (VP9 + Opus)',
    descriptionEn: 'Open web video format (VP9 + Opus)',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    recommended: true,
  },
  {
    id: 'mkv',
    label: 'MKV',
    ext: 'mkv',
    category: 'video',
    mimeTypes: ['video/x-matroska'],
    descriptionZh: '高扩展性 Matroska 多轨道封装',
    descriptionEn: 'Extensible Matroska media container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'mov',
    label: 'MOV',
    ext: 'mov',
    category: 'video',
    mimeTypes: ['video/quicktime'],
    descriptionZh: 'Apple QuickTime 影视剪辑容器',
    descriptionEn: 'Apple QuickTime video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'avi',
    label: 'AVI',
    ext: 'avi',
    category: 'video',
    mimeTypes: ['video/x-msvideo'],
    descriptionZh: '传统 Windows 多媒体视频封装',
    descriptionEn: 'Classic Audio Video Interleave format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'flv',
    label: 'FLV',
    ext: 'flv',
    category: 'video',
    mimeTypes: ['video/x-flv'],
    descriptionZh: '流媒体 Flash 视频格式',
    descriptionEn: 'Flash streaming video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'apng',
    label: 'APNG',
    ext: 'apng',
    category: 'video',
    mimeTypes: ['image/apng'],
    descriptionZh: '全彩无损透明动态 PNG',
    descriptionEn: '24-bit animated PNG with smooth alpha',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    animated: true,
  },
  {
    id: 'wmv',
    label: 'WMV',
    ext: 'wmv',
    category: 'video',
    mimeTypes: ['video/x-ms-wmv'],
    descriptionZh: 'Windows Media 视频格式 (WMV2)',
    descriptionEn: 'Windows Media Video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (wmv2)',
  },
  {
    id: 'ogv',
    label: 'OGV',
    ext: 'ogv',
    category: 'video',
    mimeTypes: ['video/ogg'],
    descriptionZh: '开源 Ogg Theora 视频格式',
    descriptionEn: 'Open Ogg Theora video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libtheora)',
  },
  {
    id: 'm4v',
    label: 'M4V',
    ext: 'm4v',
    category: 'video',
    mimeTypes: ['video/x-m4v'],
    descriptionZh: 'Apple iTunes / 设备通用视频格式',
    descriptionEn: 'Apple M4V video container',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'mpegts',
    label: 'TS',
    ext: 'ts',
    aliases: ['m2ts', 'mts'],
    category: 'video',
    mimeTypes: ['video/mp2t'],
    descriptionZh: 'MPEG-TS 广电与流媒体切片视频流',
    descriptionEn: 'MPEG Transport Stream video',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (mpegts)',
  },
  {
    id: '3gp',
    label: '3GP',
    ext: '3gp',
    aliases: ['3g2'],
    category: 'video',
    mimeTypes: ['video/3gpp'],
    descriptionZh: '轻量级移动终端视频格式',
    descriptionEn: 'Compact 3GPP mobile video',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },

  // ==================== AUDIO ====================
  {
    id: 'mp3',
    label: 'MP3',
    ext: 'mp3',
    category: 'audio',
    mimeTypes: ['audio/mpeg'],
    descriptionZh: '全设备兼容 LAME MP3 音频编码',
    descriptionEn: 'Universal LAME MP3 compressed audio',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libmp3lame)',
    recommended: true,
  },
  {
    id: 'wav',
    label: 'WAV',
    ext: 'wav',
    category: 'audio',
    mimeTypes: ['audio/wav', 'audio/x-wav'],
    descriptionZh: '无损未压缩 PCM 工作室母带音频',
    descriptionEn: 'Uncompressed studio PCM audio',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (PCM)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'flac',
    label: 'FLAC',
    ext: 'flac',
    category: 'audio',
    mimeTypes: ['audio/flac', 'audio/x-flac'],
    descriptionZh: '开源无损音频压缩，音质零损失',
    descriptionEn: 'Free Lossless Audio Codec',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (FLAC)',
    recommended: true,
    lossless: true,
  },
  {
    id: 'aac',
    label: 'AAC',
    ext: 'aac',
    category: 'audio',
    mimeTypes: ['audio/aac'],
    descriptionZh: '高效先进音频编码流',
    descriptionEn: 'Advanced Audio Coding raw stream',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AAC)',
  },
  {
    id: 'm4a',
    label: 'M4A',
    ext: 'm4a',
    category: 'audio',
    mimeTypes: ['audio/mp4', 'audio/x-m4a'],
    descriptionZh: 'Apple 生态常用 MPEG-4 音频封装',
    descriptionEn: 'MPEG-4 Audio container (AAC)',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AAC)',
  },
  {
    id: 'ogg',
    label: 'OGG',
    ext: 'ogg',
    aliases: ['oga'],
    category: 'audio',
    mimeTypes: ['audio/ogg'],
    descriptionZh: '开源 Vorbis 音频，常用于游戏与 Web',
    descriptionEn: 'Open Ogg Vorbis audio format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libvorbis)',
  },
  {
    id: 'opus',
    label: 'OPUS',
    ext: 'opus',
    category: 'audio',
    mimeTypes: ['audio/opus'],
    descriptionZh: '低码率极高清晰度的现代语音与音乐编码',
    descriptionEn: 'Ultra-efficient modern Opus audio codec',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (libopus)',
    recommended: true,
  },
  {
    id: 'aiff',
    label: 'AIFF',
    ext: 'aiff',
    aliases: ['aif'],
    category: 'audio',
    mimeTypes: ['audio/aiff', 'audio/x-aiff'],
    descriptionZh: 'macOS 与专业音频软件无损交换格式',
    descriptionEn: 'Audio Interchange File Format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
    lossless: true,
  },
  {
    id: 'ac3',
    label: 'AC3',
    ext: 'ac3',
    category: 'audio',
    mimeTypes: ['audio/ac3'],
    descriptionZh: '影院与多声道音频编码',
    descriptionEn: 'Dolby Digital AC-3 audio format',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg',
  },
  {
    id: 'wma',
    label: 'WMA',
    ext: 'wma',
    category: 'audio',
    mimeTypes: ['audio/x-ms-wma'],
    descriptionZh: 'Windows Media 音频文件 (WMAv2)',
    descriptionEn: 'Windows Media Audio',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (wmav2)',
  },
  {
    id: 'mp2',
    label: 'MP2',
    ext: 'mp2',
    category: 'audio',
    mimeTypes: ['audio/mpeg'],
    descriptionZh: '广电标准 MPEG Audio Layer II 音频',
    descriptionEn: 'Broadcast MPEG Audio Layer II',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (mp2)',
  },
  {
    id: 'amr',
    label: 'AMR',
    ext: 'amr',
    category: 'audio',
    mimeTypes: ['audio/amr'],
    descriptionZh: '移动通话与超低码率语音编码',
    descriptionEn: 'Adaptive Multi-Rate voice audio',
    canInput: true,
    canOutput: true,
    engine: 'FFmpeg (AMR-NB)',
  },

  // ==================== DATA & SPREADSHEET ====================
  {
    id: 'json',
    label: 'JSON',
    ext: 'json',
    aliases: ['json5', 'jsonc'],
    category: 'data',
    mimeTypes: ['application/json'],
    descriptionZh: '通用结构化数据与 API 交换格式',
    descriptionEn: 'Universal structured JSON data format',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Data AST',
    recommended: true,
  },
  {
    id: 'yaml',
    label: 'YAML',
    ext: 'yaml',
    aliases: ['yml'],
    category: 'data',
    mimeTypes: ['application/x-yaml', 'text/yaml'],
    descriptionZh: '人类可读的配置与 DevOps 清单格式',
    descriptionEn: 'Human-readable configuration format',
    canInput: true,
    canOutput: true,
    engine: 'js-yaml',
    recommended: true,
  },
  {
    id: 'toml',
    label: 'TOML',
    ext: 'toml',
    category: 'data',
    mimeTypes: ['application/toml'],
    descriptionZh: 'Rust / Python 生态推崇的清晰配置文件',
    descriptionEn: 'Minimal unambiguous config format',
    canInput: true,
    canOutput: true,
    engine: 'smol-toml',
    recommended: true,
  },
  {
    id: 'xml',
    label: 'XML',
    ext: 'xml',
    category: 'data',
    mimeTypes: ['application/xml', 'text/xml'],
    descriptionZh: '层级标记语言与企业级数据交换格式',
    descriptionEn: 'Extensible Markup Language data',
    canInput: true,
    canOutput: true,
    engine: 'fast-xml-parser',
  },
  {
    id: 'csv',
    label: 'CSV',
    ext: 'csv',
    category: 'data',
    mimeTypes: ['text/csv'],
    descriptionZh: '逗号分隔表格，通用电子表格与数据库导入',
    descriptionEn: 'Comma-separated tabular data',
    canInput: true,
    canOutput: true,
    engine: 'PapaParse',
    recommended: true,
  },
  {
    id: 'tsv',
    label: 'TSV',
    ext: 'tsv',
    category: 'data',
    mimeTypes: ['text/tab-separated-values'],
    descriptionZh: '制表符分隔表格，适合生信与数据管线',
    descriptionEn: 'Tab-separated tabular data',
    canInput: true,
    canOutput: true,
    engine: 'PapaParse',
  },
  {
    id: 'xlsx',
    label: 'XLSX',
    ext: 'xlsx',
    aliases: ['xls', 'ods', 'xlsm', 'xlsb', 'xltx'],
    category: 'data',
    mimeTypes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ],
    descriptionZh: 'Microsoft Excel 工作簿，支持与 JSON/CSV/SQL 互转',
    descriptionEn: 'Excel spreadsheet workbook',
    canInput: true,
    canOutput: true,
    engine: 'SheetJS (xlsx)',
    recommended: true,
  },
  {
    id: 'ndjson',
    label: 'NDJSON',
    ext: 'ndjson',
    aliases: ['jsonl'],
    category: 'data',
    mimeTypes: ['application/x-ndjson'],
    descriptionZh: '按行流式 JSON，常用于日志与大模型数据集',
    descriptionEn: 'Newline-delimited JSON stream',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Data AST',
  },
  {
    id: 'ini',
    label: 'INI',
    ext: 'ini',
    aliases: ['cfg', 'conf'],
    category: 'data',
    mimeTypes: ['text/plain'],
    descriptionZh: '传统分组键值对配置文件',
    descriptionEn: 'Sectioned INI key-value config',
    canInput: true,
    canOutput: true,
    engine: 'Morpho INI Parser',
  },
  {
    id: 'env',
    label: '.ENV',
    ext: 'env',
    category: 'data',
    mimeTypes: ['text/plain'],
    descriptionZh: '环境变量扁平键值对配置',
    descriptionEn: 'Flattened environment variables file',
    canInput: true,
    canOutput: true,
    engine: 'Morpho ENV Engine',
  },
  {
    id: 'sql',
    label: 'SQL',
    ext: 'sql',
    category: 'code',
    mimeTypes: ['application/sql', 'text/plain'],
    descriptionZh: '自动建表并生成可执行 INSERT INTO 语句',
    descriptionEn: 'Generated CREATE TABLE & INSERT SQL',
    canInput: false,
    canOutput: true,
    engine: 'Morpho SQL Builder',
  },
  {
    id: 'ts',
    label: 'TS TYPES',
    ext: 'ts',
    category: 'code',
    mimeTypes: ['text/typescript', 'text/plain'],
    descriptionZh: '从数据结构自动推导 TypeScript Interface 类型定义',
    descriptionEn: 'Inferred TypeScript interfaces from data',
    canInput: false,
    canOutput: true,
    engine: 'Morpho Type Infer',
  },

  // ==================== DOCUMENT & SUBTITLES ====================
  {
    id: 'md',
    label: 'MARKDOWN',
    ext: 'md',
    aliases: ['markdown', 'mdx'],
    category: 'document',
    mimeTypes: ['text/markdown'],
    descriptionZh: '轻量级结构化写作与技术文档格式',
    descriptionEn: 'Structured Markdown document',
    canInput: true,
    canOutput: true,
    engine: 'Marked / Turndown',
    recommended: true,
  },
  {
    id: 'html',
    label: 'HTML',
    ext: 'html',
    aliases: ['htm'],
    category: 'document',
    mimeTypes: ['text/html'],
    descriptionZh: '完整排版样式的独立网页文档',
    descriptionEn: 'Self-contained styled HTML page',
    canInput: true,
    canOutput: true,
    engine: 'Marked / Morpho HTML',
    recommended: true,
  },
  {
    id: 'pdf',
    label: 'PDF',
    ext: 'pdf',
    category: 'document',
    mimeTypes: ['application/pdf'],
    descriptionZh: '跨平台固定版面文档，支持高精度中文排版导出与文本提取',
    descriptionEn: 'Portable Document Format with crisp typography',
    canInput: true,
    canOutput: true,
    engine: 'Chromium Print / pdf-lib',
    recommended: true,
  },
  {
    id: 'docx',
    label: 'DOCX',
    ext: 'docx',
    aliases: ['docm', 'dotx'],
    category: 'document',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    descriptionZh: 'Microsoft Word 现代文档，支持双向读写转换',
    descriptionEn: 'Microsoft Word OpenXML document',
    canInput: true,
    canOutput: true,
    engine: 'docx / Mammoth',
    recommended: true,
  },
  {
    id: 'pptx',
    label: 'PPTX',
    ext: 'pptx',
    aliases: ['ppt', 'pps', 'ppsx', 'pptm', 'potx'],
    category: 'document',
    mimeTypes: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'],
    descriptionZh: 'PowerPoint 演示文稿，通过本机 LibreOffice 导出高保真 PDF 与长图',
    descriptionEn: 'PowerPoint deck via local LibreOffice bridge',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'doc',
    label: 'DOC',
    ext: 'doc',
    category: 'document',
    mimeTypes: ['application/msword'],
    descriptionZh: '经典 Word 97-2003 文档，通过本机 LibreOffice 转为 PDF / DOCX / Markdown',
    descriptionEn: 'Legacy Microsoft Word document via LibreOffice bridge',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'odt',
    label: 'ODT',
    ext: 'odt',
    category: 'document',
    mimeTypes: ['application/vnd.oasis.opendocument.text'],
    descriptionZh: 'OpenDocument 开放标准文档，支持转为 PDF / DOCX / Markdown',
    descriptionEn: 'OpenDocument Text file via LibreOffice bridge',
    canInput: true,
    canOutput: false,
    engine: 'LibreOffice Bridge',
  },
  {
    id: 'rtf',
    label: 'RTF',
    ext: 'rtf',
    category: 'document',
    mimeTypes: ['application/rtf', 'text/rtf'],
    descriptionZh: '富文本交换文档，内置纯本地原生解析器（无 LibreOffice 也可直接转换）',
    descriptionEn: 'Rich Text Format with native zero-dependency parser',
    canInput: true,
    canOutput: false,
    engine: 'Morpho Native RTF / LibreOffice',
  },
  {
    id: 'txt',
    label: 'TXT',
    ext: 'txt',
    aliases: ['log', 'text'],
    category: 'document',
    mimeTypes: ['text/plain'],
    descriptionZh: '纯净 UTF-8 文本格式',
    descriptionEn: 'Clean UTF-8 plain text',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Text Engine',
  },
  {
    id: 'srt',
    label: 'SRT',
    ext: 'srt',
    category: 'document',
    mimeTypes: ['application/x-subrip', 'text/plain'],
    descriptionZh: 'SubRip 视频时间轴字幕文件',
    descriptionEn: 'SubRip timed video subtitles',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Subtitle AST',
  },
  {
    id: 'vtt',
    label: 'WEBVTT',
    ext: 'vtt',
    category: 'document',
    mimeTypes: ['text/vtt'],
    descriptionZh: 'HTML5 标准网页视频字幕',
    descriptionEn: 'HTML5 WebVTT video captions',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Subtitle AST',
  },
  {
    id: 'ass',
    label: 'ASS',
    ext: 'ass',
    aliases: ['ssa'],
    category: 'document',
    mimeTypes: ['text/x-ssa', 'text/plain'],
    descriptionZh: '高级特效字幕格式 (Advanced SubStation Alpha)',
    descriptionEn: 'Advanced SubStation Alpha timed subtitles',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Subtitle AST',
  },

  // ==================== ARCHIVE ====================
  {
    id: 'zip',
    label: 'ZIP',
    ext: 'zip',
    category: 'archive',
    mimeTypes: ['application/zip'],
    descriptionZh: '通用跨平台压缩包，支持内部结构透视与互转',
    descriptionEn: 'Universal ZIP archive with tree inspection',
    canInput: true,
    canOutput: true,
    engine: 'JSZip',
    recommended: true,
  },
  {
    id: 'tar',
    label: 'TAR',
    ext: 'tar',
    category: 'archive',
    mimeTypes: ['application/x-tar'],
    descriptionZh: 'POSIX 标准打包归档文件',
    descriptionEn: 'POSIX Tape Archive bundle',
    canInput: true,
    canOutput: true,
    engine: 'node-tar',
  },
  {
    id: 'targz',
    label: 'TAR.GZ',
    ext: 'tar.gz',
    aliases: ['tgz'],
    category: 'archive',
    mimeTypes: ['application/gzip', 'application/x-gzip'],
    descriptionZh: 'Unix / Linux 高压缩率归档包',
    descriptionEn: 'Gzip-compressed TAR archive',
    canInput: true,
    canOutput: true,
    engine: 'node-tar + zlib',
    recommended: true,
  },
  {
    id: 'gz',
    label: 'GZIP',
    ext: 'gz',
    category: 'archive',
    mimeTypes: ['application/gzip'],
    descriptionZh: '单文件标准 Gzip 压缩流',
    descriptionEn: 'Single-file Gzip compressed stream',
    canInput: true,
    canOutput: true,
    engine: 'Node zlib',
  },
  {
    id: '7z',
    label: '7Z',
    ext: '7z',
    category: 'archive',
    mimeTypes: ['application/x-7z-compressed'],
    descriptionZh: '7-Zip 高压缩率归档容器，支持与 ZIP/TAR 无损互转',
    descriptionEn: 'High-ratio 7-Zip archive container (LZMA2)',
    canInput: true,
    canOutput: true,
    engine: '7-Zip',
    recommended: true,
  },
  {
    id: 'rar',
    label: 'RAR',
    ext: 'rar',
    category: 'archive',
    mimeTypes: ['application/vnd.rar', 'application/x-rar-compressed'],
    descriptionZh: 'WinRAR 压缩包解包与无损重打包为 ZIP / 7Z / TAR.GZ',
    descriptionEn: 'RAR4 / RAR5 archive unpacking & repacking',
    canInput: true,
    canOutput: false,
    engine: '7-Zip',
  },

  // ==================== CODE & ENCODING ====================
  {
    id: 'base64',
    label: 'BASE64',
    ext: 'b64.txt',
    aliases: ['b64'],
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '任意文件转 Base64 文本，或解码还原',
    descriptionEn: 'Base64 RFC 4648 encoding / decoding',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Codec',
  },
  {
    id: 'datauri',
    label: 'DATA URI',
    ext: 'uri.txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '可直接内联到 CSS / HTML img src 的 Data URI',
    descriptionEn: 'Inline-ready RFC 2397 Data URI string',
    canInput: false,
    canOutput: true,
    engine: 'Morpho Codec',
  },
  {
    id: 'hex',
    label: 'HEX DUMP',
    ext: 'hex.txt',
    category: 'code',
    mimeTypes: ['text/plain'],
    descriptionZh: '十六进制字节编码导出',
    descriptionEn: 'Hexadecimal byte stream export',
    canInput: true,
    canOutput: true,
    engine: 'Morpho Codec',
  },
  {
    id: 'hash',
    label: 'CHECKSUM',
    ext: 'checksum.json',
    category: 'code',
    mimeTypes: ['application/json'],
    descriptionZh: '生成 MD5 / SHA-1 / SHA-256 / SHA-512 完整校验报告',
    descriptionEn: 'Cryptographic hash digest report (SHA/MD5)',
    canInput: false,
    canOutput: true,
    engine: 'Node Crypto',
  },
  {
    id: 'css',
    label: 'CSS',
    ext: 'css',
    category: 'code',
    mimeTypes: ['text/css'],
    descriptionZh: '样式表压缩或格式化美化',
    descriptionEn: 'CSS minification and beautification',
    canInput: true,
    canOutput: true,
    engine: 'Morpho CSS Formatter',
  },
];

const IMAGE_INPUTS = ['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'bmp', 'ico', 'svg', 'heif', 'tga', 'ppm', 'qoi', 'jp2'];
const IMAGE_OUTPUTS = ['webp', 'avif', 'png', 'jpg', 'gif', 'ico', 'tiff', 'bmp', 'tga', 'ppm', 'qoi', 'jp2', 'pdf', 'svg', 'txt', 'md', 'docx', 'ascii', 'base64', 'datauri', 'hash'];

const VIDEO_INPUTS = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp'];
const VIDEO_ONLY_OUTPUTS = ['mp4', 'webm', 'mkv', 'mov', 'avi', 'flv', 'wmv', 'ogv', 'm4v', 'mpegts', '3gp', 'gif', 'webp', 'apng'];
const AUDIO_ALL = ['mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'opus', 'aiff', 'ac3', 'wma', 'mp2', 'amr'];
const VIDEO_FRAME_OUTPUTS = ['png', 'jpg', 'bmp', 'tiff'];

const DATA_INPUTS = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'xlsx', 'ndjson', 'ini', 'env'];
const DATA_OUTPUTS = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'xlsx', 'ndjson', 'ini', 'env', 'html', 'md', 'pdf', 'txt', 'sql', 'ts'];

/**
 * Exhaustive, 100% domain-pure conversion matrix:
 * Every listed target is genuinely convertible by our local engines;
 * impossible cross-domain paths (e.g. PDF -> audio, audio -> image, image -> audio) NEVER appear.
 */
export function buildConversionMap(): Record<string, string[]> {
  const map: Record<string, string[]> = {};

  // 1. Images -> All raster formats + PDF/SVG/OCR(TXT/MD/DOCX)/ASCII/Base64/DataURI (+ Video/APNG for animated GIF)
  for (const src of IMAGE_INPUTS) {
    const extra = src === 'gif' ? ['mp4', 'webm', 'mov', 'mkv', 'apng'] : [];
    const ordered = [...IMAGE_OUTPUTS.filter((t) => t !== src), ...extra];
    // Allow same-format re-encoding/optimization at the end of core formats for optimizable formats
    if (['png', 'jpg', 'webp', 'avif', 'gif', 'tiff', 'svg'].includes(src)) {
      ordered.push(src);
    }
    map[src] = Array.from(new Set(ordered));
  }

  // 2. Video (with audio track) -> All Video + Animated + Extract Audio + Extract Frame
  for (const src of VIDEO_INPUTS) {
    const ordered = [
      ...VIDEO_ONLY_OUTPUTS.filter((t) => t !== src),
      ...AUDIO_ALL,
      ...VIDEO_FRAME_OUTPUTS,
      src, // same-format transcode / compress / resize
    ];
    map[src] = Array.from(new Set(ordered));
  }

  // Animated PNG (silent image animation) -> Video / Animated / Static image frames (NO audio extraction!)
  map['apng'] = [
    'gif',
    'webp',
    'mp4',
    'webm',
    'mkv',
    'mov',
    'avi',
    'flv',
    'png',
    'jpg',
    'avif',
    'tiff',
    'bmp',
    'ico',
  ];

  // 3. Audio -> Strictly Audio formats ONLY (all 12 audio codecs)
  for (const src of AUDIO_ALL) {
    map[src] = [...AUDIO_ALL.filter((t) => t !== src), src];
  }

  // 4. Structured Data & Spreadsheets -> All Data/Table formats + HTML/MD/PDF/TXT/SQL/TS
  for (const src of DATA_INPUTS) {
    map[src] = [...DATA_OUTPUTS.filter((t) => t !== src), src];
  }

  // 5. Documents -> Strictly Document + Rendered Page Images (PDF/HTML) + Structured Text JSON (+ PDF self-route for Compress/Split)
  map['pdf'] = ['docx', 'md', 'html', 'txt', 'json', 'png', 'jpg', 'webp', 'avif', 'tiff', 'bmp', 'pdf'];
  map['docx'] = ['pdf', 'md', 'html', 'txt', 'json'];
  map['pptx'] = ['pdf', 'png', 'jpg', 'webp', 'txt', 'md'];
  map['doc'] = ['pdf', 'docx', 'md', 'html', 'txt'];
  map['odt'] = ['pdf', 'docx', 'md', 'html', 'txt'];
  map['rtf'] = ['txt', 'md', 'html', 'pdf', 'docx'];
  map['md'] = ['pdf', 'docx', 'html', 'txt', 'json'];
  map['html'] = ['pdf', 'docx', 'md', 'txt', 'png', 'jpg', 'webp'];
  map['txt'] = ['pdf', 'docx', 'md', 'html', 'json'];

  // 6. Subtitles -> All subtitle formats + Transcript/Table exports
  map['srt'] = ['vtt', 'ass', 'txt', 'csv', 'json', 'html'];
  map['vtt'] = ['srt', 'ass', 'txt', 'csv', 'json', 'html'];
  map['ass'] = ['srt', 'vtt', 'txt', 'csv', 'json', 'html'];

  // 7. Archives -> Strictly Archive formats (including 7z & RAR) + Directory Manifest JSON + Checksum
  map['zip'] = ['targz', 'tar', '7z', 'json', 'hash'];
  map['tar'] = ['zip', 'targz', '7z', 'gz', 'json', 'hash'];
  map['targz'] = ['zip', 'tar', '7z', 'json', 'hash'];
  map['gz'] = ['zip', 'txt', 'hash'];
  map['7z'] = ['zip', 'targz', 'tar', 'json', 'hash'];
  map['rar'] = ['zip', 'targz', 'tar', '7z', 'json', 'hash'];

  // 8. Code & Encodings
  map['css'] = ['css', 'txt', 'hash'];
  map['base64'] = ['txt', 'json', 'hex', 'hash'];
  map['hex'] = ['txt', 'base64', 'hash'];

  return map;
}

export const CONVERSION_MAP = buildConversionMap();

export const FORMAT_BY_ID: Record<string, FormatDefinition> = Object.fromEntries(
  FORMAT_REGISTRY.map((f) => [f.id, f])
);

export const RECIPES: ConversionRecipe[] = [
  {
    id: 'web-hero-webp',
    nameZh: 'Web 极速图',
    nameEn: 'Web Fast WebP',
    descZh: '转 WEBP · 82% 画质 · 限宽 1920px · 清除隐私 EXIF',
    descEn: 'WEBP · 82% quality · max 1920px · strip EXIF',
    applicableCategories: ['image'],
    targetFormat: 'webp',
    options: { quality: 82, width: 1920, fit: 'inside', stripMetadata: true },
    badge: 'WEBP',
  },
  {
    id: 'ultra-avif',
    nameZh: '极限瘦身 AVIF',
    nameEn: 'Ultra Compact AVIF',
    descZh: '转 AVIF · 68% 画质 · 比 PNG 平均省 80%+ 体积',
    descEn: 'AVIF · 68% quality · dramatic size reduction',
    applicableCategories: ['image'],
    targetFormat: 'avif',
    options: { quality: 68, stripMetadata: true },
    badge: 'AVIF',
  },
  {
    id: 'favicon-pack',
    nameZh: '网站 Favicon',
    nameEn: 'Multi-Size Favicon',
    descZh: '转多尺寸 ICO (16 / 32 / 48 / 64 / 128px)',
    descEn: 'Pack 16/32/48/64/128px Windows/Web ICO',
    applicableCategories: ['image'],
    targetFormat: 'ico',
    options: { icoSizes: [16, 32, 48, 64, 128] },
    badge: 'ICO',
  },
  {
    id: 'social-gif',
    nameZh: '丝滑高清动图',
    nameEn: 'Palette HD GIF',
    descZh: '视频转双通调色板 GIF · 15fps · 640px',
    descEn: '2-pass palettegen GIF · 15fps · 640px wide',
    applicableCategories: ['video'],
    targetFormat: 'gif',
    options: { fps: 15, resolution: '480p' },
    badge: 'GIF',
  },
  {
    id: 'extract-podcast-mp3',
    nameZh: '提取纯净音频',
    nameEn: 'Extract Audio MP3',
    descZh: '音视频转 192k MP3 · 44.1kHz · 响度均衡',
    descEn: 'Extract / encode 192k MP3 with normalization',
    applicableCategories: ['video', 'audio'],
    targetFormat: 'mp3',
    options: { audioBitrate: '192k', sampleRate: 44100, normalizeAudio: true },
    badge: 'MP3',
  },
  {
    id: 'studio-flac',
    nameZh: '母带无损归档',
    nameEn: 'Lossless FLAC Archive',
    descZh: '转 FLAC 无损音频 · 48kHz 立体声',
    descEn: 'Lossless FLAC · 48kHz stereo archive',
    applicableCategories: ['audio', 'video'],
    targetFormat: 'flac',
    options: { sampleRate: 48000, channels: 'stereo' },
    badge: 'FLAC',
  },
  {
    id: 'config-to-yaml',
    nameZh: '配置转 YAML',
    nameEn: 'Config to YAML',
    descZh: '结构化数据整理为缩进规范的 YAML 配置',
    descEn: 'Structured data to clean indented YAML',
    applicableCategories: ['data'],
    targetFormat: 'yaml',
    options: { pretty: true, indent: 2, sortKeys: true },
    badge: 'YAML',
  },
  {
    id: 'data-to-excel',
    nameZh: '数据一键成表',
    nameEn: 'Data to Excel XLSX',
    descZh: 'JSON / CSV / YAML 直接导出标准 Excel 工作簿',
    descEn: 'Export structured data directly to XLSX',
    applicableCategories: ['data'],
    targetFormat: 'xlsx',
    options: { pretty: true },
    badge: 'XLSX',
  },
  {
    id: 'swiss-pdf',
    nameZh: '瑞士排版 PDF',
    nameEn: 'Swiss Editorial PDF',
    descZh: 'Markdown / HTML / DOCX 导出高颜值 A4 PDF',
    descEn: 'Clean Swiss-grid A4 PDF with CJK typography',
    applicableCategories: ['document'],
    targetFormat: 'pdf',
    options: { pdfTheme: 'swiss', pageSize: 'A4' },
    badge: 'PDF',
  },
];

export const SAMPLE_PRESETS: SamplePreset[] = [
  {
    id: 'sample-poster-png',
    labelZh: '视觉海报.PNG',
    labelEn: 'Visual Poster.PNG',
    format: 'png',
    category: 'image',
    descZh: '1200×800 高清精密图形，适合测试 WEBP/AVIF/ICO/ASCII 与对比滑块',
    descEn: '1200x800 crisp graphic ideal for WEBP/AVIF/ICO & split diff',
    suggestedTarget: 'webp',
  },
  {
    id: 'sample-synth-wav',
    labelZh: '合成器和弦.WAV',
    labelEn: 'Synth Chord.WAV',
    format: 'wav',
    category: 'audio',
    descZh: '4 秒立体声 44.1kHz 无损合成音色，适合测试 MP3/FLAC/OPUS 波形与频谱对比',
    descEn: '4s stereo 44.1kHz synth chord for MP3/FLAC/OPUS A/B waveform',
    suggestedTarget: 'mp3',
  },
  {
    id: 'sample-motion-mp4',
    labelZh: '动态短片.MP4',
    labelEn: 'Motion Clip.MP4',
    format: 'mp4',
    category: 'video',
    descZh: '3 秒 720p FFmpeg 实景合成动画 + 音轨，支持转 GIF / WEBM / 提取音频',
    descEn: '3s 720p FFmpeg animation + audio for GIF/WEBM/MP3 extraction',
    suggestedTarget: 'gif',
  },
  {
    id: 'sample-config-json',
    labelZh: '服务配置.JSON',
    labelEn: 'Service Config.JSON',
    format: 'json',
    category: 'data',
    descZh: '含数组与嵌套对象的真实配置数据，可转 YAML / TOML / TS 类型 / SQL / XLSX',
    descEn: 'Realistic nested config for YAML/TOML/TS/SQL/XLSX conversion',
    suggestedTarget: 'yaml',
  },
  {
    id: 'sample-report-md',
    labelZh: '双语报告.MD',
    labelEn: 'Bilingual Brief.MD',
    format: 'md',
    category: 'document',
    descZh: '含表格、代码块与中文排版的技术文档，一键转瑞士风格 PDF 或 DOCX',
    descEn: 'Rich Markdown with tables & code for Swiss PDF or DOCX export',
    suggestedTarget: 'pdf',
  },
  {
    id: 'sample-icon-svg',
    labelZh: '矢量徽标.SVG',
    labelEn: 'Vector Mark.SVG',
    format: 'svg',
    category: 'image',
    descZh: '多图层精密矢量图标，支持光栅化转 PNG/ICO 或 SVGO 极致压缩',
    descEn: 'Multi-layer precision vector for PNG/ICO rasterize or SVGO',
    suggestedTarget: 'png',
  },
  {
    id: 'sample-sales-csv',
    labelZh: '销售数据.CSV',
    labelEn: 'Sales Table.CSV',
    format: 'csv',
    category: 'data',
    descZh: '带中文列名的结构化业务数据，可转 XLSX / JSON / SQL / Markdown 表格',
    descEn: 'Structured tabular data for XLSX/JSON/SQL/Markdown table',
    suggestedTarget: 'xlsx',
  },
  {
    id: 'sample-subtitles-srt',
    labelZh: '双语字幕.SRT',
    labelEn: 'Subtitles.SRT',
    format: 'srt',
    category: 'document',
    descZh: '带时间轴的中英字幕，可转 WebVTT / JSON / 纯文本台本',
    descEn: 'Timed bilingual subtitles for WebVTT/JSON/TXT script',
    suggestedTarget: 'vtt',
  },
];

export function detectFormatFromFilename(filename: string, mimeType?: string): string {
  return findFormatByFilename(filename, mimeType) ?? 'txt';
}

export function findFormatByFilename(filename: string, mimeType?: string): string | undefined {
  const lower = filename.toLowerCase().trim();
  if (lower.endsWith('.tar.gz') || lower.endsWith('.tgz')) return 'targz';
  if (lower.endsWith('.b64.txt')) return 'base64';
  if (lower.endsWith('.hex.txt')) return 'hex';
  if (lower === '.env' || lower.endsWith('.env') || lower.startsWith('.env.')) return 'env';

  const parts = lower.split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1] : '';

  // Strictly match input-capable formats first so output-only formats sharing an extension (e.g. ascii -> .txt) never hijack .txt files!
  if (ext) {
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && fmt.id === ext) return fmt.id;
    }
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && (fmt.ext === ext || fmt.aliases?.includes(ext))) {
        return fmt.id;
      }
    }
  }

  if (mimeType) {
    const cleanMime = mimeType.split(';')[0].trim().toLowerCase();
    for (const fmt of FORMAT_REGISTRY) {
      if (fmt.canInput && fmt.mimeTypes.includes(cleanMime)) return fmt.id;
    }
  }

  return undefined;
}

/** For the first part of a text that is too long to be parsed. */
export function startsLikeJson(text: string): boolean {
  return /^\s*(\{\s*"(?:[^"\\]|\\.)*"\s*:|\[\s*(?:[[{"\d-]|true\b|false\b|null\b))/.test(text);
}

const TOML_VALUE = /^("|'|\[|\{|true\b|false\b|[+-]?(\d|inf\b|nan\b))/;

/** Every line has to fit; one "Note: something" does not make a text YAML. */
function looksLikeYaml(lines: string[]): boolean {
  const content = lines.filter((l) => !/^\s*#/.test(l) && !/^(---|\.\.\.)\s*$/.test(l));
  let inBlock = false; // after "key: |" indented lines may hold anything
  let keys = 0;
  for (const line of content) {
    if (inBlock && /^\s/.test(line)) continue;
    inBlock = false;
    if (!/^\s*(- |-$|(- )*("[^"]*"|'[^']*'|[\w.$/@-]+)\s*:(\s|$))/.test(line)) return false;
    if (/^("[^"]*"|'[^']*'|[\w.$/@-]+)\s*:(\s|$)/.test(line)) keys++;
    inBlock = /:\s*[|>][+-]?\s*$/.test(line);
  }
  return keys > 0 && content.length >= 2;
}

function looksLikeCss(text: string): boolean {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  if (/^[[{]/.test(code) || /=>|=\s*\{|\b(const|let|var|function|return|import .* from|def|class)\s/.test(code)) return false;
  return /(^|[{}\s])[^{}=;()]+(\([^{};]*\)[^{}=;]*)?\{\s*(--)?[a-zA-Z-]+\s*:[^{};]+[;}]/.test(code);
}

export function detectFormatFromTextContent(content: string): string {
  const trimmed = content.trim();
  if (!trimmed) return 'txt';

  if (trimmed.startsWith('WEBVTT')) return 'vtt';
  if (/^\[Script Info\]/im.test(trimmed) && /^Dialogue:/im.test(trimmed)) return 'ass';
  if (/^\d+\r?\n\d{2}:\d{2}:\d{2},\d{3}\s*-->\s*\d{2}:\d{2}:\d{2},\d{3}/.test(trimmed)) return 'srt';
  const root = trimmed.replace(/^(?:<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!doctype[^[>]*(?:\[[\s\S]*?\])?\s*>|\s+)+/i, '');
  if (/^<(?:svg:)?svg[\s>]/i.test(root)) return 'svg';
  if (trimmed.startsWith('<?xml') && /^<html[\s>]/i.test(root)) return 'html';
  if (trimmed.startsWith('#!')) return 'txt'; // a script
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed) || /^<(div|section|article|h1|p|table)[\s>]/i.test(trimmed)) return 'html';
  if (trimmed.startsWith('<?xml') || /^<[a-zA-Z_][\w.-]*(\s[^>]*)?>[\s\S]*<\/[a-zA-Z_][\w.-]*>$/.test(trimmed)) return 'xml';

  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      JSON.parse(trimmed);
      return 'json';
    } catch {
      // fall through
    }
  }

  // Check NDJSON
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length >= 2 && lines.every((l) => l.trim().startsWith('{') && l.trim().endsWith('}'))) {
    try {
      lines.forEach((l) => JSON.parse(l));
      return 'ndjson';
    } catch {
      // fall through
    }
  }

  // Formats with a strict line structure come first: their comments look like Markdown headings
  const settings = lines.map((l) => l.trim()).filter((l) => !/^[#;]/.test(l));
  if (settings.length > 0 && settings.every((l) => /^(export\s+)?[A-Z_][A-Z0-9_]*=/.test(l))) return 'env';

  const isSection = (l: string) => /^\[{1,2}[^\][]+\]{1,2}$/.test(l);
  if (settings.some(isSection) && settings.some((l) => /^[^=\s][^=]*=/.test(l) && !isSection(l))) {
    const values = settings.map((l) => l.match(/^[\w."' -]+=\s*(.*)$/)?.[1]).filter((v) => v !== undefined);
    if (values.length > 0 && values.every((v) => TOML_VALUE.test(v))) return 'toml';
    if (settings.every((l) => isSection(l) || /^[^=]+=/.test(l))) return 'ini';
  }

  if (looksLikeYaml(lines)) return 'yaml';

  // Check Markdown headings/tables/lists
  if (/^#{1,6}\s+.+/m.test(trimmed) || /```[\s\S]+```/.test(trimmed)) return 'md';

  // Check CSV
  if (lines.length >= 2) {
    const sample = lines.slice(0, 20);
    if (content.length >= 16_000) sample.splice(Math.max(2, lines.length - 1)); // the last line may be cut off
    const commaCounts = sample.map((l) => (l.replace(/"[^"]*"/g, '').match(/,/g) || []).length);
    if (commaCounts[0] >= 1 && commaCounts.every((c) => c === commaCounts[0])) return 'csv';
    const tabCounts = sample.map((l) => (l.match(/\t/g) || []).length);
    if (tabCounts[0] >= 1 && tabCounts.every((c) => c === tabCounts[0])) return 'tsv';
  }

  if (looksLikeCss(trimmed)) return 'css';

  // Check Base64 (must not contain inline spaces like normal prose; only optional line breaks)
  if (/^[A-Za-z0-9+/=\r\n]{24,}$/.test(trimmed)) {
    const compact = trimmed.replace(/[\r\n]+/g, '');
    const hasValidPadding = /^[A-Za-z0-9+/]+={0,2}$/.test(compact);
    const hasMixedCharset = /[a-z]/.test(compact) && /[A-Z]/.test(compact) && /[0-9+/=]/.test(compact);
    if (compact.length >= 24 && compact.length % 4 === 0 && hasValidPadding && (hasMixedCharset || compact.endsWith('='))) {
      return 'base64';
    }
  }

  return 'txt';
}

export function getDefaultTargetForSource(sourceFormat: string): string {
  const targets = CONVERSION_MAP[sourceFormat] || ['zip', 'base64'];
  const preferredMap: Record<string, string> = {
    png: 'webp',
    jpg: 'webp',
    webp: 'png',
    avif: 'png',
    gif: 'webp',
    svg: 'png',
    bmp: 'png',
    tiff: 'png',
    ico: 'png',
    heif: 'jpg',
    tga: 'png',
    ppm: 'png',
    qoi: 'png',
    jp2: 'png',
    mp4: 'gif',
    webm: 'mp4',
    mkv: 'mp4',
    mov: 'mp4',
    avi: 'mp4',
    flv: 'mp4',
    apng: 'gif',
    wmv: 'mp4',
    ogv: 'mp4',
    m4v: 'mp4',
    mpegts: 'mp4',
    '3gp': 'mp4',
    wav: 'mp3',
    mp3: 'flac',
    flac: 'mp3',
    ogg: 'mp3',
    opus: 'mp3',
    aac: 'mp3',
    m4a: 'mp3',
    aiff: 'flac',
    ac3: 'mp3',
    wma: 'mp3',
    mp2: 'mp3',
    amr: 'mp3',
    json: 'yaml',
    yaml: 'json',
    toml: 'json',
    xml: 'json',
    csv: 'xlsx',
    tsv: 'csv',
    xlsx: 'json',
    ndjson: 'json',
    ini: 'json',
    env: 'json',
    md: 'pdf',
    html: 'pdf',
    docx: 'pdf',
    pptx: 'pdf',
    doc: 'pdf',
    odt: 'pdf',
    rtf: 'pdf',
    pdf: 'docx',
    txt: 'pdf',
    srt: 'vtt',
    vtt: 'srt',
    ass: 'srt',
    zip: 'targz',
    tar: 'zip',
    targz: 'zip',
    gz: 'zip',
    '7z': 'zip',
    rar: 'zip',
    base64: 'txt',
    hex: 'txt',
    css: 'css',
  };

  const preferred = preferredMap[sourceFormat];
  if (preferred && targets.includes(preferred)) return preferred;
  return targets.find((t) => t !== sourceFormat) || targets[0] || 'zip';
}

export function getCategoryForFormat(formatId: string): FormatCategory {
  return FORMAT_BY_ID[formatId]?.category ?? 'document';
}

/**
 * Curated priority list of the most frequently used target formats per source/category,
 * strictly intersected with CONVERSION_MAP so zero invalid targets can ever appear.
 */
export function getCommonTargetsForSources(
  sourceFormats: string[],
  maxCount = 8
): { targets: FormatDefinition[]; totalValidCount: number } {
  const uniqueSources = Array.from(new Set(sourceFormats.filter((s) => Boolean(CONVERSION_MAP[s]))));
  if (uniqueSources.length === 0) {
    return { targets: [], totalValidCount: 0 };
  }

  // Strict intersection across all selected files
  let validIds = [...(CONVERSION_MAP[uniqueSources[0]] || [])];
  for (let i = 1; i < uniqueSources.length; i++) {
    const allowed = new Set(CONVERSION_MAP[uniqueSources[i]] || []);
    validIds = validIds.filter((id) => allowed.has(id));
  }

  const totalValidCount = validIds.length;
  if (totalValidCount === 0) {
    return { targets: [], totalValidCount: 0 };
  }

  const primarySrc = uniqueSources[0];
  const primaryCat = getCategoryForFormat(primarySrc);

  const SPECIFIC_PRIORITY: Record<string, string[]> = {
    pdf: ['docx', 'png', 'jpg', 'md', 'html', 'txt', 'webp', 'json'],
    docx: ['pdf', 'md', 'html', 'txt', 'json'],
    pptx: ['pdf', 'png', 'jpg', 'webp', 'md', 'txt'],
    doc: ['pdf', 'docx', 'md', 'html', 'txt'],
    odt: ['pdf', 'docx', 'md', 'html', 'txt'],
    rtf: ['pdf', 'docx', 'md', 'html', 'txt'],
    md: ['pdf', 'docx', 'html', 'txt', 'json'],
    html: ['pdf', 'docx', 'md', 'png', 'jpg', 'txt', 'webp'],
    txt: ['pdf', 'docx', 'md', 'html', 'json'],
    srt: ['vtt', 'ass', 'txt', 'json', 'csv'],
    vtt: ['srt', 'ass', 'txt', 'json', 'csv'],
    ass: ['srt', 'vtt', 'txt', 'json', 'csv'],
    gif: ['mp4', 'webp', 'apng', 'png', 'jpg', 'webm', 'mov', 'avif'],
    apng: ['gif', 'webp', 'mp4', 'png', 'jpg', 'webm'],
    xlsx: ['csv', 'json', 'pdf', 'html', 'md', 'tsv', 'yaml', 'xml'],
    csv: ['xlsx', 'json', 'pdf', 'md', 'html', 'yaml', 'tsv', 'sql'],
    tsv: ['xlsx', 'csv', 'json', 'pdf', 'md', 'html', 'yaml', 'xml'],
  };

  const CATEGORY_PRIORITY: Record<FormatCategory, string[]> = {
    image: ['jpg', 'png', 'webp', 'pdf', 'avif', 'ico', 'bmp', 'tiff', 'svg'],
    video: ['mp4', 'mp3', 'gif', 'mov', 'webm', 'mkv', 'wav', 'png', 'webp'],
    audio: ['mp3', 'wav', 'flac', 'm4a', 'aac', 'ogg', 'opus', 'aiff'],
    document: ['pdf', 'docx', 'md', 'html', 'txt', 'png', 'jpg', 'json'],
    data: ['json', 'yaml', 'csv', 'xlsx', 'toml', 'xml', 'md', 'ts', 'pdf'],
    archive: ['zip', 'targz', 'tar', 'gz', 'json'],
    code: ['txt', 'json', 'html', 'md', 'base64', 'hex'],
  };

  const priorityOrder = SPECIFIC_PRIORITY[primarySrc] || CATEGORY_PRIORITY[primaryCat] || [];
  const validSet = new Set(validIds);
  const picked: string[] = [];

  // 1. Exclude identical source format first when multiple distinct targets exist
  const singleSource = uniqueSources.length === 1 ? uniqueSources[0] : null;
  for (const id of priorityOrder) {
    if (picked.length >= maxCount) break;
    if (validSet.has(id) && id !== singleSource && !picked.includes(id)) {
      picked.push(id);
    }
  }
  // 2. Fill remaining slots with other distinct valid targets
  for (const id of validIds) {
    if (picked.length >= maxCount) break;
    if (id !== singleSource && !picked.includes(id)) {
      picked.push(id);
    }
  }
  // 3. Fallback to same-format re-encode only if fewer than maxCount and nothing else left
  if (singleSource && validSet.has(singleSource) && picked.length === 0) {
    picked.push(singleSource);
  }

  const targets = picked
    .map((id) => FORMAT_BY_ID[id])
    .filter((f): f is FormatDefinition => Boolean(f));

  return { targets, totalValidCount };
}

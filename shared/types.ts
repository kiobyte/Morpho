export type FormatCategory =
  | 'image'
  | 'video'
  | 'audio'
  | 'data'
  | 'document'
  | 'archive'
  | 'code';

export interface FormatDefinition {
  id: string;
  label: string;
  ext: string;
  aliases?: string[];
  category: FormatCategory;
  mimeTypes: string[];
  descriptionZh: string;
  descriptionEn: string;
  canInput: boolean;
  canOutput: boolean;
  engine: string;
  recommended?: boolean;
  lossless?: boolean;
  animated?: boolean;
}

export interface ConversionOptions {
  // Image options
  quality?: number; // 1-100
  width?: number;
  height?: number;
  resizePercent?: number; // 25 | 50 | 75 | 100 | 150 | 200
  fit?: 'inside' | 'cover' | 'contain' | 'fill';
  rotate?: 0 | 90 | 180 | 270;
  flip?: boolean;
  flop?: boolean;
  grayscale?: boolean;
  sharpen?: boolean;
  stripMetadata?: boolean;
  background?: string; // hex for flattening alpha
  icoSizes?: number[];

  // Video options
  resolution?: 'original' | '1080p' | '720p' | '480p' | '360p';
  fps?: number; // 0 = original
  crf?: number; // 18-35
  videoCodec?: 'auto' | 'h264' | 'h265' | 'vp9' | 'av1';
  hardwareAccel?: 'auto' | 'nvenc' | 'qsv' | 'amf' | 'cpu';
  remuxCopy?: boolean; // Lossless stream-copy remux (-c:v copy)
  muteAudio?: boolean;
  trimStart?: number;
  trimEnd?: number;
  frameTime?: number; // timestamp seconds for frame extract

  // Audio options
  audioBitrate?: '64k' | '128k' | '192k' | '256k' | '320k';
  sampleRate?: 22050 | 44100 | 48000;
  channels?: 'stereo' | 'mono';
  normalizeAudio?: boolean;
  tempo?: number; // 0.5 - 2.0

  // Data options
  pretty?: boolean;
  indent?: 2 | 4;
  sortKeys?: boolean;
  csvDelimiter?: ',' | ';' | '\t';
  sqlTableName?: string;
  tsInterfaceName?: string;

  // Document & PDF Toolbox options
  pdfTheme?: 'swiss' | 'classic' | 'mono';
  pageSize?: 'A4' | 'Letter';
  pdfPageMode?: 'stitch' | 'first';
  pdfOperation?: 'compress' | 'split';
  pdfPageRange?: string;
  pdfSplitMode?: 'extract' | 'burst' | 'ranges';
  pdfCompressPreset?: 'screen' | 'ebook' | 'balanced' | 'print' | 'custom';
  pdfCompressDpi?: number;
  pdfCompressQuality?: number;
  pdfCompressGrayscale?: boolean;

  // Archive options
  compressionLevel?: number; // 1-9
}

export type PdfImagePageSize = 'original' | 'A4' | 'Letter';
export type PdfImageEncoding = 'auto' | 'jpeg' | 'png';
export type PdfSplitMode = 'extract' | 'burst' | 'ranges';
export type PdfCompressPreset = 'screen' | 'ebook' | 'balanced' | 'print' | 'custom';

export interface FormatDetectionInfo {
  method: 'signature' | 'container' | 'media-probe' | 'content' | 'extension';
  detailZh: string;
  detailEn: string;
  extensionMismatch?: boolean;
  originalExtension?: string;
}

export interface ConversionRecipe {
  id: string;
  nameZh: string;
  nameEn: string;
  descZh: string;
  descEn: string;
  applicableCategories: FormatCategory[];
  targetFormat: string;
  options: Partial<ConversionOptions>;
  badge: string;
}

export interface FileMetadata {
  width?: number;
  height?: number;
  format?: string;
  colorSpace?: string;
  hasAlpha?: boolean;
  duration?: number;
  fps?: number;
  videoCodec?: string;
  audioCodec?: string;
  bitrate?: number;
  sampleRate?: number;
  channels?: number;
  pages?: number;
  lines?: number;
  chars?: number;
  entries?: number;
  records?: number;
}

export type JobStatus = 'idle' | 'queued' | 'converting' | 'done' | 'error';

export interface UploadedFileItem {
  id: string;
  originalName: string;
  sourceFormat: string;
  category: FormatCategory;
  size: number;
  mimeType: string;
  detection?: FormatDetectionInfo;
  metadata?: FileMetadata;
  previewUrl?: string;
  textSnippet?: string;
  nativePath?: string;
  targetFormat: string;
  options: ConversionOptions;
  status: JobStatus;
  progress: number;
  activeJobId?: string;
  paramsDirty?: boolean;
  chainFrom?: {
    parentName: string;
    parentFormat: string;
    stage: number;
  };
  stageMessage?: string;
  engineUsed?: string;
  error?: string;
  result?: ConversionResult;
  createdAt: number;
}

export interface ConversionResult {
  jobId: string;
  outputName: string;
  outputFormat: string;
  outputCategory: FormatCategory;
  outputSize: number;
  sourceSize: number;
  sizeDeltaPercent: number;
  durationMs: number;
  engineUsed: string;
  downloadUrl: string;
  previewUrl: string;
  savedPath?: string;
  mimeType: string;
  metadata?: FileMetadata;
  textPreview?: string;
  archiveEntries?: ArchiveEntryInfo[];
  commandSummary?: string;
}

export interface ArchiveEntryInfo {
  name: string;
  size: number;
  compressedSize?: number;
  isDir: boolean;
}

export interface SamplePreset {
  id: string;
  labelZh: string;
  labelEn: string;
  format: string;
  category: FormatCategory;
  descZh: string;
  descEn: string;
  suggestedTarget: string;
}

export interface HardwareEncoderInfo {
  vendor: 'nvenc' | 'qsv' | 'amf';
  label: string;
  codecs: Array<'h264' | 'h265' | 'av1'>;
}

export interface EngineCapabilities {
  ffmpegAvailable: boolean;
  ffmpegVersion?: string;
  ffmpegSource?: 'managed' | 'bundled' | 'system' | 'missing';
  ffmpegPath?: string;
  hwEncoders?: HardwareEncoderInfo[];
  chromePdfAvailable: boolean;
  totalFormats: number;
  totalPaths: number;
  formats: FormatDefinition[];
  conversionMap: Record<string, string[]>;
  recipes: ConversionRecipe[];
  samples: SamplePreset[];
}

export type QuickHoldMode = 'smart' | 'hold' | 'toggle';

export interface QuickConvertSettings {
  enabled: boolean;
  shortcut: string;
  holdMode: QuickHoldMode;
  registered?: boolean;
}

export interface QuickInspectFile {
  uploadId: string;
  nativePath: string;
  originalName: string;
  sourceFormat: string;
  sourceLabel: string;
  category: FormatCategory;
  size: number;
  detection?: FormatDetectionInfo;
  folderPath: string;
}

export interface QuickTargetOption {
  id: string;
  label: string;
  category: FormatCategory;
  descriptionZh: string;
  descriptionEn: string;
}

export interface QuickOverlayPayload {
  sessionId: number;
  status: 'ready' | 'empty' | 'folders_only' | 'not_explorer' | 'incompatible' | 'error';
  messageZh?: string;
  messageEn?: string;
  source?: 'explorer' | 'desktop' | 'none';
  folderPath: string;
  files: QuickInspectFile[];
  commonTargets: QuickTargetOption[];
  totalValidTargetCount: number;
  shortcut: string;
  holdMode: QuickHoldMode;
  anchorLocal: { x: number; y: number };
  windowSize: { width: number; height: number };
}

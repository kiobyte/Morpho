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
  pngPalette?: boolean; // Reduce PNG to at most 256 colours (smaller, lossy); default is lossless true colour
  targetSizeKB?: number; // The file may not become larger; for pictures and videos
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
  cropAspect?: CropAspectPreset;
  cropCustomRatio?: string; // e.g. "21:9" or "2.35:1"
  cropGravity?: CropGravity;
  watermarkText?: string;
  watermarkPosition?: WatermarkPosition;
  watermarkOpacity?: number; // 0.1 - 1.0
  watermarkSize?: number; // % of image short edge (2 - 12)
  watermarkColor?: string; // hex color, e.g. '#ffffff'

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
  volume?: number; // percent, 100 = as it is; for videos and audio

  // Audio options
  audioBitrate?: '64k' | '128k' | '160k' | '192k' | '256k' | '320k';
  sampleRate?: 22050 | 44100 | 48000;
  channels?: 'stereo' | 'mono';
  normalizeAudio?: boolean;
  tempo?: number; // 0.5 - 2.0

  // Data options
  pretty?: boolean;
  indent?: 2 | 4;
  sortKeys?: boolean;
  csvDelimiter?: ',' | ';' | '\t';
  csvBlockFormulas?: boolean; // Quote cells that a spreadsheet program would run as a formula
  sqlTableName?: string;
  tsInterfaceName?: string;

  // Document & PDF Toolbox options
  pdfTheme?: 'swiss' | 'classic' | 'mono';
  pageSize?: 'A4' | 'Letter';
  pdfPageMode?: 'stitch' | 'first' | 'pages'; // Unset: stitch short documents, one image per page (ZIP) for longer ones
  pdfOperation?: 'compress' | 'split';
  pdfPageRange?: string;
  pdfSplitMode?: 'extract' | 'burst' | 'ranges';
  pdfCompressPreset?: 'screen' | 'ebook' | 'balanced' | 'print' | 'custom';
  pdfCompressDpi?: number;
  pdfCompressQuality?: number;
  pdfCompressGrayscale?: boolean;
  pdfCompressRasterize?: boolean; // Turn pages into pictures: smallest, but text is no longer selectable

  // Offline OCR options (Images & Scanned PDFs -> TXT / MD / DOCX)
  ocrLanguage?: OcrLanguage;
  ocrMode?: OcrMode;

  // Archive options
  compressionLevel?: number; // 1-9

  // Output filename template options
  namingTemplate?: string; // e.g. "{name}", "{name}_{width}x{height}", "{name}_{date}_{seq:03}"
  batchSeq?: number; // 1-based batch sequence index for {seq}
}

export type CropAspectPreset = 'none' | '1:1' | '4:3' | '3:2' | '16:9' | '9:16' | '3:4' | '4:5' | 'custom';
export type CropGravity = 'center' | 'top' | 'bottom' | 'left' | 'right';
export type WatermarkPosition = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left' | 'center' | 'tile';
export type OcrLanguage = 'auto' | 'zh-Hans' | 'zh-Hant' | 'en' | 'ja' | 'zh+en';
export type OcrMode = 'auto' | 'force' | 'off';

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
  snippetTruncated?: boolean;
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
  inspectionError?: string;
  /** Has a password that has not been typed yet. */
  locked?: boolean;
  /** A password is being tried. */
  unlocking?: boolean;
  sensitive?: boolean;
  nativePath?: string;
  targetFormat: string;
  options: ConversionOptions;
  /** What had been set for other formats before this one was chosen. */
  otherOptions?: Record<string, ConversionOptions>;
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
  /** Set when the conversion failed only because this program is not installed. */
  needs?: InstallableTool;
  result?: ConversionResult;
  createdAt: number;
}

export interface ConversionResult {
  /** At least one source was unlocked. Do not retain any content in history. */
  sensitive?: boolean;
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
  /** Things the user has to know about a successful result, such as content the target format cannot hold. */
  warnings?: string[];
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

/** Programs Mutabo can fetch by itself when a conversion needs them. */
export type InstallableTool = 'ffmpeg' | '7zip';

/** What Mutabo looks for on this computer. */
export type SoughtTool = InstallableTool | 'gpu' | 'ocr' | 'libreoffice';

export interface EngineCapabilities {
  ffmpegAvailable: boolean;
  ffmpegVersion?: string;
  ffmpegSource?: 'managed' | 'bundled' | 'system' | 'missing';
  ffmpegPath?: string;
  sevenZipAvailable?: boolean;
  sevenZipVersion?: string;
  sevenZipSource?: 'managed' | 'bundled' | 'system' | 'missing';
  sevenZipPath?: string;
  /** Newer versions of the programs that Mutabo has fetched. */
  updates?: Partial<Record<InstallableTool, string>>;
  ocrAvailable?: boolean;
  ocrEngine?: 'windows-ocr' | 'tesseract' | 'none';
  ocrLanguages?: string[];
  ocrNativeIssue?: string;
  libreOfficeAvailable?: boolean;
  libreOfficeVersion?: string;
  libreOfficePath?: string;
  hwEncoders?: HardwareEncoderInfo[];
  chromePdfAvailable: boolean;
  totalFormats: number;
  totalPaths: number;
  formats: FormatDefinition[];
  conversionMap: Record<string, string[]>;
  samples: SamplePreset[];
  /** Still being looked for, so what is said above about these is not known yet. Only in answers that did not wait for them. */
  looking?: SoughtTool[];
  /** Problems found at startup that the user should know about, such as a damaged settings file. */
  notices?: string[];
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

export interface UserPreset {
  id: string;
  name: string;
  description?: string;
  sourceCategories: FormatCategory[];
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
  pinToQuickOverlay: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Files that are turned into the same format, and what that can be. */
export interface QuickGroup {
  uploadIds: string[];
  targets: QuickTargetOption[];
  totalTargets: number;
}

/** Where the wheel is, in the coordinates of its window. */
export interface QuickPlace {
  x: number;
  y: number;
  /** Radius of the middle and of the whole. */
  hole: number;
  outer: number;
  /** The part of the circle that is on the screen, clockwise from the top, in radians. */
  from: number;
  sweep: number;
  /** How many targets fit. */
  room: number;
  /** The selected files are in the middle and can be seen through it. */
  around: boolean;
  /** Top of the bar, which is above or below the wheel. */
  bar: number;
  width: number;
  height: number;
}

export interface QuickOverlayPayload {
  sessionId: number;
  status: 'ready' | 'empty' | 'folders_only' | 'not_explorer' | 'incompatible' | 'error';
  messageZh?: string;
  messageEn?: string;
  source?: 'explorer' | 'desktop' | 'none';
  folderPath: string;
  files: QuickInspectFile[];
  /** All files at once, unless they have no target in common. */
  together: QuickGroup | null;
  /** One group for each kind of file. */
  apart: QuickGroup[];
  /** How many of the selected files cannot be converted at all. */
  unusable: number;
  matchingPresets?: UserPreset[];
  shortcut: string;
  holdMode: QuickHoldMode;
  place: QuickPlace;
}

// ==================== Watch Folder Automation ====================

export type WatchFilterMode = 'all' | 'category' | 'extensions';

export type WatchRuleState = 'starting' | 'watching' | 'paused' | 'folder-missing' | 'preset-missing';

export interface WatchRule {
  id: string;
  name: string;
  watchDir: string;
  outputDir?: string; // Omit => subfolder "_mutabo_out" or next to source (never triggers loop)
  enabled: boolean;
  includeSubdirs: boolean;
  filterMode: WatchFilterMode;
  categories?: FormatCategory[];
  extensions?: string[];
  /** While bound, format, options and naming follow the preset; `options` only holds this rule's own overrides. */
  presetId?: string;
  followsPreset?: boolean;
  targetFormat: string;
  options: Partial<ConversionOptions>;
  namingTemplate?: string;
  /** Only present in API responses. */
  state?: WatchRuleState;
  /** Only present in API responses: files that something stands in the way of, and are tried again by themselves. */
  waiting?: { count: number; reason: string };
  processedCount: number;
  lastTriggeredAt?: number;
  createdAt: number;
  updatedAt: number;
}

export interface WatchActivityEvent {
  id: string;
  ruleId: string;
  ruleName: string;
  sourcePath: string;
  fileName: string;
  outputName?: string;
  savedPath?: string;
  warnings?: string[];
  status: 'detected' | 'converting' | 'done' | 'error' | 'skipped';
  error?: string;
  durationMs?: number;
  sizeDeltaPercent?: number;
  timestamp: number;
}

// ==================== Visual Multi-Step Pipeline ====================

export type PipelineStepType =
  | 'image-transform'
  | 'image-convert'
  | 'images-to-pdf'
  | 'pdf-merge'
  | 'pdf-split'
  | 'pdf-compress'
  | 'ocr-extract'
  | 'media-transcode'
  | 'data-convert'
  | 'archive-pack';

export interface PipelineStep {
  id: string;
  type: PipelineStepType;
  label?: string;
  enabled?: boolean;
  targetFormat?: string;
  options?: Partial<ConversionOptions>;
  // Toolbox-specific params
  pdfPageSize?: PdfImagePageSize;
  pdfImageEncoding?: PdfImageEncoding;
  pdfImageQuality?: number;
  archiveFormat?: 'zip' | 'targz' | '7z';
  archiveName?: string;
}

export interface PipelineDefinition {
  id: string;
  name: string;
  description?: string;
  /** Only on the built-in ones. */
  nameEn?: string;
  descriptionEn?: string;
  steps: PipelineStep[];
  namingTemplate?: string;
  builtin?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface PipelineStepEvent {
  runId: string;
  stepIndex: number;
  totalSteps: number;
  stepId: string;
  stepType: PipelineStepType;
  stepLabel: string;
  /** `skipped`: the step applied to none of the files, which move on unchanged. */
  status: 'running' | 'done' | 'skipped' | 'error';
  /** How far a running step has come, once known. */
  percent?: number;
  inputCount: number;
  outputCount?: number;
  durationMs?: number;
  skippedFiles?: string[];
  message: string;
  error?: string;
}

/** What a window gets over its one event stream. */
export type LiveEvent =
  /** How far a job has come: `data` is a PipelineStepEvent, or the progress of a conversion. */
  | { type: 'progress'; id: string; data: unknown }
  /** The job is over, and its answer is ready to be fetched. */
  | { type: 'answer'; id: string }
  | { type: 'watch'; activity: WatchActivityEvent };

export interface PipelineRunResult {
  runId: string;
  pipelineName: string;
  totalDurationMs: number;
  stepSummaries: Array<{
    stepId: string;
    stepType: PipelineStepType;
    stepLabel: string;
    inputCount: number;
    outputCount: number;
    durationMs: number;
    skippedFiles: string[];
  }>;
  outputs: ConversionResult[];
  /** Inputs that no step applied to; they are not part of `outputs`. */
  skippedFiles: string[];
  /** Files that could not be converted. The others went on without them. */
  failedFiles: Array<{ name: string; error: string }>;
}

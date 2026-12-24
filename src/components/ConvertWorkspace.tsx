import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Archive,
  ArrowClockwise,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowsIn,
  CaretDown,
  Check,
  CheckCircle,
  CheckSquare,
  Code,
  DownloadSimple,
  Eye,
  FileAudio,
  FileDoc,
  FileImage,
  FilePdf,
  FileVideo,
  Files,
  FolderOpen,
  Package,
  Play,
  Plus,
  Scissors,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Square,
  StopCircle,
  Tag,
  Trash,
  UploadSimple,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {
  ConversionOptions,
  FormatCategory,
  FormatDefinition,
  HardwareEncoderInfo,
  PdfImageEncoding,
  PdfImagePageSize,
  UploadedFileItem,
  UserPreset,
} from '../../shared/types';
import {
  DEFAULT_NAMING_TEMPLATE,
  NAMING_TEMPLATE_PRESETS,
  formatOutputFilename,
} from '../../shared/namingTemplate';
import type { OutputMode } from '../hooks/useConverter';
import type { Lang } from '../i18n/strings';
import { FORMAT_SHORT_TAG, formatBytes, formatDelta, formatMetaLine } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { AnimatedCheckmark, EASE_EXPO_OUT, SPRING_FLUID } from '../utils/motionConfig';
import { ParameterConsole } from './ParameterConsole';

interface ConvertWorkspaceProps {
  items: UploadedFileItem[];
  selectedId: string | null;
  conversionMap: Record<string, string[]>;
  formatById: Record<string, FormatDefinition>;
  hwEncoders?: HardwareEncoderInfo[];
  totalFormats: number;
  isGlobalDragging: boolean;
  uploading: boolean;
  pdfToolboxBusy?: 'merge' | 'images-to-pdf' | null;
  preferredTarget: string | null;
  outputMode: OutputMode;
  customOutputDir: string;
  defaultOutputDir: string;
  namingTemplate?: string;
  userPresets?: UserPreset[];
  quickShortcut?: string;
  lang: Lang;
  onSelect: (id: string) => void;
  onSelectTarget: (itemId: string, targetFormat: string) => void;
  onUpdateOptions: (itemId: string, patch: Partial<ConversionOptions>) => void;
  onApplyPreset?: (
    preset: Pick<UserPreset, 'name' | 'targetFormat' | 'options' | 'sourceCategories' | 'namingTemplate'>,
    scope: 'item' | 'category',
    itemId: string
  ) => void;
  onCreatePreset?: (input: {
    name: string;
    description?: string;
    sourceCategories: FormatCategory[];
    targetFormat: string;
    options: Partial<ConversionOptions>;
    namingTemplate?: string;
    pinToQuickOverlay: boolean;
  }) => Promise<void> | void;
  onDeletePreset?: (id: string) => Promise<void> | void;
  onRemove: (id: string) => void;
  onMoveItem?: (id: string, direction: 'up' | 'down') => void;
  onClearAll: () => void;
  onConvertSingle: (item: UploadedFileItem) => void;
  onCancelSingle: (itemId: string) => void;
  onConvertAll: () => void;
  onReconvertAll: () => void;
  onInspect: (item: UploadedFileItem) => void;
  onChainBack: (jobId: string) => void;
  onRevealOutput: (item: UploadedFileItem) => void;
  onSaveOutput: (item: UploadedFileItem) => void;
  onOpenOutputDir: () => void;
  onDownloadZip: () => void;
  onMergePdfs?: (itemIds: string[]) => void;
  onCombineImagesToPdf?: (
    itemIds: string[],
    opts: { pageSize: PdfImagePageSize; quality: number; imageEncoding: PdfImageEncoding }
  ) => void;
  onChangeOutputMode: (mode: OutputMode) => void;
  onChangeNamingTemplate?: (template: string) => void;
  onPickOutputFolder: () => void;
  onClearPreferredTarget: () => void;
  onBrowseFiles: () => void;
  onDropFiles: (files: FileList | File[]) => void;
  onOpenPasteModal: () => void;
  onLoadBatchDemo: () => void;
}

function CategoryGlyph({ category, size = 22 }: { category: FormatCategory; size?: number }) {
  switch (category) {
    case 'image':
      return <FileImage size={size} weight="duotone" />;
    case 'video':
      return <FileVideo size={size} weight="duotone" />;
    case 'audio':
      return <FileAudio size={size} weight="duotone" />;
    case 'archive':
      return <Archive size={size} weight="duotone" />;
    case 'data':
    case 'code':
      return <Code size={size} weight="duotone" />;
    default:
      return <FileDoc size={size} weight="duotone" />;
  }
}

interface TargetGroup {
  key: string;
  title: string;
  items: FormatDefinition[];
}

function groupValidTargets(
  sourceFormat: string,
  sourceCategory: FormatCategory,
  targetIds: string[],
  formatById: Record<string, FormatDefinition>,
  lang: Lang
): TargetGroup[] {
  const defs = targetIds
    .map((id) => formatById[id])
    .filter((f): f is FormatDefinition => Boolean(f));

  if (sourceCategory === 'image') {
    const commonIds = new Set(['webp', 'png', 'jpg', 'avif', 'gif', 'ico']);
    const proIds = new Set(['tiff', 'bmp', 'tga', 'ppm', 'qoi', 'jp2']);
    const docVecIds = new Set(['pdf', 'svg']);
    const ocrIds = new Set(['txt', 'md', 'docx']);
    const videoIds = new Set(['mp4', 'webm', 'mov', 'mkv', 'apng']);
    const devIds = new Set(['ascii', 'base64', 'datauri', 'hash']);

    return [
      { key: 'common', title: lang === 'zh' ? '常用图像格式' : 'Common Images', items: defs.filter((f) => commonIds.has(f.id)) },
      { key: 'pro', title: lang === 'zh' ? '无损与专业位图' : 'Lossless & Pro Raster', items: defs.filter((f) => proIds.has(f.id)) },
      { key: 'docvec', title: lang === 'zh' ? '文档与矢量封装' : 'Document & Vector', items: defs.filter((f) => docVecIds.has(f.id)) },
      { key: 'ocr', title: lang === 'zh' ? '离线 OCR 文字识别' : 'Offline OCR Text Extraction', items: defs.filter((f) => ocrIds.has(f.id)) },
      { key: 'vid', title: lang === 'zh' ? '转为视频与动图' : 'Video & Animation', items: defs.filter((f) => videoIds.has(f.id)) },
      { key: 'dev', title: lang === 'zh' ? '开发者编码' : 'Developer Encoding', items: defs.filter((f) => devIds.has(f.id)) },
    ].filter((g) => g.items.length > 0);
  }

  if (sourceCategory === 'video') {
    const animIds = new Set(['gif', 'webp', 'apng']);
    return [
      { key: 'video', title: lang === 'zh' ? '视频格式' : 'Video Formats', items: defs.filter((f) => f.category === 'video' && !animIds.has(f.id)) },
      { key: 'anim', title: lang === 'zh' ? '动态图像' : 'Animated Images', items: defs.filter((f) => animIds.has(f.id)) },
      { key: 'audio', title: lang === 'zh' ? '提取音频轨' : 'Extract Audio Track', items: defs.filter((f) => f.category === 'audio') },
      { key: 'frame', title: lang === 'zh' ? '提取视频画面帧' : 'Extract Video Frame', items: defs.filter((f) => f.category === 'image' && !animIds.has(f.id)) },
    ].filter((g) => g.items.length > 0);
  }

  if (sourceCategory === 'audio') {
    const losslessIds = new Set(['wav', 'flac', 'aiff']);
    return [
      { key: 'compressed', title: lang === 'zh' ? '通用与高压缩音频' : 'Standard & Compact Audio', items: defs.filter((f) => !losslessIds.has(f.id)) },
      { key: 'lossless', title: lang === 'zh' ? '无损母带音频' : 'Lossless Studio Audio', items: defs.filter((f) => losslessIds.has(f.id)) },
    ].filter((g) => g.items.length > 0);
  }

  if (sourceFormat === 'pdf' || sourceFormat === 'html') {
    return [
      { key: 'doc', title: lang === 'zh' ? '文档与文本格式' : 'Documents & Text', items: defs.filter((f) => f.category === 'document' || f.category === 'data') },
      { key: 'img', title: lang === 'zh' ? '渲染为高清图片' : 'Render as Images', items: defs.filter((f) => f.category === 'image') },
    ].filter((g) => g.items.length > 0);
  }

  if (sourceCategory === 'data') {
    const configIds = new Set(['json', 'yaml', 'toml', 'xml', 'ndjson', 'ini', 'env']);
    const tableDocIds = new Set(['xlsx', 'csv', 'tsv', 'html', 'md', 'pdf', 'txt']);
    const codeIds = new Set(['sql', 'ts']);
    return [
      { key: 'cfg', title: lang === 'zh' ? '结构化数据与配置' : 'Structured Data & Config', items: defs.filter((f) => configIds.has(f.id)) },
      { key: 'tbl', title: lang === 'zh' ? '电子表格与文档导出' : 'Spreadsheets & Reports', items: defs.filter((f) => tableDocIds.has(f.id)) },
      { key: 'code', title: lang === 'zh' ? '数据库与代码生成' : 'Code Generation', items: defs.filter((f) => codeIds.has(f.id)) },
    ].filter((g) => g.items.length > 0);
  }

  if (['srt', 'vtt', 'ass'].includes(sourceFormat)) {
    const subIds = new Set(['srt', 'vtt', 'ass']);
    return [
      { key: 'sub', title: lang === 'zh' ? '字幕格式互转' : 'Subtitle Formats', items: defs.filter((f) => subIds.has(f.id)) },
      { key: 'exp', title: lang === 'zh' ? '台本与表格导出' : 'Transcript & Data', items: defs.filter((f) => !subIds.has(f.id)) },
    ].filter((g) => g.items.length > 0);
  }

  return [{ key: 'all', title: lang === 'zh' ? '可转换目标格式' : 'Available Formats', items: defs }];
}

export function ConvertWorkspace({
  items,
  selectedId,
  conversionMap,
  formatById,
  hwEncoders = [],
  totalFormats,
  isGlobalDragging,
  uploading,
  pdfToolboxBusy = null,
  preferredTarget,
  outputMode,
  customOutputDir,
  defaultOutputDir,
  namingTemplate = DEFAULT_NAMING_TEMPLATE,
  userPresets = [],
  quickShortcut,
  lang,
  onSelect,
  onSelectTarget,
  onUpdateOptions,
  onApplyPreset,
  onCreatePreset,
  onDeletePreset,
  onRemove,
  onMoveItem,
  onClearAll,
  onConvertSingle,
  onCancelSingle,
  onConvertAll,
  onReconvertAll,
  onInspect,
  onChainBack,
  onRevealOutput,
  onSaveOutput,
  onOpenOutputDir,
  onDownloadZip,
  onMergePdfs,
  onCombineImagesToPdf,
  onChangeOutputMode,
  onChangeNamingTemplate,
  onPickOutputFolder,
  onClearPreferredTarget,
  onBrowseFiles,
  onDropFiles,
  onOpenPasteModal,
  onLoadBatchDemo,
}: ConvertWorkspaceProps) {
  const fallbackInputRef = useRef<HTMLInputElement>(null);
  const [localDrag, setLocalDrag] = useState(false);
  const [saveMenuOpen, setSaveMenuOpen] = useState(false);
  const [namingMenuOpen, setNamingMenuOpen] = useState(false);
  const [imgPdfMenuOpen, setImgPdfMenuOpen] = useState(false);
  const [imgPdfPageSize, setImgPdfPageSize] = useState<PdfImagePageSize>('A4');
  const [imgPdfPreset, setImgPdfPreset] = useState<'high' | 'compact' | 'lossless'>('high');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [advancedOpenId, setAdvancedOpenId] = useState<string | null>(null);
  const [expandedCardId, setExpandedCardId] = useState<string | null>(null);

  const activeDrag = isGlobalDragging || localDrag;

  const triggerBrowse = () => {
    soundEngine.playClick(540);
    if (window.morphoDesktop) onBrowseFiles();
    else fallbackInputRef.current?.click();
  };

  const pendingCount = items.filter((i) => i.status === 'idle' || i.status === 'error' || i.paramsDirty).length;
  const convertingCount = items.filter((i) => i.status === 'converting' || i.status === 'queued').length;
  const doneCount = items.filter((i) => i.status === 'done' && !i.paramsDirty).length;

  const pdfItems = items.filter((i) => i.sourceFormat === 'pdf');
  const imageItems = items.filter((i) => i.category === 'image');
  const hasBatchPdfMerge = pdfItems.length >= 2;
  const hasBatchImagePdf = imageItems.length >= 2;
  const checkedPdfItems = pdfItems.filter((i) => checkedIds.has(i.id));
  const checkedImageItems = imageItems.filter((i) => checkedIds.has(i.id));
  const mergeCandidatePdfs = checkedPdfItems.length > 0 ? checkedPdfItems : pdfItems;
  const combineCandidateImages = checkedImageItems.length > 0 ? checkedImageItems : imageItems;

  const toggleChecked = (id: string) => {
    soundEngine.playClick(560);
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Prune stale checked IDs when queue items change
  useEffect(() => {
    const valid = new Set(items.map((i) => i.id));
    setCheckedIds((prev) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (valid.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [items]);

  // Keep newly selected / newly added pending file expanded; auto-collapse pickers when entire batch finishes!
  useEffect(() => {
    if (items.length === 0) {
      setExpandedCardId(null);
      return;
    }
    if (pendingCount === 0 && convertingCount === 0 && doneCount > 0) {
      setExpandedCardId(null);
      return;
    }
    const target = selectedId && items.some((i) => i.id === selectedId) ? selectedId : items[0]?.id ?? null;
    setExpandedCardId(target);
  }, [selectedId, items.length, pendingCount, convertingCount, doneCount]);

  const saveSummary =
    outputMode === 'source'
      ? lang === 'zh'
        ? '源文件同目录'
        : 'Same as source'
      : outputMode === 'custom' && customOutputDir
        ? customOutputDir.split(/[\\/]/).pop() || customOutputDir
        : defaultOutputDir.split(/[\\/]/).pop() || 'Morpho Output';

  const normalizedNamingTemplate = namingTemplate.trim() || DEFAULT_NAMING_TEMPLATE;
  const isCustomNaming = normalizedNamingTemplate !== DEFAULT_NAMING_TEMPLATE;
  const sampleItem = items[0];
  const namingPreview = formatOutputFilename(normalizedNamingTemplate, {
    originalName: sampleItem?.originalName || 'poster.png',
    targetExt: sampleItem?.targetFormat || 'webp',
    sourceFormat: sampleItem?.sourceFormat || 'png',
    width: sampleItem?.metadata?.width ?? 1920,
    height: sampleItem?.metadata?.height ?? 1080,
    seq: 1,
  });

  const getSelfFormatLabel = (fmt: FormatDefinition): string => {
    if (fmt.id === 'pdf') {
      return lang === 'zh' ? '压缩 / 拆分' : 'Compress / Split';
    }
    if (['wav', 'flac', 'aiff'].includes(fmt.id)) {
      return lang === 'zh' ? '重采样 / 调谐' : 'Resample / Tune';
    }
    if (fmt.category === 'image') {
      return lang === 'zh' ? '画质 / 尺寸优化' : 'Optimize';
    }
    if (fmt.category === 'video') {
      return lang === 'zh' ? '转码 / 压缩' : 'Transcode';
    }
    if (fmt.category === 'audio') {
      return lang === 'zh' ? '码率 / 响度调谐' : 'Re-encode';
    }
    return lang === 'zh' ? '格式化整理' : 'Format';
  };

  // ==================== EMPTY STATE (Serene OpenAI x Apple Focus) ====================
  if (items.length === 0) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center overflow-y-auto px-8 py-10">
        <input
          ref={fallbackInputRef}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) {
              onDropFiles(e.target.files);
              e.target.value = '';
            }
          }}
        />

        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={SPRING_FLUID}
          className="w-full max-w-[740px] space-y-8"
        >
          {/* Calm Editorial Header */}
          <div className="text-center space-y-2.5">
            {preferredTarget && (
              <motion.div
                initial={{ opacity: 0, scale: 0.94 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={SPRING_FLUID}
                className="mb-3 inline-flex items-center gap-2 rounded-full border border-[var(--accent-border)] bg-[var(--accent-soft)] px-3.5 py-1 text-[13px] font-medium text-[var(--accent)]"
              >
                <span>
                  {lang === 'zh' ? '已预设目标格式：' : 'Preset Target: '}
                  <strong className="font-mono-tech">{preferredTarget.toUpperCase()}</strong>
                </span>
                <button
                  type="button"
                  onClick={onClearPreferredTarget}
                  className="rounded-full p-0.5 hover:bg-black/10 cursor-pointer"
                  aria-label="Clear preset target"
                >
                  <X size={13} />
                </button>
              </motion.div>
            )}
            <h1 className="font-display text-[30px] font-bold tracking-tight text-[var(--ink)]">
              {lang === 'zh' ? '拖入文件，自动识别格式' : 'Drop any file to convert'}
            </h1>
            <p className="mx-auto max-w-[54ch] text-[15px] leading-relaxed text-[var(--ink-2)]">
              {lang === 'zh' ? (
                <>
                  主动解析文件真实格式，完整呈现所有真实可转换的目标格式。
                  <br />
                  选定目标后一键本地直出，全程零云端上传。
                </>
              ) : (
                'Automatically detects true file format via binary headers and shows every genuinely convertible target format locally.'
              )}
            </p>
          </div>

          {/* Tactile Drop Sanctuary */}
          <motion.div
            onDragOver={(e) => {
              e.preventDefault();
              setLocalDrag(true);
            }}
            onDragLeave={() => setLocalDrag(false)}
            onDrop={() => {
              // File ingestion is handled centrally by App.tsx's window drop listener
              setLocalDrag(false);
            }}
            animate={activeDrag ? { scale: 1.012 } : { scale: 1 }}
            transition={SPRING_FLUID}
            onClick={triggerBrowse}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                triggerBrowse();
              }
            }}
            className={`group relative flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed px-10 py-14 text-center transition-all duration-200 ${
              activeDrag
                ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                : 'border-[var(--border-strong)] bg-[var(--bg-panel)] hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface)]/75'
            }`}
          >
            <div className="relative mb-5 flex h-15 w-15 items-center justify-center">
              <span
                className={`absolute inset-0 rounded-2xl border transition-all duration-300 ${
                  activeDrag
                    ? 'morpho-radar-ring border-[var(--accent)]/55'
                    : 'border-transparent group-hover:scale-110 group-hover:border-[var(--accent)]/25'
                }`}
              />
              <motion.div
                animate={activeDrag ? { y: -3, scale: 1.05 } : { y: 0, scale: 1 }}
                transition={SPRING_FLUID}
                className={`relative flex h-14 w-14 items-center justify-center rounded-2xl border transition-colors ${
                  activeDrag
                    ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-sm'
                    : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] shadow-xs group-hover:border-[var(--accent-border)] group-hover:text-[var(--accent)]'
                }`}
              >
                <UploadSimple size={26} weight="regular" />
              </motion.div>
            </div>

            <p className="text-[17px] font-semibold text-[var(--ink)]">
              {activeDrag
                ? lang === 'zh'
                  ? '松开鼠标，立即识别并载入'
                  : 'Release to detect and load files'
                : lang === 'zh'
                  ? '将任意文件拖放到此处，或点击浏览'
                  : 'Drag files here, or click to browse'}
            </p>

            <p className="mt-1.5 text-[13.5px] text-[var(--ink-3)]">
              {lang === 'zh'
                ? '支持图片、视频、音频、PDF 与办公文档、表格数据、字幕及 7z/RAR/ZIP 压缩包'
                : 'Images, video, audio, PDF & office docs, spreadsheets, subtitles, and 7z/RAR/ZIP archives'}
            </p>

            <div
              onClick={(e) => e.stopPropagation()}
              className="mt-7 flex flex-wrap items-center justify-center gap-3"
            >
              <motion.button
                whileTap={{ scale: 0.97 }}
                type="button"
                disabled={uploading}
                onClick={triggerBrowse}
                className="desk-btn-primary flex h-11 items-center gap-2.5 rounded-full px-7 text-[15px] font-medium cursor-pointer"
              >
                <FolderOpen size={18} />
                <span>
                  {uploading
                    ? lang === 'zh'
                      ? '正在识别...'
                      : 'Analyzing...'
                    : lang === 'zh'
                      ? '选择本地文件'
                      : 'Choose Files'}
                </span>
              </motion.button>

              <motion.button
                whileTap={{ scale: 0.97 }}
                type="button"
                onClick={() => {
                  soundEngine.playClick(560);
                  onOpenPasteModal();
                }}
                className="desk-btn flex h-11 items-center gap-2 rounded-full px-5 text-[14px] font-medium cursor-pointer"
              >
                <Code size={17} />
                <span>{lang === 'zh' ? '粘贴文本或代码' : 'Paste Text / Code'}</span>
              </motion.button>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-[12.5px] text-[var(--ink-3)]">
              <span>{lang === 'zh' ? '也可按' : 'Press'}</span>
              <kbd className="kbd-chip">Ctrl+V</kbd>
              <span>{lang === 'zh' ? '粘贴剪贴板内容' : 'to paste'}</span>
              {quickShortcut && (
                <>
                  <span className="mx-1 text-[var(--border-strong)]">·</span>
                  <span>{lang === 'zh' ? '资源管理器选中文件按住' : 'Or in Explorer hold'}</span>
                  <kbd className="kbd-chip">{quickShortcut}</kbd>
                  <span>{lang === 'zh' ? '原地快转' : 'to quick-convert'}</span>
                </>
              )}
            </div>
          </motion.div>

          {/* Calm Quiet Footer Facts + One Unobtrusive Sample Trigger */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-[var(--border)] pt-5 text-[13px] text-[var(--ink-3)]">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
              <span className="flex items-center gap-1.5">
                <ShieldCheck size={16} className="text-[var(--success)]" />
                <span>{lang === 'zh' ? '二进制文件头主动识别' : 'Magic-byte detection'}</span>
              </span>
              <span>
                {lang === 'zh'
                  ? `${totalFormats} 种格式 · 离线 OCR · 流水线 · 监控目录`
                  : `${totalFormats} formats · Offline OCR · Pipelines · Watch Folders`}
              </span>
            </div>

            <motion.button
              whileTap={{ scale: 0.97 }}
              type="button"
              disabled={uploading}
              onClick={onLoadBatchDemo}
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] font-medium text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] transition-colors cursor-pointer"
            >
              <Sparkle size={14} className="text-[var(--accent)]" />
              <span>{lang === 'zh' ? '载入示例文件体验' : 'Try sample files'}</span>
            </motion.button>
          </div>
        </motion.div>
      </div>
    );
  }

  // ==================== ACTIVE CONVERSION WORKSPACE ====================
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setLocalDrag(true);
      }}
      onDragLeave={() => setLocalDrag(false)}
      onDrop={() => {
        // File ingestion is handled centrally by App.tsx's window drop listener
        setLocalDrag(false);
      }}
      className={`relative flex h-full flex-col overflow-hidden ${
        activeDrag ? 'ring-2 ring-inset ring-[var(--accent)]' : ''
      }`}
    >
      <input
        ref={fallbackInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) {
            onDropFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Scrollable Centered File Stage (stable scrollbar gutter prevents any horizontal shift on expand) */}
      <div className="flex-1 overflow-y-auto px-8 py-6 [scrollbar-gutter:stable]">
        <div className="mx-auto max-w-[940px] space-y-5 pb-6">
          {/* Clean Workspace Action Header */}
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <h1 className="font-display text-[22px] font-bold tracking-tight text-[var(--ink)]">
                {lang === 'zh' ? '格式转换' : 'Convert Files'}
              </h1>
              <span
                className={`font-mono-tech inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12.5px] font-medium ${
                  doneCount === items.length && items.length > 0
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : 'bg-[var(--bg-surface)] text-[var(--ink-2)]'
                }`}
              >
                {doneCount === items.length && items.length > 0 && <Check size={12} weight="bold" />}
                {doneCount}/{items.length}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Inline Save Destination Dropdown */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick(540);
                    setNamingMenuOpen(false);
                    setSaveMenuOpen((v) => !v);
                  }}
                  className="desk-btn flex h-9.5 items-center gap-2 rounded-full px-3.5 text-[13px] font-medium cursor-pointer"
                >
                  <FolderOpen size={16} className="text-[var(--accent)]" />
                  <span className="text-[var(--ink-3)]">{lang === 'zh' ? '保存至' : 'Save to'}</span>
                  <span className="max-w-[140px] truncate text-[var(--ink)]">{saveSummary}</span>
                  <CaretDown size={13} className="text-[var(--ink-3)]" />
                </button>

                {saveMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setSaveMenuOpen(false)} />
                    <div className="desk-toast absolute right-0 top-11 z-30 w-72 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onChangeOutputMode('source');
                          setSaveMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-[13px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <div>
                          <p className="font-medium text-[var(--ink)]">
                            {lang === 'zh' ? '源文件同目录' : 'Same folder as source'}
                          </p>
                          <p className="text-[11.5px] text-[var(--ink-3)]">
                            {lang === 'zh' ? '转换结果直接保存在原文件旁边' : 'Save right next to original file'}
                          </p>
                        </div>
                        {outputMode === 'source' && <Check size={16} className="text-[var(--accent)] shrink-0" />}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          onChangeOutputMode('default');
                          setSaveMenuOpen(false);
                        }}
                        className="flex w-full items-center justify-between rounded-lg px-3 py-2.5 text-left text-[13px] hover:bg-[var(--bg-hover)] cursor-pointer"
                      >
                        <div className="min-w-0 pr-2">
                          <p className="font-medium text-[var(--ink)]">
                            {lang === 'zh' ? '默认输出文件夹' : 'Default output folder'}
                          </p>
                          <p className="truncate font-mono-tech text-[11px] text-[var(--ink-3)]">
                            {defaultOutputDir || 'Documents\\Morpho Output'}
                          </p>
                        </div>
                        {outputMode === 'default' && <Check size={16} className="text-[var(--accent)] shrink-0" />}
                      </button>

                      <div className="my-1 border-t border-[var(--border)]" />

                      <button
                        type="button"
                        onClick={() => {
                          setSaveMenuOpen(false);
                          onPickOutputFolder();
                        }}
                        className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)] cursor-pointer"
                      >
                        <FolderOpen size={16} />
                        <span>{lang === 'zh' ? '选择自定义保存文件夹...' : 'Choose custom folder...'}</span>
                      </button>
                    </div>
                  </>
                )}
              </div>

              {/* Inline Batch Output Naming Template Dropdown */}
              {onChangeNamingTemplate && (
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => {
                      soundEngine.playClick(540);
                      setSaveMenuOpen(false);
                      setNamingMenuOpen((v) => !v);
                    }}
                    title={lang === 'zh' ? '批量输出文件名模板' : 'Batch output naming template'}
                    className={`desk-btn flex h-9.5 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium cursor-pointer ${
                      isCustomNaming ? 'border-[var(--accent)] text-[var(--accent)]' : ''
                    }`}
                  >
                    <Tag size={15} className={isCustomNaming ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'} />
                    <span className={isCustomNaming ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'}>
                      {lang === 'zh' ? '命名' : 'Name'}
                    </span>
                    {isCustomNaming && (
                      <span className="max-w-[116px] truncate font-mono-tech text-[11.5px] text-[var(--ink)]">
                        {normalizedNamingTemplate}
                      </span>
                    )}
                    <CaretDown size={13} className="text-[var(--ink-3)]" />
                  </button>

                  {namingMenuOpen && (
                    <>
                      <div className="fixed inset-0 z-20" onClick={() => setNamingMenuOpen(false)} />
                      <div className="desk-toast absolute right-0 top-11 z-30 w-80 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                            {lang === 'zh' ? '批量输出命名模板' : 'Output Naming Template'}
                          </span>
                          {isCustomNaming && (
                            <button
                              type="button"
                              onClick={() => {
                                soundEngine.playClick(480);
                                onChangeNamingTemplate(DEFAULT_NAMING_TEMPLATE);
                              }}
                              className="text-[11.5px] font-medium text-[var(--accent)] hover:underline cursor-pointer"
                            >
                              {lang === 'zh' ? '恢复默认' : 'Reset'}
                            </button>
                          )}
                        </div>

                        <input
                          type="text"
                          value={namingTemplate}
                          onChange={(e) => onChangeNamingTemplate(e.target.value)}
                          placeholder="{name}_{width}x{height}"
                          className="desk-input w-full rounded-lg px-2.5 py-1.5 font-mono-tech text-[12px]"
                        />

                        <div className="rounded-lg bg-[var(--bg-surface)] px-2.5 py-1.5">
                          <span className="block text-[10.5px] text-[var(--ink-3)]">
                            {lang === 'zh' ? '输出预览' : 'Preview'}
                          </span>
                          <span className="block truncate font-mono-tech text-[12px] text-[var(--ink)]">
                            {namingPreview}
                          </span>
                        </div>

                        <div className="space-y-1">
                          {NAMING_TEMPLATE_PRESETS.map((preset) => {
                            const active = normalizedNamingTemplate === preset.template;
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                onClick={() => {
                                  soundEngine.playClick(560);
                                  onChangeNamingTemplate(preset.template);
                                  setNamingMenuOpen(false);
                                }}
                                className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[12px] cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                                    : 'text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                                }`}
                              >
                                <span className="font-medium">
                                  {lang === 'zh' ? preset.labelZh : preset.labelEn}
                                </span>
                                <span className="font-mono-tech text-[11px] text-[var(--ink-3)]">
                                  {preset.template}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={uploading}
                onClick={triggerBrowse}
                className="desk-btn flex h-9.5 items-center gap-1.5 rounded-full px-4 text-[13px] font-medium cursor-pointer"
              >
                <Plus size={15} />
                <span>{lang === 'zh' ? '添加文件' : 'Add Files'}</span>
              </button>

              <button
                type="button"
                onClick={onClearAll}
                className="desk-ghost flex h-9.5 items-center gap-1.5 rounded-full px-3 text-[13px] hover:text-[var(--danger)] cursor-pointer"
              >
                <Trash size={15} />
                <span>{lang === 'zh' ? '清空' : 'Clear'}</span>
              </button>
            </div>
          </div>

          {/* Spacious File Cards */}
          <div className="space-y-3.5">
            <AnimatePresence initial={false}>
              {items.map((item, idx) => {
                const isExpanded = item.id === expandedCardId;
                const validTargetIds = conversionMap[item.sourceFormat] || [];
                const targetGroups = groupValidTargets(
                  item.sourceFormat,
                  item.category,
                  validTargetIds,
                  formatById,
                  lang
                );
                const metaLine = formatMetaLine(item.metadata);
                const delta = item.result
                  ? formatDelta(item.result.sizeDeltaPercent, item.sourceFormat, item.result.outputFormat)
                  : null;
                const savedFolderName = item.result?.savedPath
                  ? item.result.savedPath.split(/[\\/]/).slice(-2, -1)[0] || ''
                  : '';
                const isPreviewableImage =
                  item.category === 'image' &&
                  ['png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico'].includes(item.sourceFormat);
                const isAdvancedOpen = advancedOpenId === item.id;
                const srcDef = formatById[item.sourceFormat];
                const tgtDef = formatById[item.targetFormat];
                const isSelectableForPdfToolbox =
                  (hasBatchPdfMerge && item.sourceFormat === 'pdf') ||
                  (hasBatchImagePdf && item.category === 'image');
                const isChecked = checkedIds.has(item.id);
                const targetPillLabel =
                  item.sourceFormat === 'pdf' && item.targetFormat === 'pdf'
                    ? item.options.pdfOperation === 'split'
                      ? lang === 'zh'
                        ? 'PDF 拆分'
                        : 'PDF Split'
                      : lang === 'zh'
                        ? 'PDF 压缩'
                        : 'PDF Compress'
                    : tgtDef?.label || item.targetFormat.toUpperCase();

                const toggleExpand = () => {
                  soundEngine.playClick(520);
                  onSelect(item.id);
                  setExpandedCardId((prev) => (prev === item.id ? null : item.id));
                };

                return (
                  <motion.div
                    key={item.id}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, height: 0, marginTop: 0, marginBottom: 0 }}
                    transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
                    className={`desk-card overflow-hidden rounded-2xl transition-colors duration-200 ${
                      isChecked
                        ? 'border-[var(--accent-border)]'
                        : isExpanded
                          ? 'border-[var(--border-strong)]'
                          : ''
                    }`}
                  >
                    {/* File Card Header Row (wraps gracefully on narrow/980px viewports so filename never collapses) */}
                    <div
                      onClick={toggleExpand}
                      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-5 py-4 cursor-pointer hover:bg-[var(--bg-panel)]/65 transition-colors"
                    >
                      {/* Left: Optional Batch Checkbox/Order + Icon / Thumb + Filename + Clean Single-Line Metadata */}
                      <div className="flex min-w-[240px] flex-1 items-center gap-3.5">
                        {isSelectableForPdfToolbox && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="flex shrink-0 items-center gap-1"
                          >
                            <button
                              type="button"
                              onClick={() => toggleChecked(item.id)}
                              aria-label={lang === 'zh' ? '勾选用于 PDF 合并' : 'Select for PDF toolbox'}
                              title={lang === 'zh' ? '勾选此文件用于批量 PDF 合并 / 多图合 PDF' : 'Select for batch PDF merge'}
                              className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              {isChecked ? (
                                <CheckSquare size={18} weight="fill" className="text-[var(--accent)]" />
                              ) : (
                                <Square size={18} />
                              )}
                            </button>
                            {onMoveItem && items.length >= 2 && (
                              <div className="flex flex-col">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => onMoveItem(item.id, 'up')}
                                  aria-label={lang === 'zh' ? '上移顺序' : 'Move up'}
                                  title={lang === 'zh' ? '上移合并顺序' : 'Move up in merge order'}
                                  className="flex h-4 w-5 items-center justify-center rounded text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-25 cursor-pointer"
                                >
                                  <ArrowUp size={11} />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === items.length - 1}
                                  onClick={() => onMoveItem(item.id, 'down')}
                                  aria-label={lang === 'zh' ? '下移顺序' : 'Move down'}
                                  title={lang === 'zh' ? '下移合并顺序' : 'Move down in merge order'}
                                  className="flex h-4 w-5 items-center justify-center rounded text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] disabled:opacity-25 cursor-pointer"
                                >
                                  <ArrowDown size={11} />
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                        <div className="relative h-12 w-12 shrink-0">
                          <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)]">
                            {isPreviewableImage && item.previewUrl ? (
                              <img
                                src={item.previewUrl}
                                alt={item.originalName}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <CategoryGlyph category={item.category} size={23} />
                            )}
                          </div>
                          {item.status === 'done' && !item.paramsDirty && (
                            <span className="absolute -right-1 -bottom-1 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--bg-canvas)] text-[var(--success)] ring-2 ring-[var(--bg-canvas)]">
                              <AnimatedCheckmark size={18} />
                            </span>
                          )}
                        </div>

                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <h3 className="truncate text-[15px] font-semibold text-[var(--ink)]">
                              {item.originalName}
                            </h3>
                            <span className="font-mono-tech shrink-0 inline-flex items-center rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--ink)] border border-[var(--border)]">
                              {srcDef?.label || item.sourceFormat.toUpperCase()}
                            </span>
                            {item.detection?.extensionMismatch && (
                              <span className="shrink-0 inline-flex items-center gap-1 rounded-md bg-[var(--warning-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--warning)]">
                                {lang === 'zh'
                                  ? `真实格式 ${item.sourceFormat.toUpperCase()}（原后缀 .${item.detection.originalExtension}）`
                                  : `True format ${item.sourceFormat.toUpperCase()} (was .${item.detection.originalExtension})`}
                              </span>
                            )}
                          </div>

                          {/* Razor-Sharp Single-Line Metadata (Never orphans delta or puts '· ->') */}
                          {item.status === 'done' && item.result ? (
                            <div className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12.5px] text-[var(--ink-3)]">
                              <span className="font-mono-tech shrink-0 text-[var(--ink-2)]">
                                {formatBytes(item.size)} →{' '}
                                <strong className="font-semibold text-[var(--ink)]">
                                  {formatBytes(item.result.outputSize)}
                                </strong>
                              </span>
                              {delta && (
                                <span
                                  className={`font-mono-tech shrink-0 font-semibold ${
                                    delta.tone === 'good' ? 'text-[var(--success)]' : 'text-[var(--ink-2)]'
                                  }`}
                                >
                                  ({delta.text})
                                </span>
                              )}
                              {metaLine && (
                                <>
                                  <span className="shrink-0 opacity-50">·</span>
                                  <span className="font-mono-tech shrink-0">{metaLine}</span>
                                </>
                              )}
                              {savedFolderName && (
                                <>
                                  <span className="shrink-0 opacity-50">·</span>
                                  <span className="truncate" title={item.result.savedPath}>
                                    {lang === 'zh' ? `已保存至 ${savedFolderName}` : `Saved in ${savedFolderName}`}
                                  </span>
                                </>
                              )}
                            </div>
                          ) : (
                            <div className="flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[12.5px] text-[var(--ink-3)]">
                              <span className="font-mono-tech shrink-0">{formatBytes(item.size)}</span>
                              {metaLine && (
                                <>
                                  <span className="shrink-0 opacity-50">·</span>
                                  <span className="font-mono-tech shrink-0">{metaLine}</span>
                                </>
                              )}
                              {item.detection && (
                                <>
                                  <span className="shrink-0 opacity-50">·</span>
                                  <span className="truncate text-[var(--ink-2)]" title={lang === 'zh' ? item.detection.detailZh : item.detection.detailEn}>
                                    {lang === 'zh' ? item.detection.detailZh : item.detection.detailEn}
                                  </span>
                                </>
                              )}
                            </div>
                          )}

                          {item.status === 'error' && item.error && (
                            <p className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--danger)]">
                              <WarningCircle size={15} weight="fill" />
                              <span>{item.error}</span>
                            </p>
                          )}

                          {item.status === 'done' &&
                            item.result?.warnings?.map((warning) => (
                              <p key={warning} className="flex items-start gap-1.5 text-[12.5px] text-[var(--warning)]">
                                <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0" />
                                <span>{warning}</span>
                              </p>
                            ))}
                        </div>
                      </div>

                      {/* Right: Clear Format Pill + Contextual Actions */}
                      <div
                        onClick={(e) => e.stopPropagation()}
                        className="ml-auto flex shrink-0 flex-wrap items-center gap-2"
                      >
                        <button
                          type="button"
                          onClick={toggleExpand}
                          className={`flex h-9.5 items-center gap-2 rounded-xl border px-3.5 text-[13.5px] font-medium transition-colors cursor-pointer ${
                            isExpanded
                              ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--ink)] hover:bg-[var(--bg-hover)]'
                          }`}
                        >
                          <span className="text-[12px] opacity-75">{lang === 'zh' ? '转为' : 'To'}</span>
                          <span className="font-mono-tech font-semibold">
                            {targetPillLabel}
                          </span>
                          <CaretDown
                            size={13}
                            className={`transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                              isExpanded ? 'rotate-180' : ''
                            }`}
                          />
                        </button>

                        {item.status === 'done' && !item.paramsDirty && item.result ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onInspect(item)}
                              className="desk-btn flex h-9.5 items-center gap-1.5 rounded-xl px-3.5 text-[13px] font-medium cursor-pointer"
                            >
                              <Eye size={16} />
                              <span>{lang === 'zh' ? '预览对比' : 'Compare'}</span>
                            </button>

                            {window.morphoDesktop && item.result.savedPath ? (
                              <button
                                type="button"
                                onClick={() => onRevealOutput(item)}
                                title={item.result.savedPath}
                                className="desk-btn flex h-9.5 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium cursor-pointer"
                              >
                                <FolderOpen size={16} className="text-[var(--accent)]" />
                                <span>{lang === 'zh' ? '打开位置' : 'Reveal'}</span>
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => onSaveOutput(item)}
                                className="desk-btn flex h-9.5 items-center gap-1.5 rounded-xl px-3 text-[13px] font-medium cursor-pointer"
                              >
                                <DownloadSimple size={16} />
                                <span>{lang === 'zh' ? '保存' : 'Save'}</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => onChainBack(item.result!.jobId)}
                              title={lang === 'zh' ? '以转换后的文件继续二次转换' : 'Convert output again'}
                              className="desk-btn flex h-9.5 w-9.5 items-center justify-center rounded-xl text-[var(--ink-2)] hover:text-[var(--ink)] cursor-pointer"
                            >
                              <ArrowClockwise size={16} />
                            </button>
                          </div>
                        ) : item.status === 'converting' || item.status === 'queued' ? (
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono-tech text-[13px] font-semibold text-[var(--accent)] px-1.5">
                              {item.progress}%
                            </span>
                            <button
                              type="button"
                              onClick={() => onCancelSingle(item.id)}
                              title={lang === 'zh' ? '中止此转换任务' : 'Cancel this conversion'}
                              className="desk-btn flex h-9.5 items-center gap-1 rounded-xl px-2.5 text-[12.5px] font-medium text-[var(--danger)] hover:border-[var(--danger)] cursor-pointer"
                            >
                              <StopCircle size={15} weight="fill" />
                              <span>{lang === 'zh' ? '取消' : 'Cancel'}</span>
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onConvertSingle(item)}
                            title={lang === 'zh' ? '立即转换此文件' : 'Convert this file now'}
                            className="desk-btn flex h-9.5 w-9.5 items-center justify-center rounded-xl text-[var(--ink)] cursor-pointer"
                          >
                            <Play size={15} weight="fill" />
                          </button>
                        )}

                        <button
                          type="button"
                          aria-label="Remove file"
                          onClick={() => onRemove(item.id)}
                          className="desk-ghost flex h-9.5 w-9.5 items-center justify-center rounded-xl text-[var(--ink-3)] hover:text-[var(--danger)] cursor-pointer"
                        >
                          <X size={16} />
                        </button>
                      </div>
                    </div>

                    {/* Live Progress Bar with Shimmer Sheen & Morphing Stage Text */}
                    {(item.status === 'converting' || item.status === 'queued') && (
                      <div className="px-5 pb-3.5 space-y-1.5">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--slider-track)]">
                          <motion.div
                            initial={false}
                            animate={{ width: `${Math.max(10, item.progress)}%` }}
                            transition={{ type: 'spring', stiffness: 200, damping: 28 }}
                            className="morpho-progress-shimmer h-full rounded-full bg-[var(--accent)]"
                          />
                        </div>
                        <AnimatePresence mode="popLayout" initial={false}>
                          <motion.p
                            key={item.stageMessage || 'stage'}
                            initial={{ opacity: 0, y: 4 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0, y: -4 }}
                            transition={{ duration: 0.16, ease: EASE_EXPO_OUT }}
                            className="text-[12px] text-[var(--ink-3)]"
                          >
                            {item.stageMessage}
                          </motion.p>
                        </AnimatePresence>
                      </div>
                    )}

                    {/* Expanded Exhaustive Valid Target Format Picker (Silky clip-height reveal, zero header shift!) */}
                    <AnimatePresence initial={false}>
                      {isExpanded && (
                        <motion.div
                          key="target-picker"
                          initial={{ height: 0, opacity: 0 }}
                          animate={{ height: 'auto', opacity: 1 }}
                          exit={{ height: 0, opacity: 0 }}
                          transition={{
                            height: { duration: 0.32, ease: [0.22, 1, 0.36, 1] },
                            opacity: { duration: 0.2, ease: 'easeOut' },
                          }}
                          className="overflow-hidden will-change-[height,opacity]"
                        >
                          <motion.div
                            initial={{ y: -8 }}
                            animate={{ y: 0 }}
                            exit={{ y: -6 }}
                            transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                            className="border-t border-[var(--border)] bg-[var(--bg-panel)]/75 px-5 py-4"
                          >
                            <div className="space-y-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2 text-[13px]">
                                  <span className="font-semibold text-[var(--ink)]">
                                    {lang === 'zh' ? '选择目标格式' : 'Choose Target Format'}
                                  </span>
                                  <span className="text-[var(--ink-3)]">
                                    {lang === 'zh'
                                      ? `${srcDef?.label || item.sourceFormat.toUpperCase()} 支持转换为以下 ${validTargetIds.length} 种格式`
                                      : `${validTargetIds.length} supported outputs for ${item.sourceFormat.toUpperCase()}`}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-1.5">
                                  {item.sourceFormat === 'pdf' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          soundEngine.playClick(580);
                                          onSelectTarget(item.id, 'pdf');
                                          onUpdateOptions(item.id, { pdfOperation: 'compress' });
                                          setAdvancedOpenId(item.id);
                                        }}
                                        className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
                                          item.targetFormat === 'pdf' && (item.options.pdfOperation ?? 'compress') === 'compress'
                                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                                        }`}
                                      >
                                        <ArrowsIn size={13} />
                                        <span>{lang === 'zh' ? '压缩 PDF' : 'Compress PDF'}</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          soundEngine.playClick(580);
                                          onSelectTarget(item.id, 'pdf');
                                          onUpdateOptions(item.id, { pdfOperation: 'split' });
                                          setAdvancedOpenId(item.id);
                                        }}
                                        className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium transition-colors cursor-pointer ${
                                          item.targetFormat === 'pdf' && item.options.pdfOperation === 'split'
                                            ? 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                            : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                                        }`}
                                      >
                                        <Scissors size={13} />
                                        <span>{lang === 'zh' ? '按页拆分' : 'Split Pages'}</span>
                                      </button>
                                    </>
                                  )}

                                  <button
                                    type="button"
                                    onClick={() => {
                                      soundEngine.playClick(540);
                                      setAdvancedOpenId(isAdvancedOpen ? null : item.id);
                                    }}
                                    className={`flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[12.5px] font-medium transition-colors cursor-pointer ${
                                      isAdvancedOpen
                                        ? 'bg-[var(--bg-active)] text-[var(--accent)]'
                                        : 'text-[var(--ink-2)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)]'
                                    }`}
                                  >
                                    <SlidersHorizontal size={14} />
                                    <span>{lang === 'zh' ? '高级参数' : 'Options'}</span>
                                    <CaretDown
                                      size={12}
                                      className={`transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                                        isAdvancedOpen ? 'rotate-180' : ''
                                      }`}
                                    />
                                  </button>
                                </div>
                              </div>

                              {/* Balanced Full-Width 6-Column Target Matrix (Zero orphan rows or dead right gutter!) */}
                              <div className="space-y-3.5">
                                {targetGroups.map((group) => (
                                  <div key={group.key} className="space-y-2">
                                    {targetGroups.length > 1 && (
                                      <p className="text-[12px] font-medium text-[var(--ink-3)]">
                                        {group.title}
                                      </p>
                                    )}
                                    <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                                      {group.items.map((fmt) => {
                                        const selected = item.targetFormat === fmt.id;
                                        const isSame = fmt.id === item.sourceFormat;
                                        const sub = isSame
                                          ? getSelfFormatLabel(fmt)
                                          : FORMAT_SHORT_TAG[fmt.id]?.[lang] ?? fmt.ext.toUpperCase();

                                        return (
                                          <button
                                            key={fmt.id}
                                            type="button"
                                            onClick={() => {
                                              onSelectTarget(item.id, fmt.id);
                                              if (item.sourceFormat === 'pdf' && fmt.id === 'pdf') {
                                                setAdvancedOpenId(item.id);
                                              }
                                            }}
                                            title={lang === 'zh' ? fmt.descriptionZh : fmt.descriptionEn}
                                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition-colors duration-150 cursor-pointer ${
                                              selected
                                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--ink)] shadow-xs'
                                                : 'border-[var(--border)] bg-[var(--bg-canvas)] text-[var(--ink-2)] hover:border-[var(--border-strong)] hover:text-[var(--ink)]'
                                            }`}
                                          >
                                            <div className="min-w-0">
                                              <span
                                                className={`block truncate font-mono-tech text-[13px] font-semibold leading-tight ${
                                                  selected ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                                                }`}
                                              >
                                                {fmt.label}
                                              </span>
                                              <span className="mt-1 block truncate text-[11px] leading-tight text-[var(--ink-3)]">
                                                {sub}
                                              </span>
                                            </div>
                                            {selected && <Check size={14} weight="bold" className="shrink-0 text-[var(--accent)]" />}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>

                            {/* Optional Collapsible Advanced Parameters (Silky sub-drawer with zero margin snap) */}
                            <AnimatePresence initial={false}>
                              {isAdvancedOpen && (
                                <motion.div
                                  key="advanced-params"
                                  initial={{ height: 0, opacity: 0 }}
                                  animate={{ height: 'auto', opacity: 1 }}
                                  exit={{ height: 0, opacity: 0 }}
                                  transition={{
                                    height: { duration: 0.26, ease: [0.22, 1, 0.36, 1] },
                                    opacity: { duration: 0.18, ease: 'easeOut' },
                                  }}
                                  className="overflow-hidden will-change-[height,opacity]"
                                >
                                  <div className="pt-4">
                                    <div className="rounded-xl border border-[var(--border)] bg-[var(--bg-canvas)] p-4">
                                      <ParameterConsole
                                        item={item}
                                        hwEncoders={hwEncoders}
                                        namingTemplate={namingTemplate}
                                        userPresets={userPresets}
                                        sameCategoryCount={items.filter((i) => i.category === item.category).length}
                                        conversionMap={conversionMap}
                                        lang={lang}
                                        onUpdateOptions={(patch) => onUpdateOptions(item.id, patch)}
                                        onApplyPreset={
                                          onApplyPreset
                                            ? (preset, scope) => onApplyPreset(preset, scope, item.id)
                                            : undefined
                                        }
                                        onCreatePreset={onCreatePreset}
                                        onDeletePreset={onDeletePreset}
                                      />
                                    </div>
                                  </div>
                                </motion.div>
                              )}
                            </AnimatePresence>
                          </motion.div>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        </div>
      </div>

      {/* Pinned Frosted Bottom Conversion Bar (Primary Action + Contextual PDF Toolbox Shortcuts) */}
      <div className="shrink-0 border-t border-[var(--border)] bg-[var(--bg-canvas)]/95 px-8 py-4 backdrop-blur-md">
        <div className="mx-auto flex max-w-[940px] flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-[13.5px]">
            {pendingCount > 0 ? (
              <>
                <span className="font-medium text-[var(--ink)]">
                  {lang === 'zh' ? `已就绪 ${pendingCount} 个文件` : `${pendingCount} file(s) ready`}
                </span>
                <span className="text-[var(--ink-3)]">·</span>
                <span className="text-[var(--ink-2)]">
                  {lang === 'zh' ? '100% 本地离线直出' : '100% local offline conversion'}
                </span>
              </>
            ) : (
              <span className="flex items-center gap-2 font-medium text-[var(--success)]">
                <CheckCircle size={18} weight="fill" />
                <span>
                  {lang === 'zh'
                    ? `全部 ${doneCount} 个文件已转换并保存`
                    : `All ${doneCount} file(s) converted and saved`}
                </span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {/* Contextual Batch PDF Merge Entry (appears when 2+ PDFs are in the queue) */}
            {hasBatchPdfMerge && onMergePdfs && (
              <button
                type="button"
                disabled={mergeCandidatePdfs.length < 2 || pdfToolboxBusy !== null || convertingCount > 0}
                onClick={() => onMergePdfs(mergeCandidatePdfs.map((i) => i.id))}
                title={
                  mergeCandidatePdfs.length < 2
                    ? lang === 'zh'
                      ? '请至少勾选 2 份 PDF（或取消全部勾选以合并全部 PDF）'
                      : 'Check at least 2 PDFs (or uncheck all to merge all PDFs)'
                    : lang === 'zh'
                      ? `按队列顺序将 ${mergeCandidatePdfs.length} 份 PDF 合并为单份 PDF`
                      : `Merge ${mergeCandidatePdfs.length} PDFs in queue order`
                }
                className="desk-btn flex h-10.5 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium cursor-pointer"
              >
                <Files size={16} className="text-[var(--accent)]" />
                <span>
                  {pdfToolboxBusy === 'merge'
                    ? lang === 'zh'
                      ? '正在合并 PDF...'
                      : 'Merging PDF...'
                    : checkedPdfItems.length > 0
                      ? lang === 'zh'
                        ? `合并已选 PDF (${mergeCandidatePdfs.length})`
                        : `Merge Selected PDF (${mergeCandidatePdfs.length})`
                      : lang === 'zh'
                        ? `合并 PDF (${mergeCandidatePdfs.length})`
                        : `Merge PDF (${mergeCandidatePdfs.length})`}
                </span>
              </button>
            )}

            {/* Contextual Multi-Image to Single PDF Entry (appears when 2+ images are in the queue) */}
            {hasBatchImagePdf && onCombineImagesToPdf && (
              <div className="relative">
                <button
                  type="button"
                  disabled={combineCandidateImages.length < 2 || pdfToolboxBusy !== null || convertingCount > 0}
                  onClick={() => {
                    soundEngine.playClick(540);
                    setImgPdfMenuOpen((v) => !v);
                  }}
                  title={
                    combineCandidateImages.length < 2
                      ? lang === 'zh'
                        ? '请至少勾选 2 张图片（或取消勾选以合并全部图片）'
                        : 'Check at least 2 images (or uncheck all to combine all)'
                      : lang === 'zh'
                        ? `将 ${combineCandidateImages.length} 张图片按队列顺序合成为单份多页 PDF`
                        : `Combine ${combineCandidateImages.length} images into a single multi-page PDF`
                  }
                  className="desk-btn flex h-10.5 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium cursor-pointer"
                >
                  <FilePdf size={16} className="text-[var(--accent)]" />
                  <span>
                    {pdfToolboxBusy === 'images-to-pdf'
                      ? lang === 'zh'
                        ? '正在合成 PDF...'
                        : 'Building PDF...'
                      : checkedImageItems.length > 0
                        ? lang === 'zh'
                          ? `已选图合 PDF (${combineCandidateImages.length})`
                          : `Selected to PDF (${combineCandidateImages.length})`
                        : lang === 'zh'
                          ? `多图合 PDF (${combineCandidateImages.length})`
                          : `Images to PDF (${combineCandidateImages.length})`}
                  </span>
                  <CaretDown
                    size={12}
                    className={`text-[var(--ink-3)] transition-transform ${imgPdfMenuOpen ? 'rotate-180' : ''}`}
                  />
                </button>

                {imgPdfMenuOpen && (
                  <>
                    <div className="fixed inset-0 z-20" onClick={() => setImgPdfMenuOpen(false)} />
                    <div className="desk-toast absolute right-0 bottom-13 z-30 w-76 rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-canvas)] p-3.5 space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="text-[12.5px] font-semibold text-[var(--ink)]">
                          {lang === 'zh' ? '多图合成单份多页 PDF' : 'Combine Images to PDF'}
                        </span>
                        <span className="font-mono-tech text-[11px] text-[var(--ink-3)]">
                          {combineCandidateImages.length} {lang === 'zh' ? '页' : 'pages'}
                        </span>
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-[11px] font-medium text-[var(--ink-2)]">
                          {lang === 'zh' ? '纸张页面尺寸' : 'Page Size'}
                        </span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              { id: 'A4', zh: 'A4 居中', en: 'A4 Fit' },
                              { id: 'Letter', zh: 'Letter', en: 'Letter' },
                              { id: 'original', zh: '适应原图', en: 'Original' },
                            ] as Array<{ id: PdfImagePageSize; zh: string; en: string }>
                          ).map((sz) => (
                            <button
                              key={sz.id}
                              type="button"
                              onClick={() => {
                                soundEngine.playClick(580);
                                setImgPdfPageSize(sz.id);
                              }}
                              className={`rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                                imgPdfPageSize === sz.id
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {lang === 'zh' ? sz.zh : sz.en}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <span className="block text-[11px] font-medium text-[var(--ink-2)]">
                          {lang === 'zh' ? '图像嵌入画质' : 'Image Encoding'}
                        </span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              { id: 'high', zh: '高清 JPG', en: 'HD JPG' },
                              { id: 'compact', zh: '轻量 JPG', en: 'Compact' },
                              { id: 'lossless', zh: '无损 PNG', en: 'Lossless' },
                            ] as const
                          ).map((q) => (
                            <button
                              key={q.id}
                              type="button"
                              onClick={() => {
                                soundEngine.playClick(580);
                                setImgPdfPreset(q.id);
                              }}
                              className={`rounded-lg border px-2 py-1.5 text-[11.5px] font-medium transition-colors cursor-pointer ${
                                imgPdfPreset === q.id
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                                  : 'border-[var(--border)] bg-[var(--bg-surface)] text-[var(--ink-2)] hover:text-[var(--ink)]'
                              }`}
                            >
                              {lang === 'zh' ? q.zh : q.en}
                            </button>
                          ))}
                        </div>
                      </div>

                      <p className="text-[11px] text-[var(--ink-3)]">
                        {lang === 'zh'
                          ? '将按当前列表从上到下的顺序逐页嵌入，可用卡片左侧 ↑↓ 调整顺序。'
                          : 'Pages follow current queue order. Use ↑/↓ buttons on cards to reorder.'}
                      </p>

                      <button
                        type="button"
                        onClick={() => {
                          setImgPdfMenuOpen(false);
                          const encodingOpts: {
                            pageSize: PdfImagePageSize;
                            quality: number;
                            imageEncoding: PdfImageEncoding;
                          } =
                            imgPdfPreset === 'lossless'
                              ? { pageSize: imgPdfPageSize, quality: 100, imageEncoding: 'png' }
                              : imgPdfPreset === 'compact'
                                ? { pageSize: imgPdfPageSize, quality: 72, imageEncoding: 'jpeg' }
                                : { pageSize: imgPdfPageSize, quality: 88, imageEncoding: 'jpeg' };
                          onCombineImagesToPdf(
                            combineCandidateImages.map((i) => i.id),
                            encodingOpts
                          );
                        }}
                        className="desk-btn-accent flex h-9.5 w-full items-center justify-center gap-2 rounded-xl text-[13px] font-semibold cursor-pointer"
                      >
                        <FilePdf size={15} weight="bold" />
                        <span>
                          {lang === 'zh'
                            ? `立即生成 ${combineCandidateImages.length} 页 PDF`
                            : `Create ${combineCandidateImages.length}-Page PDF`}
                        </span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}

            {pendingCount > 0 || convertingCount > 0 ? (
              <button
                type="button"
                disabled={pendingCount === 0 || convertingCount > 0}
                onClick={onConvertAll}
                className="desk-btn-accent flex h-11 items-center gap-2.5 rounded-full px-8 text-[15px] font-semibold cursor-pointer shadow-xs"
              >
                <ArrowRight size={17} weight="bold" />
                <span>
                  {convertingCount > 0
                    ? lang === 'zh'
                      ? '正在转换...'
                      : 'Converting...'
                    : lang === 'zh'
                      ? `开始转换 (${pendingCount})`
                      : `Convert (${pendingCount})`}
                </span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={onReconvertAll}
                  className="desk-btn flex h-10.5 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium cursor-pointer"
                >
                  <ArrowClockwise size={15} />
                  <span>{lang === 'zh' ? '重新转换' : 'Re-run'}</span>
                </button>
                {doneCount >= 2 && (
                  <button
                    type="button"
                    onClick={onDownloadZip}
                    className="desk-btn flex h-10.5 items-center gap-1.5 rounded-full px-4 text-[13.5px] font-medium cursor-pointer"
                  >
                    <Package size={16} />
                    <span>{lang === 'zh' ? '打包 ZIP' : 'Export ZIP'}</span>
                  </button>
                )}
                {window.morphoDesktop && (
                  <button
                    type="button"
                    onClick={onOpenOutputDir}
                    className="desk-btn-primary flex h-10.5 items-center gap-2 rounded-full px-6 text-[14px] font-medium cursor-pointer"
                  >
                    <FolderOpen size={17} />
                    <span>{lang === 'zh' ? '打开输出文件夹' : 'Open Output Folder'}</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

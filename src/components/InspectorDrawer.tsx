import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useMotionTemplate, useMotionValue, useTransform } from 'motion/react';
import {
  ArrowClockwise,
  ArrowsHorizontal,
  Check,
  Copy,
  DownloadSimple,
  Eye,
  File,
  Fire,
  Folder,
  FolderOpen,
  X,
} from '@phosphor-icons/react';
import type { ConversionOptions, UploadedFileItem } from '../../shared/types';
import type { Lang } from '../i18n/strings';
import { formatBytes, formatDelta } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';
import { AudioLab } from './AudioLab';

interface InspectorDrawerProps {
  item: UploadedFileItem | null;
  lang: Lang;
  onClose: () => void;
  onChainBack: (jobId: string) => void;
  onRevealOutput: (item: UploadedFileItem) => void;
  onSaveOutput: (item: UploadedFileItem) => void;
  onLiveReconvert?: (
    itemId: string,
    patch: Partial<ConversionOptions>,
    newTargetFormat?: string
  ) => Promise<void>;
}

function PixelDiffHeatmap({
  sourceUrl,
  outputUrl,
  boost,
}: {
  sourceUrl: string;
  outputUrl: string;
  boost: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [meanError, setMeanError] = useState<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    const imgA = new Image();
    const imgB = new Image();
    imgA.crossOrigin = 'anonymous';
    imgB.crossOrigin = 'anonymous';

    Promise.all([
      new Promise<void>((res, rej) => {
        imgA.onload = () => res();
        imgA.onerror = rej;
        imgA.src = sourceUrl;
      }),
      new Promise<void>((res, rej) => {
        imgB.onload = () => res();
        imgB.onerror = rej;
        imgB.src = outputUrl;
      }),
    ])
      .then(() => {
        if (cancelled || !canvasRef.current) return;
        const w = Math.min(900, imgA.naturalWidth || 600);
        const h = Math.round((w / Math.max(1, imgA.naturalWidth)) * (imgA.naturalHeight || 400));

        const offA = document.createElement('canvas');
        const offB = document.createElement('canvas');
        offA.width = offB.width = w;
        offA.height = offB.height = h;
        const cA = offA.getContext('2d')!;
        const cB = offB.getContext('2d')!;
        cA.drawImage(imgA, 0, 0, w, h);
        cB.drawImage(imgB, 0, 0, w, h);

        const dA = cA.getImageData(0, 0, w, h).data;
        const dB = cB.getImageData(0, 0, w, h).data;

        const outCanvas = canvasRef.current;
        outCanvas.width = w;
        outCanvas.height = h;
        const outCtx = outCanvas.getContext('2d')!;
        const outImg = outCtx.createImageData(w, h);
        const out = outImg.data;

        let totalErr = 0;
        for (let i = 0; i < dA.length; i += 4) {
          const diff = (Math.abs(dA[i] - dB[i]) + Math.abs(dA[i + 1] - dB[i + 1]) + Math.abs(dA[i + 2] - dB[i + 2])) / 3;
          totalErr += diff;
          const v = Math.min(255, Math.round(diff * boost));
          // Calm cool scientific luminance-ice colormap (obsidian -> steel blue -> crisp ice white)
          out[i] = Math.min(255, Math.round(14 + Math.max(0, v - 90) * 1.4));
          out[i + 1] = Math.min(255, Math.round(16 + v * 0.85));
          out[i + 2] = Math.min(255, Math.round(22 + v * 1.15));
          out[i + 3] = 255;
        }
        outCtx.putImageData(outImg, 0, 0);
        setMeanError(Math.round((totalErr / (w * h)) * 100) / 100);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [sourceUrl, outputUrl, boost]);

  return (
    <div className="relative flex h-[340px] sm:h-[364px] w-full items-center justify-center overflow-hidden rounded-lg border border-[var(--border)] bg-[#0f1013]">
      <canvas ref={canvasRef} className="max-h-full max-w-full object-contain" />
      <span className="pointer-events-none absolute top-3 left-3 font-mono-tech rounded bg-black/75 px-2 py-1 text-[10.5px] text-white/90">
        RESIDUAL ×{boost} {meanError !== null ? `· MAE ${meanError}/255` : ''}
      </span>
    </div>
  );
}

function ImageSplitComparator({
  sourceUrl,
  outputUrl,
  sourceLabel,
  outputLabel,
  outputFormat,
  supportsQuality,
  quality,
  reencoding,
  canLiveTune,
  lang,
  onCommitTune,
}: {
  sourceUrl: string;
  outputUrl: string;
  sourceLabel: string;
  outputLabel: string;
  outputFormat: string;
  supportsQuality: boolean;
  quality: number;
  reencoding: boolean;
  canLiveTune: boolean;
  lang: Lang;
  onCommitTune: (patch: Partial<ConversionOptions>, newFmt?: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const splitPct = useMotionValue(50);
  const clipRight = useTransform(splitPct, (v) => `inset(0 ${100 - v}% 0 0)`);
  const handleLeft = useMotionTemplate`${splitPct}%`;

  const [pctLabel, setPctLabel] = useState(50);
  const [zoom, setZoom] = useState<1 | 1.5 | 2 | 3>(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [checker, setChecker] = useState(false);
  const [diffMode, setDiffMode] = useState(false);
  const [flashOriginal, setFlashOriginal] = useState(false);
  const [draftQuality, setDraftQuality] = useState(quality);

  const dragModeRef = useRef<'none' | 'split' | 'pan'>('none');
  const panStartRef = useRef<{ x: number; y: number; origX: number; origY: number } | null>(null);

  useEffect(() => {
    setDraftQuality(quality);
  }, [quality]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'ArrowLeft') {
        const next = Math.max(0, splitPct.get() - 5);
        splitPct.set(next);
        setPctLabel(Math.round(next));
      } else if (e.key === 'ArrowRight') {
        const next = Math.min(100, splitPct.get() + 5);
        splitPct.set(next);
        setPctLabel(Math.round(next));
      } else if (e.code === 'Space') {
        e.preventDefault();
        setFlashOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setFlashOriginal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [splitPct]);

  const setSplitFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    let ratio = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));
    const prev = splitPct.get();
    // Subtle magnetic detent around 50% center split
    if (Math.abs(ratio - 50) < 1.15) {
      ratio = 50;
      if (Math.abs(prev - 50) >= 1.15) soundEngine.playClick(760);
    }
    splitPct.set(ratio);
    setPctLabel(Math.round(ratio));
  };

  const resetView = () => {
    setZoom(1);
    setPan({ x: 0, y: 0 });
    splitPct.set(50);
    setPctLabel(50);
  };

  const sliderPct = Math.round(((draftQuality - 10) / 90) * 100);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-0.5">
            {([1, 1.5, 2, 3] as const).map((z) => {
              const active = zoom === z && !diffMode;
              return (
                <button
                  key={z}
                  type="button"
                  onClick={() => {
                    soundEngine.playClick(580);
                    setZoom(z);
                    if (z === 1) setPan({ x: 0, y: 0 });
                  }}
                  className={`relative font-mono-tech rounded px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                    active ? 'text-[var(--ink)] font-semibold' : 'text-[var(--ink-2)] hover:text-[var(--ink)]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="inspector-zoom-pill"
                      transition={{ type: 'spring', stiffness: 520, damping: 34 }}
                      className="pointer-events-none absolute inset-0 rounded bg-[var(--bg-active)]"
                    />
                  )}
                  <span className="relative z-10">{Math.round(z * 100)}%</span>
                </button>
              );
            })}
          </div>

          <span className="h-4 w-px bg-[var(--border-strong)]" />

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setChecker((c) => !c)}
              className={`desk-btn rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                checker && !diffMode ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
              }`}
            >
              {lang === 'zh' ? '透明网格' : 'Alpha'}
            </button>
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick(620);
                setDiffMode((v) => !v);
              }}
              className={`desk-btn flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                diffMode ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
              }`}
            >
              <Fire size={12} />
              <span>{lang === 'zh' ? '像素残差 ×8' : 'Diff ×8'}</span>
            </button>
          </div>
        </div>

        <span className="font-mono-tech text-[11px] text-[var(--ink-2)]">
          {diffMode ? (lang === 'zh' ? '残差放大 ×8' : 'Residual ×8') : `${lang === 'zh' ? '分割' : 'SPLIT'} ${pctLabel}%`}
        </span>
      </div>

      {diffMode ? (
        <PixelDiffHeatmap sourceUrl={sourceUrl} outputUrl={outputUrl} boost={8} />
      ) : (
        <div
          ref={containerRef}
          onDoubleClick={resetView}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            const rect = e.currentTarget.getBoundingClientRect();
            const curHandleX = rect.left + (splitPct.get() / 100) * rect.width;
            const nearHandle = Math.abs(e.clientX - curHandleX) <= 28;
            if (zoom > 1 && !nearHandle) {
              dragModeRef.current = 'pan';
              panStartRef.current = { x: e.clientX, y: e.clientY, origX: pan.x, origY: pan.y };
            } else {
              dragModeRef.current = 'split';
              setSplitFromClientX(e.clientX);
            }
          }}
          onPointerMove={(e) => {
            if (dragModeRef.current === 'split') setSplitFromClientX(e.clientX);
            else if (dragModeRef.current === 'pan' && panStartRef.current) {
              setPan({
                x: panStartRef.current.origX + (e.clientX - panStartRef.current.x),
                y: panStartRef.current.origY + (e.clientY - panStartRef.current.y),
              });
            }
          }}
          onPointerUp={() => {
            dragModeRef.current = 'none';
            panStartRef.current = null;
          }}
          className={`relative h-[340px] sm:h-[364px] w-full select-none overflow-hidden rounded-lg border border-[var(--border)] ${
            zoom > 1 ? 'cursor-grab active:cursor-grabbing' : 'cursor-ew-resize'
          } ${checker ? 'desk-checkerboard' : 'bg-[#0f1013]'}`}
        >
          <div className="absolute inset-0 flex items-center justify-center p-2">
            <img
              src={outputUrl}
              alt="Converted output"
              draggable={false}
              style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
              className="max-h-full max-w-full object-contain"
            />
          </div>

          <motion.div
            className="absolute inset-0 flex items-center justify-center p-2"
            style={{ clipPath: flashOriginal ? 'inset(0 0% 0 0)' : clipRight }}
          >
            <img
              src={sourceUrl}
              alt="Original source"
              draggable={false}
              style={{ transform: `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})` }}
              className="max-h-full max-w-full object-contain"
            />
          </motion.div>

          {!flashOriginal && (
            <motion.div
              className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] bg-white/85 shadow-[0_0_8px_rgba(0,0,0,0.6)]"
              style={{ left: handleLeft }}
            >
              <div className="absolute top-1/2 left-1/2 flex h-7 w-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/30 bg-[#181a20]/90 text-white shadow-md backdrop-blur-xs">
                <ArrowsHorizontal size={13} />
              </div>
            </motion.div>
          )}

          <span className="pointer-events-none absolute top-2.5 left-2.5 font-mono-tech rounded bg-black/75 px-2 py-0.5 text-[10.5px] text-white/90 backdrop-blur-xs">
            A · {sourceLabel}
          </span>
          <span className="pointer-events-none absolute top-2.5 right-2.5 font-mono-tech rounded bg-black/75 px-2 py-0.5 text-[10.5px] text-white/90 backdrop-blur-xs">
            {flashOriginal
              ? lang === 'zh'
                ? '原图透视 A'
                : 'Original A'
              : `B · ${reencoding ? (lang === 'zh' ? '重算中...' : 'Encoding...') : outputLabel}`}
          </span>
        </div>
      )}

      {!diffMode && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--ink-3)]">
          <span>{lang === 'zh' ? '左右拖动分割线对比' : 'Drag divider to compare'}</span>
          <span className="opacity-50">·</span>
          <span>{lang === 'zh' ? '按住' : 'Hold'}</span>
          <kbd className="kbd-chip">Space</kbd>
          <span>{lang === 'zh' ? '闪看原图 · 双击画布复位' : 'for original · Double-click reset'}</span>
        </div>
      )}

      {canLiveTune && (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/55 p-3 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[var(--ink-2)]">
              {lang === 'zh' ? '实时编码与画质微调' : 'Live Codec & Quality'}
            </span>
            <div className="flex items-center gap-1.5">
              {(['webp', 'avif', 'jpg', 'png'] as const).map((fmt) => (
                <button
                  key={fmt}
                  type="button"
                  disabled={reencoding}
                  onClick={() => onCommitTune({ quality: draftQuality }, fmt)}
                  className={`desk-btn font-mono-tech rounded-lg px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                    outputFormat === fmt ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
                  }`}
                >
                  {fmt.toUpperCase()}
                </button>
              ))}
            </div>
          </div>

          {supportsQuality && (
            <div className="flex items-center gap-3">
              <input
                type="range"
                min={10}
                max={100}
                value={draftQuality}
                style={{ '--slider-pct': `${sliderPct}%` } as React.CSSProperties}
                onChange={(e) => setDraftQuality(Number(e.target.value))}
                onPointerUp={() => {
                  if (draftQuality !== quality) onCommitTune({ quality: draftQuality });
                }}
                onKeyUp={() => {
                  if (draftQuality !== quality) onCommitTune({ quality: draftQuality });
                }}
                className="desk-slider flex-1"
                aria-label="Live quality"
              />
              <span className="font-mono-tech w-10 text-right text-[12px] font-medium text-[var(--ink)]">
                {draftQuality}%
              </span>
              {draftQuality !== quality && (
                <button
                  type="button"
                  disabled={reencoding}
                  onClick={() => onCommitTune({ quality: draftQuality })}
                  className="desk-btn-primary rounded px-2.5 py-1 text-[11px] font-medium cursor-pointer"
                >
                  {lang === 'zh' ? '应用' : 'Apply'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function HighlightedCodePane({
  title,
  code,
  accentBorder = false,
}: {
  title: string;
  code: string;
  accentBorder?: boolean;
}) {
  const lines = code.split(/\r?\n/);

  const renderLine = (line: string) => {
    const trimmed = line.trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('--')) {
      return <span className="text-[var(--ink-3)] italic">{line}</span>;
    }
    const kv = line.match(/^(\s*)("?[\w.-]+"?)(\s*[:=]\s*)(.*)$/);
    if (kv) {
      const [, indent, key, sep, val] = kv;
      const isNumOrBool = /^(true|false|null|-?\d+(\.\d+)?),?$/i.test(val.trim());
      return (
        <>
          <span>{indent}</span>
          <span className="text-[var(--accent)]">{key}</span>
          <span className="text-[var(--ink-3)]">{sep}</span>
          <span className={isNumOrBool ? 'text-[var(--success)]' : 'text-[var(--ink)]'}>{val}</span>
        </>
      );
    }
    return <span>{line || ' '}</span>;
  };

  return (
    <div
      className={`flex h-full min-h-0 flex-1 flex-col overflow-hidden rounded-lg border bg-[var(--bg-canvas)] ${
        accentBorder ? 'border-[var(--border-strong)]' : 'border-[var(--border)]'
      }`}
    >
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border)] bg-[var(--bg-surface)]/65 px-3 py-1.5 font-mono-tech text-[10.5px] text-[var(--ink-2)]">
        <span className={accentBorder ? 'text-[var(--ink)] font-medium' : ''}>{title}</span>
        <span className="text-[var(--ink-3)]">{lines.length} L</span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-scroll overflow-x-auto p-3 font-mono-tech text-[11.5px] leading-[1.6]">
        {lines.map((line, idx) => (
          <div key={idx} className="flex gap-3">
            <span className="w-6 shrink-0 select-none text-right text-[10.5px] text-[var(--ink-3)]">
              {idx + 1}
            </span>
            <span className="min-w-0 whitespace-pre">{renderLine(line)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function InspectorDrawer({
  item,
  lang,
  onClose,
  onChainBack,
  onRevealOutput,
  onSaveOutput,
  onLiveReconvert,
}: InspectorDrawerProps) {
  const [copied, setCopied] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [viewMode, setViewMode] = useState<'preview' | 'diff'>('preview');
  const [reencoding, setReencoding] = useState(false);

  useEffect(() => {
    setCopied(false);
    setCopiedCmd(false);
    setViewMode('preview');
  }, [item?.result?.jobId]);

  useEffect(() => {
    if (!item) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [item, onClose]);

  if (!item || !item.result) return null;
  const result = item.result;
  const delta = formatDelta(result.sizeDeltaPercent, item.sourceFormat, result.outputFormat);

  const isComparableImage =
    item.category === 'image' &&
    ['png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico'].includes(result.outputFormat) &&
    ['png', 'jpg', 'webp', 'avif', 'gif', 'svg', 'bmp', 'ico'].includes(item.sourceFormat);
  const isAudioOutput = ['mp3', 'wav', 'flac', 'ogg', 'opus', 'aac', 'm4a'].includes(result.outputFormat);
  const isVideoOutput = ['mp4', 'webm', 'mov', 'mkv'].includes(result.outputFormat);
  const isAnimatedImageOutput =
    (item.category === 'video' && ['gif', 'webp', 'apng', 'png', 'jpg', 'bmp', 'tiff', 'avif', 'ico'].includes(result.outputFormat)) ||
    (['pdf', 'html'].includes(item.sourceFormat) && ['png', 'jpg', 'webp', 'avif', 'tiff', 'bmp'].includes(result.outputFormat));
  const isPdfOutput = result.outputFormat === 'pdf';
  const isHtmlOutput = result.outputFormat === 'html';
  const hasArchiveEntries = Boolean(result.archiveEntries && result.archiveEntries.length > 0);
  const hasTextPreview = Boolean(result.textPreview);
  const isDataCodeOutput = ['json', 'yaml', 'toml', 'xml', 'csv', 'tsv', 'sql', 'ts', 'css'].includes(
    result.outputFormat
  );

  const triggerLiveTune = async (patch: Partial<ConversionOptions>, newFmt?: string) => {
    if (!onLiveReconvert) return;
    setReencoding(true);
    try {
      await onLiveReconvert(item.id, patch, newFmt);
    } finally {
      setReencoding(false);
    }
  };

  const specLabel = result.metadata?.width && result.metadata?.height
    ? `${result.metadata.width}×${result.metadata.height}`
    : result.metadata?.bitrate
      ? `${result.metadata.bitrate} kbps`
      : result.metadata?.pages
        ? `${result.metadata.pages} ${lang === 'zh' ? '页' : 'p'}`
        : `${result.durationMs} ms`;

  return (
    <AnimatePresence>
      {/* Mount cleanly BELOW the 48px frameless TitleBar so native window chrome stays always accessible */}
      <div className="fixed inset-x-0 top-12 bottom-0 z-50 flex items-center justify-end bg-black/40 backdrop-blur-[2px]">
        <div className="absolute inset-0" onClick={onClose} />
        <motion.aside
          initial={{ x: '100%' }}
          animate={{ x: 0 }}
          exit={{ x: '100%' }}
          transition={{ type: 'spring', stiffness: 400, damping: 36 }}
          className="relative z-10 flex h-full w-full max-w-[780px] flex-col border-l border-[var(--border-strong)] bg-[var(--bg-canvas)] shadow-2xl"
        >
          {/* Header */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 font-mono-tech text-[11.5px] text-[var(--ink-2)]">
                <span className="font-semibold text-[var(--ink)]">
                  {item.sourceFormat.toUpperCase()} → {result.outputFormat.toUpperCase()}
                </span>
                <span className="text-[var(--ink-3)]">·</span>
                <span>{result.engineUsed}</span>
                <span className="text-[var(--ink-3)]">·</span>
                <span>{result.durationMs} ms</span>
              </div>
              <h2 className="mt-0.5 truncate text-[15px] font-semibold text-[var(--ink)]">
                {result.outputName}
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close inspector"
              className="desk-ghost flex h-8 w-8 shrink-0 items-center justify-center rounded-lg cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>

          {/* Balanced 4-Column Metrics Strip */}
          <div className="grid shrink-0 grid-cols-4 gap-3 border-b border-[var(--border)] bg-[var(--bg-panel)] px-5 py-2.5">
            <div>
              <span className="block text-[11px] text-[var(--ink-3)]">
                {lang === 'zh' ? '源文件' : 'Original'}
              </span>
              <span className="font-mono-tech text-[13.5px] font-semibold text-[var(--ink)]">
                {formatBytes(result.sourceSize)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[var(--ink-3)]">
                {lang === 'zh' ? '输出文件' : 'Output'}
              </span>
              <span className="font-mono-tech text-[13.5px] font-semibold text-[var(--ink)]">
                {formatBytes(result.outputSize)}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[var(--ink-3)]">
                {lang === 'zh' ? '体积变化' : 'Delta'}
              </span>
              <span
                className={`font-mono-tech text-[13.5px] font-semibold ${
                  delta.tone === 'good' ? 'text-[var(--success)]' : 'text-[var(--ink-2)]'
                }`}
              >
                {delta.text}
              </span>
            </div>
            <div>
              <span className="block text-[11px] text-[var(--ink-3)]">
                {lang === 'zh' ? '输出规格' : 'Spec'}
              </span>
              <span className="font-mono-tech text-[13.5px] font-semibold text-[var(--ink)]">
                {specLabel}
              </span>
            </div>
          </div>

          {/* Stage */}
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-5">
            {isComparableImage && item.previewUrl && (
              <ImageSplitComparator
                sourceUrl={item.previewUrl}
                outputUrl={result.previewUrl}
                sourceLabel={`${item.sourceFormat.toUpperCase()} (${formatBytes(result.sourceSize)})`}
                outputLabel={`${result.outputFormat.toUpperCase()} (${formatBytes(result.outputSize)})`}
                outputFormat={result.outputFormat}
                supportsQuality={
                  ['jpg', 'webp', 'avif'].includes(result.outputFormat) ||
                  (result.outputFormat === 'png' && Boolean(item.options.pngPalette || item.options.targetSizeKB))
                }
                quality={item.options.quality ?? 84}
                reencoding={reencoding}
                canLiveTune={Boolean(onLiveReconvert)}
                lang={lang}
                onCommitTune={triggerLiveTune}
              />
            )}

            {isAudioOutput && item.previewUrl && (
              <AudioLab
                sourceUrl={item.previewUrl}
                outputUrl={result.previewUrl}
                sourceLabel={item.sourceFormat.toUpperCase()}
                outputLabel={result.outputFormat.toUpperCase()}
                outputFormat={result.outputFormat}
                options={item.options}
                sourceMeta={item.metadata}
                outputMeta={result.metadata}
                reencoding={reencoding}
                canLiveTune={Boolean(onLiveReconvert)}
                lang={lang}
                onReencode={(patch) => triggerLiveTune(patch)}
              />
            )}

            {isVideoOutput && (
              <div className="space-y-2.5">
                <video
                  src={result.previewUrl}
                  controls
                  autoPlay
                  loop
                  className="max-h-[440px] w-full rounded-lg border border-[var(--border)] bg-black"
                />
                {result.metadata && (
                  <div className="flex flex-wrap gap-4 rounded-md border border-[var(--border)] bg-[var(--bg-surface)]/50 px-3 py-2 font-mono-tech text-[11px] text-[var(--ink-2)]">
                    {result.metadata.width && <span>{result.metadata.width}×{result.metadata.height}</span>}
                    {result.metadata.fps && <span>{result.metadata.fps} fps</span>}
                    {result.metadata.videoCodec && <span>{result.metadata.videoCodec}</span>}
                    {result.metadata.bitrate && <span>{result.metadata.bitrate} kbps</span>}
                  </div>
                )}
              </div>
            )}

            {isAnimatedImageOutput && (
              <div className="flex flex-1 items-center justify-center rounded-xl border border-[var(--border)] bg-[var(--bg-surface)] p-4">
                <img src={result.previewUrl} alt={result.outputName} className="max-h-[460px] max-w-full rounded-md object-contain shadow-sm" />
              </div>
            )}

            {isPdfOutput && (
              <div className="flex-1 min-h-[460px] overflow-hidden rounded-lg border border-[var(--border)] bg-white">
                <iframe title="PDF Preview" src={result.previewUrl} className="h-full w-full min-h-[460px]" />
              </div>
            )}

            {isHtmlOutput && (
              <div className="flex flex-1 min-h-0 flex-col gap-2.5">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setViewMode('preview')}
                    className={`desk-btn flex items-center gap-1 rounded-md px-2.5 py-1 text-[11.5px] cursor-pointer ${
                      viewMode === 'preview' ? 'desk-btn-active' : 'text-[var(--ink-2)]'
                    }`}
                  >
                    <Eye size={13} />
                    <span>{lang === 'zh' ? '渲染预览' : 'Preview'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setViewMode('diff')}
                    className={`desk-btn rounded-md px-2.5 py-1 text-[11.5px] cursor-pointer ${
                      viewMode === 'diff' ? 'desk-btn-active' : 'text-[var(--ink-2)]'
                    }`}
                  >
                    {lang === 'zh' ? '源码' : 'Source'}
                  </button>
                </div>
                {viewMode === 'preview' && (
                  <iframe
                    title="HTML Preview"
                    src={result.previewUrl}
                    sandbox="allow-same-origin"
                    className="flex-1 min-h-[440px] w-full rounded-lg border border-[var(--border)] bg-white"
                  />
                )}
              </div>
            )}

            {hasArchiveEntries && (
              <div className="flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg-canvas)] p-3.5">
                <p className="mb-2.5 text-[12px] font-medium text-[var(--ink-2)]">
                  {lang === 'zh' ? '归档目录' : 'Archive Contents'} ({result.archiveEntries!.length})
                </p>
                <div className="space-y-1 font-mono-tech text-[11.5px]">
                  {result.archiveEntries!.map((entry) => (
                    <div
                      key={entry.name}
                      className="flex items-center justify-between gap-3 rounded px-2.5 py-1.5 hover:bg-[var(--bg-surface)]"
                    >
                      <span className="flex items-center gap-2 truncate text-[var(--ink)]">
                        {entry.isDir ? <Folder size={13} className="text-[var(--accent)]" /> : <File size={13} className="text-[var(--ink-3)]" />}
                        <span className="truncate">{entry.name}</span>
                      </span>
                      {!entry.isDir && <span className="text-[10.5px] text-[var(--ink-3)]">{formatBytes(entry.size)}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {hasTextPreview && (!isHtmlOutput || viewMode === 'diff') && (
              <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden">
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {isDataCodeOutput && onLiveReconvert && (
                      <>
                        {['json', 'yaml', 'xml', 'css'].includes(result.outputFormat) && (
                          <div className="inline-flex items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-0.5">
                            {([2, 4] as const).map((sp) => {
                              const active = (item.options.indent ?? 2) === sp && item.options.pretty !== false;
                              return (
                                <button
                                  key={sp}
                                  type="button"
                                  disabled={reencoding}
                                  onClick={() => triggerLiveTune({ indent: sp, pretty: true })}
                                  className={`rounded px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                                    active
                                      ? 'bg-[var(--bg-active)] text-[var(--ink)]'
                                      : 'text-[var(--ink-2)] hover:text-[var(--ink)]'
                                  }`}
                                >
                                  {lang === 'zh' ? `${sp} 空格` : `${sp} spaces`}
                                </button>
                              );
                            })}
                          </div>
                        )}
                        {['json', 'xml', 'css'].includes(result.outputFormat) && (
                          <button
                            type="button"
                            disabled={reencoding}
                            onClick={() => triggerLiveTune({ pretty: item.options.pretty === false })}
                            className={`desk-btn rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                              item.options.pretty === false ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
                            }`}
                          >
                            {lang === 'zh' ? '压缩单行' : 'Minify'}
                          </button>
                        )}
                        {item.category === 'data' && (
                          <button
                            type="button"
                            disabled={reencoding}
                            onClick={() => triggerLiveTune({ sortKeys: !item.options.sortKeys })}
                            className={`desk-btn rounded-md px-2.5 py-1 text-[11px] cursor-pointer ${
                              item.options.sortKeys ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
                            }`}
                          >
                            {lang === 'zh' ? '键名排序' : 'Sort Keys'}
                          </button>
                        )}
                      </>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard.writeText(result.textPreview!).then(() => {
                        setCopied(true);
                        soundEngine.playSnap();
                        window.setTimeout(() => setCopied(false), 1600);
                      });
                    }}
                    className="desk-btn flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11.5px] font-medium cursor-pointer"
                  >
                    {copied ? <Check size={12} className="text-[var(--success)]" /> : <Copy size={12} />}
                    <span>
                      {copied
                        ? lang === 'zh'
                          ? '已复制'
                          : 'Copied'
                        : lang === 'zh'
                          ? `复制 ${result.outputFormat.toUpperCase()}`
                          : `Copy ${result.outputFormat.toUpperCase()}`}
                    </span>
                  </button>
                </div>

                <div className={`grid min-h-0 flex-1 gap-3 overflow-hidden ${item.textSnippet ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {item.textSnippet && (
                    <HighlightedCodePane
                      title={`${lang === 'zh' ? '源文件' : 'SOURCE'} · ${item.sourceFormat.toUpperCase()}`}
                      code={item.textSnippet}
                    />
                  )}
                  <HighlightedCodePane
                    title={`${lang === 'zh' ? '输出' : 'OUTPUT'} · ${result.outputFormat.toUpperCase()}`}
                    code={result.textPreview!}
                    accentBorder
                  />
                </div>
              </div>
            )}

            {result.commandSummary && (
              <div className="flex shrink-0 items-center justify-between gap-2 rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] px-3 py-1.5 font-mono-tech text-[10.5px] text-[var(--ink-2)]">
                <span className="truncate">
                  {result.commandSummary}
                  {result.savedPath ? `  ·  ${result.savedPath}` : ''}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const textToCopy = result.savedPath || result.commandSummary || '';
                    navigator.clipboard.writeText(textToCopy).then(() => {
                      setCopiedCmd(true);
                      soundEngine.playSnap();
                      window.setTimeout(() => setCopiedCmd(false), 1500);
                    });
                  }}
                  title={lang === 'zh' ? '复制输出路径' : 'Copy output path'}
                  className="desk-ghost flex h-6 shrink-0 items-center gap-1 rounded px-1.5 text-[10px] cursor-pointer"
                >
                  {copiedCmd ? <Check size={11} className="text-[var(--success)]" /> : <Copy size={11} />}
                  <span>{copiedCmd ? (lang === 'zh' ? '已复制' : 'Copied') : lang === 'zh' ? '复制路径' : 'Copy'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Footer */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--border)] px-5 py-3">
            <button
              type="button"
              onClick={() => {
                onChainBack(result.jobId);
                onClose();
              }}
              className="desk-btn flex h-8 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium cursor-pointer"
            >
              <ArrowClockwise size={13} />
              <span>{lang === 'zh' ? '作为源文件继续转换' : 'Convert Output Again'}</span>
            </button>

            <div className="flex items-center gap-2">
              {window.morphoDesktop && result.savedPath && (
                <button
                  type="button"
                  onClick={() => onRevealOutput(item)}
                  className="desk-btn flex h-8 items-center gap-1.5 rounded-md px-3 text-[12px] font-medium cursor-pointer"
                >
                  <FolderOpen size={14} />
                  <span>{lang === 'zh' ? '打开文件位置' : 'Reveal in Explorer'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onSaveOutput(item)}
                className="desk-btn-primary flex h-8 items-center gap-1.5 rounded-md px-4 text-[12px] font-medium cursor-pointer"
              >
                <DownloadSimple size={14} />
                <span>{lang === 'zh' ? '另存为...' : 'Save As...'}</span>
              </button>
            </div>
          </div>
        </motion.aside>
      </div>
    </AnimatePresence>
  );
}

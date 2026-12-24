import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  ArrowSquareOut,
  FolderOpen,
  Sparkle,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type { ConversionResult, QuickOverlayPayload, QuickTargetOption, UserPreset } from '../../shared/types';
import { summarizePresetOptions } from '../../shared/presets';
import { useTheme } from '../hooks/useTheme';
import { soundEngine } from '../utils/soundEngine';
import { AnimatedCheckmark } from '../utils/motionConfig';
import { BrandMark } from './BrandMark';

const SHORT_HINT_ZH: Record<string, string> = {
  pdf: 'PDF 文档',
  docx: 'Word 文档',
  pptx: 'PPT 演示',
  doc: '传统 Word',
  odt: 'ODT 文档',
  rtf: 'RTF 富文本',
  md: 'Markdown',
  html: '网页文档',
  txt: '纯文本',
  png: '无损图片',
  jpg: '通用图片',
  webp: 'WebP 轻图',
  avif: 'AVIF 高压',
  gif: '动图 GIF',
  apng: '透明动图',
  ico: '桌面图标',
  bmp: '位图 BMP',
  tiff: '印刷 TIFF',
  svg: '矢量 SVG',
  heif: 'HEIF 图片',
  mp4: 'MP4 视频',
  mov: 'MOV 视频',
  mkv: 'MKV 封装',
  webm: 'WebM 视频',
  avi: 'AVI 视频',
  mp3: 'MP3 音频',
  wav: '无损 WAV',
  flac: 'FLAC 无损',
  m4a: 'M4A 音频',
  aac: 'AAC 音频',
  ogg: 'OGG 音频',
  opus: 'Opus 音频',
  aiff: 'AIFF 音频',
  xlsx: 'Excel 表格',
  csv: 'CSV 表格',
  tsv: 'TSV 制表',
  json: 'JSON 数据',
  yaml: 'YAML 配置',
  toml: 'TOML 配置',
  xml: 'XML 文档',
  ndjson: 'NDJSON 流',
  sql: 'SQL 脚本',
  ts: 'TS 类型',
  srt: 'SRT 字幕',
  vtt: 'WebVTT',
  ass: 'ASS 特效',
  zip: 'ZIP 压缩',
  tar: 'TAR 归档',
  targz: 'TAR.GZ',
  gz: 'GZIP 压缩',
  '7z': '7-Zip 高压',
  rar: 'RAR 解包',
  base64: 'Base64',
  hex: 'Hex 编码',
};

type OverlayPhase = 'picking' | 'converting' | 'done' | 'error';

interface ConversionSummary {
  targetLabel: string;
  count: number;
  firstSavedPath?: string;
  firstOutputName?: string;
  folderName: string;
  durationMs: number;
}

export function QuickOverlay() {
  useTheme(); // Applies saved light/dark class on <html>
  const [payload, setPayload] = useState<QuickOverlayPayload | null>(null);
  const [hoveredTarget, setHoveredTarget] = useState<QuickTargetOption | null>(null);
  const [hoveredPreset, setHoveredPreset] = useState<UserPreset | null>(null);
  const [phase, setPhase] = useState<OverlayPhase>('picking');
  const [progress, setProgress] = useState(0);
  const [convertingLabel, setConvertingLabel] = useState('');
  const [convertingIndex, setConvertingIndex] = useState({ current: 0, total: 1 });
  const [summary, setSummary] = useState<ConversionSummary | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const autoCloseTimerRef = useRef<number | null>(null);
  const hoverPauseRef = useRef(false);

  const clearAutoClose = useCallback(() => {
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
      autoCloseTimerRef.current = null;
    }
  }, []);

  const dismiss = useCallback(() => {
    clearAutoClose();
    window.morphoDesktop?.quickOverlayDismiss();
  }, [clearAutoClose]);

  const scheduleAutoClose = useCallback(
    (delayMs: number) => {
      clearAutoClose();
      autoCloseTimerRef.current = window.setTimeout(() => {
        if (!hoverPauseRef.current) {
          dismiss();
        }
      }, delayMs);
    },
    [clearAutoClose, dismiss]
  );

  // Sync theme changes made in main window
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === 'morpho-theme' && (e.newValue === 'light' || e.newValue === 'dark')) {
        document.documentElement.classList.toggle('dark', e.newValue === 'dark');
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Listen to Electron main process payload pushed when shortcut triggers
  useEffect(() => {
    const api = window.morphoDesktop;
    if (!api?.onQuickOverlayData) return;

    const unsub = api.onQuickOverlayData((data) => {
      clearAutoClose();
      hoverPauseRef.current = false;
      setPayload(data);
      setHoveredTarget(null);
      setHoveredPreset(null);
      setPhase('picking');
      setProgress(0);
      setErrorMsg('');
      setSummary(null);
      soundEngine.playClick(620);

      // For informational empty/hint states, auto-close cleanly after 2.2s
      if (data.status !== 'ready') {
        scheduleAutoClose(2400);
      }
    });

    // Notify main process overlay renderer is mounted and ready
    api.quickOverlayReady?.();
    return () => {
      clearAutoClose();
      unsub();
    };
  }, [clearAutoClose, scheduleAutoClose]);

  // Escape key dismissal
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        dismiss();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dismiss]);

  const runOverlayBatch = useCallback(
    async (
      displayLabel: string,
      targetFormat: string,
      options: Record<string, unknown>,
      namingTemplate?: string
    ) => {
      if (!payload || payload.files.length === 0 || phase !== 'picking') return;
      clearAutoClose();
      soundEngine.playClick(720);

      // Lock overlay so releasing shortcut keys will NOT cancel conversion
      window.morphoDesktop?.quickOverlayLock(true);

      setPhase('converting');
      setConvertingLabel(displayLabel);
      setConvertingIndex({ current: 1, total: payload.files.length });
      setProgress(12);

      const started = Date.now();
      const folderName = payload.folderPath.split(/[\\/]/).filter(Boolean).pop() || payload.folderPath || '当前目录';

      try {
        const results: ConversionResult[] = [];

        for (let i = 0; i < payload.files.length; i++) {
          const file = payload.files[i];
          setConvertingIndex({ current: i + 1, total: payload.files.length });

          const basePct = Math.round((i / payload.files.length) * 100);
          const nextPct = Math.round(((i + 1) / payload.files.length) * 100);
          setProgress(Math.max(12, basePct + 8));

          const jobId = `q-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
          let es: EventSource | null = null;
          try {
            es = new EventSource(`/api/progress/${encodeURIComponent(jobId)}`);
            es.onmessage = (ev) => {
              try {
                const parsed = JSON.parse(ev.data) as { progress?: number };
                if (typeof parsed.progress === 'number') {
                  const mapped = basePct + Math.round((parsed.progress / 100) * (nextPct - basePct));
                  setProgress(Math.min(98, Math.max(12, mapped)));
                }
              } catch {}
            };
          } catch {}

          const res = await fetch('/api/convert', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              uploadId: file.uploadId,
              targetFormat,
              options,
              namingTemplate,
              batchSeq: i + 1,
              jobId,
              outputMode: 'source', // Always save straight into the selected file's Explorer folder!
            }),
          });

          es?.close();
          const data = (await res.json()) as { result?: ConversionResult; error?: string };
          if (!res.ok || !data.result) {
            throw new Error(data.error || `${file.originalName} 转换失败`);
          }
          results.push(data.result);
          setProgress(nextPct);
        }

        const totalDuration = Date.now() - started;
        soundEngine.playComplete();
        setPhase('done');
        setProgress(100);
        setSummary({
          targetLabel: displayLabel,
          count: results.length,
          firstSavedPath: results[0]?.savedPath,
          firstOutputName: results[0]?.outputName,
          folderName,
          durationMs: totalDuration,
        });

        window.morphoDesktop?.quickOverlayNotifyConverted?.({
          files: payload.files,
          results,
        });

        scheduleAutoClose(2400);
      } catch (err) {
        soundEngine.playClick(240);
        setPhase('error');
        setErrorMsg(err instanceof Error ? err.message : '转换失败');
        scheduleAutoClose(4200);
      }
    },
    [clearAutoClose, payload, phase, scheduleAutoClose]
  );

  const handleSelectTarget = useCallback(
    (target: QuickTargetOption) => {
      void runOverlayBatch(target.label, target.id, { quality: 90 });
    },
    [runOverlayBatch]
  );

  const handleSelectPreset = useCallback(
    (preset: UserPreset) => {
      void runOverlayBatch(
        preset.name,
        preset.targetFormat,
        preset.options || {},
        preset.namingTemplate
      );
    },
    [runOverlayBatch]
  );

  const handleOpenInMain = useCallback(() => {
    if (!payload) return;
    clearAutoClose();
    const paths = payload.files.map((f) => f.nativePath);
    window.morphoDesktop?.quickOverlayOpenInMain(paths);
  }, [clearAutoClose, payload]);

  const handleRevealOutput = useCallback(() => {
    if (summary?.firstSavedPath) {
      window.morphoDesktop?.revealInFolder(summary.firstSavedPath);
    }
    dismiss();
  }, [dismiss, summary]);

  const targets = payload?.commonTargets || [];
  const centerX = payload?.anchorLocal?.x ?? 270;
  const centerY = payload?.anchorLocal?.y ?? 270;

  const orbitRadius = useMemo(() => {
    if (targets.length <= 4) return 118;
    if (targets.length <= 6) return 130;
    return 144;
  }, [targets.length]);

  const positionedTargets = useMemo(() => {
    const n = targets.length;
    if (n === 0) return [];
    return targets.map((t, idx) => {
      const angle = -Math.PI / 2 + (idx / n) * Math.PI * 2;
      const x = centerX + Math.cos(angle) * orbitRadius;
      const y = centerY + Math.sin(angle) * orbitRadius;
      return { target: t, idx, angle, x, y };
    });
  }, [centerX, centerY, orbitRadius, targets]);

  if (!payload) return null;

  const folderShort =
    payload.folderPath.split(/[\\/]/).filter(Boolean).pop() || payload.folderPath || '当前目录';
  const primaryFile = payload.files[0];
  const isMulti = payload.files.length > 1;
  const hoveredNode = positionedTargets.find((n) => n.target.id === hoveredTarget?.id);

  // ==================== COMPACT HUD HINT (Not in Explorer / No selection / Folders only / Incompatible) ====================
  if (payload.status !== 'ready') {
    return (
      <div
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) dismiss();
        }}
        className="relative h-screen w-screen overflow-hidden bg-transparent select-none"
      >
        <motion.div
          key={`hint-${payload.sessionId}`}
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: 'spring', stiffness: 460, damping: 30 }}
          onMouseEnter={() => {
            hoverPauseRef.current = true;
          }}
          onMouseLeave={() => {
            hoverPauseRef.current = false;
            scheduleAutoClose(1500);
          }}
          style={{
            left: centerX,
            top: centerY,
          }}
          className="quick-glass-card absolute -translate-x-1/2 -translate-y-1/2 flex flex-col items-center gap-2.5 rounded-2xl px-5 py-4 text-center max-w-[300px]"
        >
          <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--ink)]">
            <BrandMark size={20} />
            <span>{payload.messageZh || '请先在文件资源管理器中选中文件'}</span>
          </div>
          {payload.status === 'incompatible' && payload.files.length > 0 ? (
            <button
              type="button"
              onClick={handleOpenInMain}
              className="desk-btn-primary inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium cursor-pointer"
            >
              <ArrowSquareOut size={14} />
              <span>在 Morpho 中分别转换</span>
            </button>
          ) : (
            <p className="text-[11.5px] text-[var(--ink-3)]">
              在资源管理器选中文件后按住 <span className="font-mono-tech font-semibold text-[var(--ink-2)]">{payload.shortcut}</span> 即可快转
            </p>
          )}
        </motion.div>
      </div>
    );
  }

  // ==================== MAIN RADIAL QUICK-CONVERT WHEEL ====================
  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && phase !== 'converting') {
          dismiss();
        }
      }}
      className="relative h-screen w-screen overflow-hidden bg-transparent select-none"
    >
      {/* Subtle Orbital Ring + Directional Connector Line (Picking Phase) */}
      <AnimatePresence>
        {phase === 'picking' && (
          <motion.svg
            key={`orbit-svg-${payload.sessionId}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.14 }}
            className="pointer-events-none absolute inset-0 h-full w-full"
          >
            <circle
              cx={centerX}
              cy={centerY}
              r={orbitRadius}
              fill="none"
              stroke="var(--border-strong)"
              strokeWidth="1.25"
              strokeDasharray="3 5"
              opacity="0.65"
            />
            {hoveredNode && (
              <line
                x1={centerX}
                y1={centerY}
                x2={hoveredNode.x}
                y2={hoveredNode.y}
                stroke="var(--accent)"
                strokeWidth="2"
                strokeLinecap="round"
                opacity="0.55"
              />
            )}
          </motion.svg>
        )}
      </AnimatePresence>

      {/* Radial Target Format Nodes */}
      <AnimatePresence>
        {phase === 'picking' &&
          positionedTargets.map(({ target, idx, x, y }) => {
            const isHovered = hoveredTarget?.id === target.id;
            const isPrimary = idx === 0;
            const subHint = SHORT_HINT_ZH[target.id] || target.descriptionZh.slice(0, 6);
            const displayLabel =
              target.id === 'md'
                ? 'MD'
                : target.id === 'targz'
                  ? 'TAR.GZ'
                  : target.label;

            return (
              <motion.button
                key={`${payload.sessionId}-${target.id}`}
                type="button"
                initial={{ opacity: 0, scale: 0.65, x: centerX - x, y: centerY - y }}
                animate={{
                  opacity: 1,
                  scale: isHovered ? 1.07 : 1,
                  x: 0,
                  y: 0,
                }}
                exit={{ opacity: 0, scale: 0.82 }}
                transition={{
                  type: 'spring',
                  stiffness: 520,
                  damping: 30,
                  delay: idx * 0.016,
                }}
                onMouseEnter={() => {
                  setHoveredTarget(target);
                  soundEngine.playClick(560 + idx * 18);
                }}
                onMouseLeave={() => setHoveredTarget((cur) => (cur?.id === target.id ? null : cur))}
                onClick={(e) => {
                  e.stopPropagation();
                  handleSelectTarget(target);
                }}
                style={{
                  left: x,
                  top: y,
                }}
                className={`quick-node-pill absolute -translate-x-1/2 -translate-y-1/2 flex w-[88px] flex-col items-center justify-center rounded-2xl px-2.5 py-2 text-center cursor-pointer transition-colors ${
                  isHovered ? 'quick-node-pill-active' : ''
                }`}
              >
                {isPrimary && (
                  <span
                    className="absolute top-1.5 right-2 h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                    aria-hidden="true"
                  />
                )}
                <span
                  className={`font-mono-tech text-[14px] font-bold leading-tight tracking-tight ${
                    isHovered ? 'text-[var(--accent)]' : 'text-[var(--ink)]'
                  }`}
                >
                  {displayLabel}
                </span>
                <span className="mt-0.5 text-[10.5px] font-medium leading-none text-[var(--ink-3)] whitespace-nowrap">
                  {subHint}
                </span>
              </motion.button>
            );
          })}
      </AnimatePresence>

      {/* Floating Pinned User Presets Ribbon (synced live from Main Window & Settings) */}
      <AnimatePresence>
        {phase === 'picking' && (payload.matchingPresets?.length ?? 0) > 0 && (
          <motion.div
            key={`presets-ribbon-${payload.sessionId}`}
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ type: 'spring', stiffness: 460, damping: 32, delay: 0.04 }}
            style={{
              left: centerX,
              top: Math.max(26, centerY - orbitRadius - 52),
            }}
            className="quick-glass-dock absolute -translate-x-1/2 -translate-y-1/2 flex max-w-[500px] items-center gap-1.5 rounded-full px-2.5 py-1.5"
          >
            <span className="inline-flex shrink-0 items-center gap-1 pl-1 text-[10.5px] font-semibold text-[var(--accent)]">
              <Sparkle size={12} weight="fill" />
              <span>预设</span>
            </span>
            {payload.matchingPresets!.map((preset, idx) => {
              const isPresetHover = hoveredPreset?.id === preset.id;
              return (
                <button
                  key={preset.id}
                  type="button"
                  title={summarizePresetOptions(preset, 'zh')}
                  onMouseEnter={() => {
                    setHoveredPreset(preset);
                    setHoveredTarget(null);
                    soundEngine.playClick(640 + idx * 24);
                  }}
                  onMouseLeave={() => setHoveredPreset((cur) => (cur?.id === preset.id ? null : cur))}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleSelectPreset(preset);
                  }}
                  className={`inline-flex max-w-[138px] items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition-all cursor-pointer ${
                    isPresetHover
                      ? 'border-[var(--accent)] bg-[var(--accent)] text-white shadow-sm'
                      : 'border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] hover:border-[var(--accent)]'
                  }`}
                >
                  <span className="truncate">{preset.name}</span>
                  <span className={`font-mono-tech text-[9.5px] shrink-0 ${isPresetHover ? 'text-white/85' : 'opacity-75'}`}>
                    {preset.targetFormat.toUpperCase()}
                  </span>
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Center Anchor Hub / Progress / Completion Card */}
      <div
        style={{ left: centerX, top: centerY }}
        className="absolute -translate-x-1/2 -translate-y-1/2"
      >
        {phase === 'picking' && (
          <motion.div
            key={`hub-${payload.sessionId}`}
            initial={{ opacity: 0, scale: 0.84 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: 'spring', stiffness: 500, damping: 30 }}
            className="quick-glass-hub flex h-[116px] w-[116px] flex-col items-center justify-center rounded-full px-3 text-center"
          >
            <span className="inline-flex items-center rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono-tech text-[11px] font-bold text-[var(--accent)]">
              {isMulti ? `${payload.files.length} 个文件` : primaryFile?.sourceLabel || 'FILE'}
            </span>

            <p
              className="mt-1.5 max-w-[92px] truncate text-[11.5px] font-semibold text-[var(--ink)]"
              title={hoveredPreset ? hoveredPreset.name : primaryFile?.originalName}
            >
              {hoveredPreset
                ? hoveredPreset.name
                : isMulti
                  ? `${primaryFile?.sourceLabel} 等`
                  : primaryFile?.originalName}
            </p>

            {hoveredPreset ? (
              <span className="mt-1 max-w-[96px] truncate font-mono-tech text-[10px] font-bold text-[var(--accent)]">
                ★ {hoveredPreset.targetFormat.toUpperCase()}
              </span>
            ) : hoveredTarget ? (
              <span className="mt-1 font-mono-tech text-[11px] font-bold text-[var(--accent)]">
                → {hoveredTarget.label}
              </span>
            ) : (
              <span className="mt-1 flex max-w-[90px] items-center gap-1 text-[10px] text-[var(--ink-3)]">
                <FolderOpen size={11} className="shrink-0" />
                <span className="truncate">{folderShort}</span>
              </span>
            )}
          </motion.div>
        )}

        {phase === 'converting' && (
          <motion.div
            key="converting-card"
            initial={{ opacity: 0, scale: 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            className="quick-glass-card flex w-[256px] items-center gap-3.5 rounded-2xl px-4 py-3.5"
          >
            <div className="relative flex h-11 w-11 shrink-0 items-center justify-center">
              <svg className="h-11 w-11 -rotate-90" viewBox="0 0 44 44">
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke="var(--border-strong)"
                  strokeWidth="3.5"
                />
                <circle
                  cx="22"
                  cy="22"
                  r="18"
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="3.5"
                  strokeLinecap="round"
                  strokeDasharray={113.1}
                  strokeDashoffset={113.1 * (1 - Math.max(0.08, progress / 100))}
                  style={{ transition: 'stroke-dashoffset 140ms ease' }}
                />
              </svg>
              <span className="absolute font-mono-tech text-[10.5px] font-bold text-[var(--ink)]">
                {progress}%
              </span>
            </div>

            <div className="min-w-0 flex-1">
              <p className="truncate text-[13px] font-semibold text-[var(--ink)]">
                正在转为 {convertingLabel}
                {convertingIndex.total > 1 ? ` (${convertingIndex.current}/${convertingIndex.total})` : ''}
              </p>
              <p className="mt-0.5 truncate text-[11.5px] text-[var(--ink-3)]">
                直接保存至 {folderShort}
              </p>
            </div>
          </motion.div>
        )}

        {phase === 'done' && summary && (
          <motion.div
            key="done-card"
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            onMouseEnter={() => {
              hoverPauseRef.current = true;
            }}
            onMouseLeave={() => {
              hoverPauseRef.current = false;
              scheduleAutoClose(1400);
            }}
            className="quick-glass-card flex w-[280px] flex-col gap-2.5 rounded-2xl px-4 py-3.5"
          >
            <div className="flex items-start gap-2.5">
              <AnimatedCheckmark size={20} className="mt-0.5 shrink-0 text-[var(--success)]" />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-[var(--ink)]">
                  {summary.count > 1
                    ? `已将 ${summary.count} 个文件转为 ${summary.targetLabel}`
                    : `已保存至当前目录`}
                </p>
                <p
                  className="mt-0.5 truncate font-mono-tech text-[11.5px] text-[var(--ink-2)]"
                  title={summary.firstOutputName}
                >
                  {summary.firstOutputName}
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--ink-3)]">
                  {summary.folderName} · {summary.durationMs} ms
                </p>
              </div>
              <button
                type="button"
                onClick={dismiss}
                aria-label="关闭"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink)] cursor-pointer"
              >
                <X size={13} />
              </button>
            </div>

            {summary.firstSavedPath && (
              <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-2">
                <button
                  type="button"
                  onClick={handleRevealOutput}
                  className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-[var(--accent-soft)] px-2.5 text-[11.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white transition-colors cursor-pointer"
                >
                  <FolderOpen size={13} />
                  <span>在资源管理器中定位</span>
                </button>
              </div>
            )}
          </motion.div>
        )}

        {phase === 'error' && (
          <motion.div
            key="error-card"
            initial={{ opacity: 0, scale: 0.92 }}
            animate={{ opacity: 1, scale: 1 }}
            onMouseEnter={() => {
              hoverPauseRef.current = true;
            }}
            onMouseLeave={() => {
              hoverPauseRef.current = false;
              scheduleAutoClose(2000);
            }}
            className="quick-glass-card flex w-[280px] flex-col gap-2.5 rounded-2xl px-4 py-3.5"
          >
            <div className="flex items-start gap-2.5">
              <WarningCircle size={20} weight="fill" className="mt-0.5 shrink-0 text-[var(--danger)]" />
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-semibold text-[var(--ink)]">快捷转换失败</p>
                <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--ink-2)]">{errorMsg}</p>
              </div>
              <button
                type="button"
                onClick={dismiss}
                aria-label="关闭"
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--ink-3)] hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                <X size={13} />
              </button>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-2">
              <button
                type="button"
                onClick={handleOpenInMain}
                className="desk-btn inline-flex h-7 items-center gap-1 rounded-lg px-2.5 text-[11.5px] font-medium cursor-pointer"
              >
                <ArrowSquareOut size={13} />
                <span>在 Morpho 中打开</span>
              </button>
            </div>
          </motion.div>
        )}
      </div>

      {/* Quiet Bottom Action Pill (More Formats / Open in Morpho) */}
      <AnimatePresence>
        {phase === 'picking' && (
          <motion.div
            key={`dock-${payload.sessionId}`}
            initial={{ opacity: 0, y: -6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 4 }}
            transition={{ duration: 0.14, delay: 0.08 }}
            style={{
              left: centerX,
              top: Math.min(payload.windowSize.height - 26, centerY + orbitRadius + 52),
            }}
            className="quick-glass-dock absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-2 rounded-full px-3 py-1.5 text-[11.5px]"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleOpenInMain();
              }}
              className="inline-flex items-center gap-1 font-medium text-[var(--ink-2)] hover:text-[var(--accent)] transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowSquareOut size={13} />
              <span>
                {payload.totalValidTargetCount > targets.length
                  ? `更多格式 (${payload.totalValidTargetCount})`
                  : '打开 Morpho 调整参数'}
              </span>
            </button>
            <span className="h-3 w-px bg-[var(--border-strong)]" />
            <span className="text-[11px] text-[var(--ink-3)] whitespace-nowrap">
              {payload.holdMode === 'toggle' ? 'Esc 关闭' : '点击转换 · 松开取消'}
            </span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

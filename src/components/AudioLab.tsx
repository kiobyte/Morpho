import { useEffect, useRef, useState } from 'react';
import { ChartBar, Pause, Play, Waveform } from '@phosphor-icons/react';
import { audioBitratesFor, fitAudioBitrate, fitSampleRate, hasChannelChoice } from '../../shared/mediaLimits';
import type { ConversionOptions, FileMetadata } from '../../shared/types';
import type { Lang } from '../i18n/strings';
import { formatTimecode } from '../utils/formatUtils';
import { soundEngine } from '../utils/soundEngine';

interface AudioLabProps {
  sourceUrl: string;
  outputUrl: string;
  sourceLabel: string;
  outputLabel: string;
  outputFormat: string;
  options: ConversionOptions;
  sourceMeta?: FileMetadata;
  outputMeta?: FileMetadata;
  reencoding: boolean;
  canLiveTune?: boolean;
  lang: Lang;
  onReencode: (patch: Partial<ConversionOptions>) => Promise<void>;
}

const PEAK_BINS = 84;

function extractPeaks(buffer: AudioBuffer, bins = PEAK_BINS): number[] {
  const ch0 = buffer.getChannelData(0);
  const ch1 = buffer.numberOfChannels > 1 ? buffer.getChannelData(1) : ch0;
  const blockSize = Math.max(1, Math.floor(ch0.length / bins));
  const peaks: number[] = [];
  let maxPeak = 0.001;

  for (let i = 0; i < bins; i++) {
    const start = i * blockSize;
    const end = Math.min(ch0.length, start + blockSize);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 120));
    for (let j = start; j < end; j += stride) {
      const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
      if (v > peak) peak = v;
    }
    peaks.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }
  return peaks.map((p) => Math.max(0.06, p / maxPeak));
}

/**
 * Calm Studio-Reference Dual-Deck Synchronized Web Audio A/B Lab.
 * Decodes real PCM samples, runs sample-accurate 5ms crossfade GainNodes,
 * interactive waveform scrubbing, and live FFT spectrum overlay.
 */
export function AudioLab({
  sourceUrl,
  outputUrl,
  sourceLabel,
  outputLabel,
  outputFormat,
  options,
  sourceMeta,
  outputMeta,
  reencoding,
  canLiveTune = true,
  lang,
  onReencode,
}: AudioLabProps) {
  const [deck, setDeck] = useState<'A' | 'B'>('B');
  const [viewMode, setViewMode] = useState<'waveform' | 'fft'>('waveform');
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);

  const ctxRef = useRef<AudioContext | null>(null);
  const bufARef = useRef<AudioBuffer | null>(null);
  const bufBRef = useRef<AudioBuffer | null>(null);
  const peaksARef = useRef<number[]>([]);
  const peaksBRef = useRef<number[]>([]);

  const srcARef = useRef<AudioBufferSourceNode | null>(null);
  const srcBRef = useRef<AudioBufferSourceNode | null>(null);
  const gainARef = useRef<GainNode | null>(null);
  const gainBRef = useRef<GainNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);

  const startedAtCtxTimeRef = useRef(0);
  const offsetSecRef = useRef(0);
  const deckRef = useRef<'A' | 'B'>('B');
  const canvasRef = useRef<HTMLCanvasElement>(null);

  deckRef.current = deck;

  const stopSources = () => {
    try {
      srcARef.current?.stop();
    } catch {
      // ignore
    }
    try {
      srcBRef.current?.stop();
    } catch {
      // ignore
    }
    srcARef.current = null;
    srcBRef.current = null;
  };

  useEffect(() => {
    let cancelled = false;
    stopSources();
    setPlaying(false);
    setLoading(true);
    setLoadError(null);
    offsetSecRef.current = 0;
    setCurrentTime(0);

    (async () => {
      try {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!ctxRef.current) ctxRef.current = new AudioCtx();
        const ctx = ctxRef.current;

        const [resA, resB] = await Promise.all([fetch(sourceUrl), fetch(outputUrl)]);
        const [arrA, arrB] = await Promise.all([resA.arrayBuffer(), resB.arrayBuffer()]);
        const [decA, decB] = await Promise.all([
          ctx.decodeAudioData(arrA.slice(0)),
          ctx.decodeAudioData(arrB.slice(0)),
        ]);

        if (cancelled) return;
        bufARef.current = decA;
        bufBRef.current = decB;
        peaksARef.current = extractPeaks(decA);
        peaksBRef.current = extractPeaks(decB);
        setDuration(Math.max(decA.duration, decB.duration));
        setLoading(false);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : '音频解码失败');
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      stopSources();
    };
  }, [sourceUrl, outputUrl]);

  // Properly release Web AudioContext on unmount to prevent Chromium AudioContext quota exhaustion
  useEffect(() => {
    return () => {
      stopSources();
      if (ctxRef.current) {
        ctxRef.current.close().catch(() => {});
        ctxRef.current = null;
      }
    };
  }, []);

  const startPlaybackAt = (offsetSec: number) => {
    const ctx = ctxRef.current;
    const bufA = bufARef.current;
    const bufB = bufBRef.current;
    if (!ctx || !bufA || !bufB) return;

    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    stopSources();

    const safeOffset = Math.max(0, Math.min(offsetSec, Math.max(0.01, duration - 0.02)));
    const sA = ctx.createBufferSource();
    const sB = ctx.createBufferSource();
    const gA = ctx.createGain();
    const gB = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.78;

    sA.buffer = bufA;
    sB.buffer = bufB;

    const now = ctx.currentTime;
    gA.gain.setValueAtTime(deckRef.current === 'A' ? 1 : 0, now);
    gB.gain.setValueAtTime(deckRef.current === 'B' ? 1 : 0, now);

    sA.connect(gA);
    sB.connect(gB);
    gA.connect(analyser);
    gB.connect(analyser);
    analyser.connect(ctx.destination);

    sA.start(0, Math.min(safeOffset, Math.max(0, bufA.duration - 0.01)));
    sB.start(0, Math.min(safeOffset, Math.max(0, bufB.duration - 0.01)));

    srcARef.current = sA;
    srcBRef.current = sB;
    gainARef.current = gA;
    gainBRef.current = gB;
    analyserRef.current = analyser;
    startedAtCtxTimeRef.current = ctx.currentTime - safeOffset;
    offsetSecRef.current = safeOffset;
    setPlaying(true);

    sB.onended = () => {
      if (srcBRef.current === sB) {
        const elapsed = ctx.currentTime - startedAtCtxTimeRef.current;
        if (elapsed >= duration - 0.08) {
          stopSources();
          offsetSecRef.current = 0;
          setCurrentTime(0);
          setPlaying(false);
        }
      }
    };
  };

  const togglePlay = () => {
    if (loading || loadError) return;
    if (playing) {
      const ctx = ctxRef.current;
      if (ctx) {
        offsetSecRef.current = Math.min(duration, ctx.currentTime - startedAtCtxTimeRef.current);
        setCurrentTime(offsetSecRef.current);
      }
      stopSources();
      setPlaying(false);
    } else {
      startPlaybackAt(offsetSecRef.current >= duration - 0.05 ? 0 : offsetSecRef.current);
    }
  };

  const switchDeck = (next: 'A' | 'B') => {
    setDeck(next);
    deckRef.current = next;
    const ctx = ctxRef.current;
    if (ctx && gainARef.current && gainBRef.current) {
      const now = ctx.currentTime;
      gainARef.current.gain.setTargetAtTime(next === 'A' ? 1 : 0, now, 0.005);
      gainBRef.current.gain.setTargetAtTime(next === 'B' ? 1 : 0, now, 0.005);
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.key === 'a' || e.key === 'A') switchDeck('A');
      else if (e.key === 'b' || e.key === 'B') switchDeck('B');
      else if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    let raf = 0;
    const draw = () => {
      let cur = offsetSecRef.current;
      if (playing && ctxRef.current) {
        cur = Math.min(duration, Math.max(0, ctxRef.current.currentTime - startedAtCtxTimeRef.current));
        setCurrentTime(cur);
      }

      const dpr = window.devicePixelRatio || 1;
      const cssW = canvas.clientWidth || 640;
      const cssH = canvas.clientHeight || 168;
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx2d.clearRect(0, 0, cssW, cssH);

      const activeColor = deckRef.current === 'B' ? '#859ee3' : '#a8b0c0';
      const dimColor = deckRef.current === 'B' ? 'rgba(133,158,227,0.34)' : 'rgba(168,176,192,0.30)';

      if (viewMode === 'fft' && analyserRef.current && playing) {
        const analyser = analyserRef.current;
        const freqData = new Uint8Array(analyser.frequencyBinCount);
        analyser.getByteFrequencyData(freqData);
        const bars = 64;
        const gap = 3;
        const barW = (cssW - 16 - gap * (bars - 1)) / bars;
        for (let i = 0; i < bars; i++) {
          const val = freqData[i] / 255;
          const h = Math.max(3, val * (cssH - 28));
          const x = 8 + i * (barW + gap);
          ctx2d.fillStyle = activeColor;
          ctx2d.beginPath();
          ctx2d.roundRect(x, cssH - 12 - h, barW, h, 2);
          ctx2d.fill();
        }
        ctx2d.fillStyle = 'rgba(168,176,192,0.85)';
        ctx2d.font = '10px "JetBrains Mono", monospace';
        ctx2d.fillText('100Hz', 10, 14);
        ctx2d.fillText('4kHz', cssW * 0.36, 14);
        ctx2d.fillText('12kHz', cssW * 0.68, 14);
        ctx2d.fillText('20kHz', cssW - 44, 14);
      } else {
        const peaks = deckRef.current === 'A' ? peaksARef.current : peaksBRef.current;
        const progressRatio = duration > 0 ? cur / duration : 0;

        // Crisp 0 dB center axis + faint amplitude guide ticks
        ctx2d.fillStyle = 'rgba(168,176,192,0.18)';
        ctx2d.fillRect(8, cssH / 2 - 0.5, cssW - 16, 1);
        ctx2d.fillStyle = 'rgba(168,176,192,0.08)';
        ctx2d.fillRect(8, cssH * 0.25, cssW - 16, 1);
        ctx2d.fillRect(8, cssH * 0.75, cssW - 16, 1);

        if (peaks.length > 0) {
          const gap = 2.5;
          const barW = (cssW - 16 - gap * (peaks.length - 1)) / peaks.length;
          for (let i = 0; i < peaks.length; i++) {
            const x = 8 + i * (barW + gap);
            const h = Math.max(5, peaks[i] * (cssH - 34));
            const frac = (i + 0.5) / peaks.length;
            ctx2d.fillStyle = frac <= progressRatio ? activeColor : dimColor;
            ctx2d.beginPath();
            ctx2d.roundRect(x, (cssH - h) / 2, barW, h, 1.5);
            ctx2d.fill();
          }
        }

        const headX = 8 + progressRatio * (cssW - 16);
        ctx2d.fillStyle = '#859ee3';
        ctx2d.fillRect(headX - 0.75, 8, 1.5, cssH - 16);

        ctx2d.fillStyle = 'rgba(180,188,205,0.75)';
        ctx2d.font = '10px "JetBrains Mono", monospace';
        ctx2d.fillText('0 dB', 10, 16);
      }

      if (playing) raf = requestAnimationFrame(draw);
    };

    draw();
    return () => cancelAnimationFrame(raf);
  }, [playing, deck, viewMode, loading, duration, currentTime]);

  const handleScrub = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
    const nextSec = ratio * duration;
    offsetSecRef.current = nextSec;
    setCurrentTime(nextSec);
    if (playing) startPlaybackAt(nextSec);
  };

  const sampleRate = fitSampleRate(outputFormat, options.sampleRate);
  const channelCount = options.channels === 'mono' ? 1 : 2;
  const bitrates = [...audioBitratesFor(outputFormat, sampleRate, channelCount)].reverse();
  const bitrate = fitAudioBitrate(outputFormat, options.audioBitrate, sampleRate, channelCount);
  const supportsBitrate = bitrates.length > 0;
  const progressPct = duration > 0 ? Math.round((currentTime / duration) * 100) : 0;

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/65 p-4 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick(540);
                switchDeck('A');
              }}
              className={`desk-btn font-mono-tech flex h-7.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer ${
                deck === 'A' ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${deck === 'A' ? 'bg-[var(--accent)]' : 'bg-[var(--ink-3)]'}`} />
              <span>A · {sourceLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                soundEngine.playClick(640);
                switchDeck('B');
              }}
              className={`desk-btn font-mono-tech flex h-7.5 items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer ${
                deck === 'B' ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${deck === 'B' ? 'bg-[var(--accent)]' : 'bg-[var(--ink-3)]'}`} />
              <span>B · {outputLabel}</span>
            </button>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setViewMode('waveform')}
              className={`desk-btn flex h-7.5 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer ${
                viewMode === 'waveform' ? 'desk-btn-active' : 'text-[var(--ink-2)]'
              }`}
            >
              <Waveform size={13} />
              <span>{lang === 'zh' ? '真实波形' : 'Waveform'}</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('fft')}
              className={`desk-btn flex h-7.5 items-center gap-1 rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer ${
                viewMode === 'fft' ? 'desk-btn-active' : 'text-[var(--ink-2)]'
              }`}
            >
              <ChartBar size={13} />
              <span>{lang === 'zh' ? '实时频谱' : 'Live FFT'}</span>
            </button>
          </div>
        </div>

        <div className="relative overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-canvas)]">
          {loading ? (
            <div className="flex h-[204px] items-center justify-center font-mono-tech text-[11.5px] text-[var(--ink-3)]">
              {lang === 'zh' ? '正在解码双轨 PCM 波形...' : 'Decoding dual-deck PCM samples...'}
            </div>
          ) : loadError ? (
            <div className="flex h-[204px] items-center justify-center text-[12px] text-[var(--danger)]">
              {loadError}
            </div>
          ) : (
            <canvas ref={canvasRef} onPointerDown={handleScrub} className="block h-[204px] w-full cursor-pointer" />
          )}
          <span className="pointer-events-none absolute right-2.5 bottom-2 font-mono-tech text-[10.5px] text-[var(--ink-2)]">
            {deck === 'A'
              ? lang === 'zh'
                ? '监听原音 A'
                : 'Monitoring A'
              : lang === 'zh'
                ? '监听输出 B'
                : 'Monitoring B'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={loading || Boolean(loadError)}
            onClick={togglePlay}
            className="desk-btn-primary flex h-8 items-center gap-1.5 rounded-md px-3.5 text-[12px] font-medium cursor-pointer"
          >
            {playing ? <Pause size={13} weight="fill" /> : <Play size={13} weight="fill" />}
            <span>
              {playing ? (lang === 'zh' ? '暂停' : 'Pause') : lang === 'zh' ? '同步播放 A/B' : 'Play A/B'}
            </span>
          </button>

          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(duration * 100))}
            value={Math.round(currentTime * 100)}
            style={{ '--slider-pct': `${progressPct}%` } as React.CSSProperties}
            onChange={(e) => {
              const nextSec = Number(e.target.value) / 100;
              offsetSecRef.current = nextSec;
              setCurrentTime(nextSec);
              if (playing) startPlaybackAt(nextSec);
            }}
            className="desk-slider flex-1 min-w-[120px]"
            aria-label="Playback position"
          />

          <span className="font-mono-tech shrink-0 text-[11.5px] text-[var(--ink-2)]">
            {formatTimecode(currentTime)} <span className="text-[var(--ink-3)]">/ {formatTimecode(duration)}</span>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--ink-3)]">
          <kbd className="kbd-chip">Space</kbd>
          <span>{lang === 'zh' ? '播放暂停' : 'Play/Pause'}</span>
          <span className="opacity-50">·</span>
          <kbd className="kbd-chip">A</kbd>
          <kbd className="kbd-chip">B</kbd>
          <span>{lang === 'zh' ? '5 ms 零爆音盲听切换 · 点击波形任意位置跳转' : '5 ms gapless A/B crossfade · Click waveform to scrub'}</span>
        </div>
      </div>

      {/* Codec Telemetry Grid (Active monitored deck clearly highlighted) */}
      <div className="grid grid-cols-2 gap-3">
        <div
          onClick={() => switchDeck('A')}
          className={`rounded-lg border p-3 font-mono-tech text-[11.5px] cursor-pointer transition-colors ${
            deck === 'A'
              ? 'border-[var(--accent)] bg-[var(--bg-surface)]/85'
              : 'border-[var(--border)] bg-[var(--bg-surface)]/45 hover:border-[var(--border-strong)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-[10.5px] font-medium ${deck === 'A' ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'}`}>
              DECK A · {sourceLabel}
            </span>
            {deck === 'A' && (
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--accent)]">
                {lang === 'zh' ? '监听中' : 'Active'}
              </span>
            )}
          </div>
          <p className="mt-1.5 font-medium text-[var(--ink)]">
            {sourceMeta?.audioCodec?.toUpperCase().replace('PCM_S16LE', 'PCM 16-bit') || sourceLabel} ·{' '}
            {sourceMeta?.sampleRate ? `${sourceMeta.sampleRate / 1000} kHz` : '44.1 kHz'} ·{' '}
            {sourceMeta?.channels === 1 ? 'Mono' : 'Stereo'}
          </p>
          {sourceMeta?.bitrate && <p className="mt-0.5 text-[11px] text-[var(--ink-2)]">{sourceMeta.bitrate} kbps</p>}
        </div>

        <div
          onClick={() => switchDeck('B')}
          className={`rounded-lg border p-3 font-mono-tech text-[11.5px] cursor-pointer transition-colors ${
            deck === 'B'
              ? 'border-[var(--accent)] bg-[var(--bg-surface)]/85'
              : 'border-[var(--border)] bg-[var(--bg-surface)]/45 hover:border-[var(--border-strong)]'
          }`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-[10.5px] font-medium ${deck === 'B' ? 'text-[var(--accent)]' : 'text-[var(--ink-3)]'}`}>
              DECK B · {outputLabel}
            </span>
            {deck === 'B' && (
              <span className="rounded bg-[var(--accent-soft)] px-1.5 py-0.5 font-sans text-[10px] font-medium text-[var(--accent)]">
                {lang === 'zh' ? '监听中' : 'Active'}
              </span>
            )}
          </div>
          <p className="mt-1.5 font-medium text-[var(--ink)]">
            {outputMeta?.audioCodec?.toUpperCase().replace('PCM_S16LE', 'PCM 16-bit') || outputLabel} ·{' '}
            {outputMeta?.sampleRate ? `${outputMeta.sampleRate / 1000} kHz` : '44.1 kHz'} ·{' '}
            {outputMeta?.channels === 1 ? 'Mono' : 'Stereo'}
          </p>
          {outputMeta?.bitrate && <p className="mt-0.5 text-[11px] text-[var(--ink-2)]">{outputMeta.bitrate} kbps</p>}
        </div>
      </div>

      {/* Inline Bitrate & Channel Re-Encode Strip (hidden in read-only history snapshots) */}
      {canLiveTune && (
      <div className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/55 p-3 space-y-2.5">
        <div className="flex items-center justify-between text-[11.5px]">
          <span className="font-medium text-[var(--ink-2)]">
            {lang === 'zh' ? '实时重编码调谐' : 'Live Re-Encode Tuning'}
          </span>
          {reencoding && (
            <span className="font-mono-tech text-[11px] text-[var(--accent)]">
              {lang === 'zh' ? 'FFmpeg 处理中...' : 'Encoding...'}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {supportsBitrate && (
            <div className="inline-flex items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-0.5">
              {bitrates.map((br) => {
                const active = bitrate === br;
                return (
                  <button
                    key={br}
                    type="button"
                    disabled={reencoding}
                    onClick={() => onReencode({ audioBitrate: br })}
                    className={`font-mono-tech rounded px-2 py-1 text-[11px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                        : 'text-[var(--ink-2)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {br}
                  </button>
                );
              })}
            </div>
          )}

          {supportsBitrate && <span className="h-4 w-px bg-[var(--border-strong)]" />}

          {/* Explicit Stereo / Mono segmented switch synced to actual channel state */}
          {hasChannelChoice(outputFormat) && (
            <div className="inline-flex items-center overflow-hidden rounded-md border border-[var(--border)] bg-[var(--bg-canvas)] p-0.5">
              {(['stereo', 'mono'] as const).map((ch) => {
                const active = (options.channels ?? 'stereo') === ch;
                return (
                  <button
                    key={ch}
                    type="button"
                    disabled={reencoding}
                    onClick={() => {
                      if (!active) onReencode({ channels: ch });
                    }}
                    className={`rounded px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] font-semibold'
                        : 'text-[var(--ink-2)] hover:text-[var(--ink)]'
                    }`}
                  >
                    {ch === 'stereo' ? (lang === 'zh' ? '立体声' : 'Stereo') : lang === 'zh' ? '单声道' : 'Mono'}
                  </button>
                );
              })}
            </div>
          )}

          <span className="h-4 w-px bg-[var(--border-strong)]" />

          <button
            type="button"
            disabled={reencoding}
            onClick={() => onReencode({ normalizeAudio: !options.normalizeAudio })}
            className={`desk-btn rounded-md px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
              options.normalizeAudio ? 'desk-btn-active border-[var(--accent)]' : 'text-[var(--ink-2)]'
            }`}
          >
            {lang === 'zh' ? '响度均衡' : 'Loudnorm'}
          </button>
        </div>
      </div>
      )}
    </div>
  );
}

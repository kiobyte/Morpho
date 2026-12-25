import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play } from '@phosphor-icons/react';
import type { FileMetadata, FormatCategory } from '../../shared/types';
import { FormIcon } from '../form/FormIcon';
import { labelOf } from '../form/formats';
import { getLang, tr } from '../i18n/lang';
import { Choice, isTyping } from '../ui/controls';
import { formatTimecode } from '../utils/formatUtils';
import { useSize } from '../ui/useSize';

interface Track {
  url: string;
  format: string;
  category: FormatCategory;
  meta?: FileMetadata;
}

type Side = 'before' | 'after';

/** Short enough to go unnoticed, long enough not to click. */
const FADE = 0.005;

function peaksOf(buffer: AudioBuffer, count: number): number[] {
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
  const block = Math.max(1, Math.floor(buffer.length / count));
  const stride = Math.max(1, Math.floor(block / 160));
  const peaks = Array.from({ length: count }, (_, i) => {
    let peak = 0;
    for (const data of channels) for (let j = i * block; j < (i + 1) * block; j += stride) peak = Math.max(peak, Math.abs(data[j] ?? 0));
    return peak;
  });
  const loudest = Math.max(0.001, ...peaks);
  return peaks.map((p) => p / loudest);
}

/** Both tracks run together and only one is heard, so changing over keeps the place in the music. */
export function CompareAudio({ before, after }: { before: Track; after: Track }) {
  const context = useRef<AudioContext | null>(null);
  const buffers = useRef<Record<Side, AudioBuffer> | null>(null);
  const playing = useRef<{ sources: AudioBufferSourceNode[]; gains: Record<Side, GainNode>; analyser: AnalyserNode; startedAt: number } | null>(null);
  const place = useRef(0);

  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [side, setSide] = useState<Side>('after');
  const [isPlaying, setIsPlaying] = useState(false);
  const [view, setView] = useState<'wave' | 'spectrum'>('wave');
  const [time, setTime] = useState(0);
  const sideNow = useRef(side);
  sideNow.current = side;

  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = useSize(box);
  const bars = Math.max(24, Math.floor(width / 7));
  const peaks = useMemo(
    () => (state === 'ready' && width > 0 ? { before: peaksOf(buffers.current!.before, bars), after: peaksOf(buffers.current!.after, bars) } : null),
    [state, bars, width]
  );
  const duration = state === 'ready' ? Math.max(buffers.current!.before.duration, buffers.current!.after.duration) : 0;

  const stop = useCallback(() => {
    const now = playing.current;
    if (!now) return;
    playing.current = null;
    for (const s of now.sources) {
      s.onended = null;
      s.stop();
      s.disconnect();
    }
    now.analyser.disconnect();
  }, []);

  useEffect(() => {
    let current = true;
    const ctx = new AudioContext();
    context.current = ctx;
    setState('loading');
    place.current = 0;
    setTime(0);
    const decode = (url: string) =>
      fetch(url)
        .then((r) => r.arrayBuffer())
        .then((data) => ctx.decodeAudioData(data));
    Promise.all([decode(before.url), decode(after.url)])
      .then(([a, b]) => {
        if (!current) return;
        buffers.current = { before: a, after: b };
        setState('ready');
      })
      .catch(() => current && setState('failed'));
    return () => {
      current = false;
      stop();
      setIsPlaying(false);
      void ctx.close();
    };
  }, [before.url, after.url, stop]);

  const play = (from: number) => {
    const ctx = context.current!;
    void ctx.resume();
    stop();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    analyser.smoothingTimeConstant = 0.8;
    analyser.connect(ctx.destination);
    const start = from >= duration - 0.05 ? 0 : from;
    const gains = {} as Record<Side, GainNode>;
    const sources = (['before', 'after'] as const).map((which) => {
      const source = ctx.createBufferSource();
      const gain = ctx.createGain();
      source.buffer = buffers.current![which];
      gain.gain.value = which === sideNow.current ? 1 : 0;
      source.connect(gain).connect(analyser);
      source.start(0, Math.min(start, source.buffer.duration));
      gains[which] = gain;
      return source;
    });
    const longest = buffers.current!.before.duration >= buffers.current!.after.duration ? sources[0] : sources[1];
    longest.onended = () => {
      stop();
      place.current = 0;
      setTime(0);
      setIsPlaying(false);
    };
    playing.current = { sources, gains, analyser, startedAt: ctx.currentTime - start };
    place.current = start;
    setIsPlaying(true);
  };
  const pause = () => {
    place.current = Math.min(duration, context.current!.currentTime - playing.current!.startedAt);
    stop();
    setIsPlaying(false);
  };
  const toggle = () => state === 'ready' && (playing.current ? pause() : play(place.current));
  const hear = (next: Side) => {
    setSide(next);
    const now = playing.current;
    if (!now) return;
    const at = context.current!.currentTime;
    now.gains.before.gain.setTargetAtTime(next === 'before' ? 1 : 0, at, FADE);
    now.gains.after.gain.setTargetAtTime(next === 'after' ? 1 : 0, at, FADE);
  };
  const seek = (to: number) => {
    place.current = Math.min(duration, Math.max(0, to));
    setTime(place.current);
    if (playing.current) play(place.current);
  };

  const keys = useRef({ toggle, hear });
  keys.current = { toggle, hear };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        keys.current.toggle();
      } else if (e.key.toLowerCase() === 'a') keys.current.hear('before');
      else if (e.key.toLowerCase() === 'b') keys.current.hear('after');
    };
    window.addEventListener('keydown', down);
    return () => window.removeEventListener('keydown', down);
  }, []);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !peaks) return;
    const ratio = window.devicePixelRatio;
    c.width = Math.round(width * ratio);
    c.height = Math.round(height * ratio);
    const g = c.getContext('2d')!;
    g.scale(ratio, ratio);
    const style = getComputedStyle(c);
    const wave = style.getPropertyValue('--wave-audio');
    const rest = style.getPropertyValue('--edge');
    const ink = style.getPropertyValue('--ink');
    let frame = 0;
    const draw = () => {
      const now = playing.current;
      if (now) {
        place.current = Math.min(duration, context.current!.currentTime - now.startedAt);
        setTime(place.current);
      }
      g.clearRect(0, 0, width, height);
      const step = width / bars;
      const thick = Math.max(2, step - 3);
      if (view === 'spectrum') {
        const bins = new Uint8Array(1024);
        now?.analyser.getByteFrequencyData(bins);
        const top = context.current!.sampleRate / 2;
        g.fillStyle = side === 'after' ? wave : rest;
        for (let i = 0; i < bars; i++) {
          // Each octave gets the same width, as the ear hears it
          const hz = (share: number) => 40 * (Math.min(20000, top) / 40) ** share;
          const from = Math.floor((hz(i / bars) / top) * 1024);
          const to = Math.max(from + 1, Math.floor((hz((i + 1) / bars) / top) * 1024));
          let v = 0;
          for (let b = from; b < to; b++) v = Math.max(v, bins[b]);
          const h = Math.max(3, (v / 255) * (height - 16));
          g.beginPath();
          g.roundRect(i * step, height - 8 - h, thick, h, thick / 2);
          g.fill();
        }
      } else {
        const share = duration > 0 ? place.current / duration : 0;
        // What is heard stands up, the other one hangs below it
        for (const [which, up] of [['before', true], ['after', false]] as const) {
          const heard = which === side;
          for (let i = 0; i < bars; i++) {
            const h = Math.max(2, peaks[which][i] * (height / 2 - 14));
            g.globalAlpha = heard ? ((i + 0.5) / bars <= share ? 1 : 0.42) : 0.22;
            g.fillStyle = heard ? wave : rest;
            g.beginPath();
            g.roundRect(i * step, up ? height / 2 - 2 - h : height / 2 + 2, thick, h, thick / 2);
            g.fill();
          }
        }
        g.globalAlpha = 1;
        g.fillStyle = ink;
        g.beginPath();
        g.roundRect(Math.min(width - 2.5, share * width), 0, 2.5, height, 1.25);
        g.fill();
      }
      if (now) frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [peaks, side, view, isPlaying, width, height, bars, duration, time]);

  const facts = (t: Track) =>
    [
      t.meta?.sampleRate && `${Math.round(t.meta.sampleRate / 100) / 10} kHz`,
      t.meta?.channels && (t.meta.channels === 1 ? tr('单声道', 'mono') : t.meta.channels === 2 ? tr('立体声', 'stereo') : tr(`${t.meta.channels} 声道`, `${t.meta.channels} channels`)),
      t.meta?.bitrate && `${t.meta.bitrate} kbps`,
    ]
      .filter(Boolean)
      .join(getLang() === 'zh' ? '，' : ', ');

  return (
    <div className="flex h-full flex-col gap-4">
      <div role="radiogroup" aria-label={tr('听哪一个', 'Which one to hear')} className="grid shrink-0 grid-cols-2 gap-2">
        {([['before', before, 'A'], ['after', after, 'B']] as const).map(([which, track, letter]) => (
          <button
            key={which}
            type="button"
            role="radio"
            aria-checked={side === which}
            onClick={() => hear(which)}
            className={`flex items-center gap-3 rounded-[14px] px-4 py-3 text-left transition-[background-color,box-shadow,scale] duration-200 ease-out active:scale-[0.985] ${side === which ? 'bg-tint shadow-[inset_0_0_0_2px_var(--hue)]' : 'bg-well hover:bg-[color-mix(in_srgb,var(--ink)_7%,var(--well))]'}`}
          >
            <FormIcon format={track.format} category={track.category} size={40} muted={side !== which} />
            <span className="min-w-0 flex-1">
              <span className="block font-semibold">{which === 'before' ? tr(`原来的 ${labelOf(track.format)}`, `Original ${labelOf(track.format)}`) : tr(`转好的 ${labelOf(track.format)}`, `New ${labelOf(track.format)}`)}</span>
              <span className="block truncate text-[13px] text-soft">{facts(track)}</span>
            </span>
            <kbd>{letter}</kbd>
          </button>
        ))}
      </div>
      <div
        ref={box}
        role="slider"
        tabIndex={0}
        aria-label={tr('播放位置', 'Position')}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(time)}
        aria-valuetext={formatTimecode(time)}
        className="relative min-h-40 flex-1 cursor-pointer touch-none rounded-lg"
        onPointerDown={(e) => {
          if (e.button !== 0 || state !== 'ready') return;
          e.currentTarget.setPointerCapture(e.pointerId);
          seek(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * duration);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && seek(((e.clientX - e.currentTarget.getBoundingClientRect().left) / width) * duration)}
        onKeyDown={(e) => {
          const step = { ArrowLeft: -5, ArrowRight: 5 }[e.key];
          if (!step) return;
          e.preventDefault();
          seek(place.current + step);
        }}
      >
        <canvas ref={canvas} className="absolute inset-0 size-full" />
        {state !== 'ready' && (
          <p className="absolute inset-0 grid place-items-center text-soft">
            {state === 'loading' ? tr('正在读取声音', 'Reading the sound') : tr('这里放不了这种音频。转换没有问题，可以用别的播放器打开。', 'This kind of audio cannot be played here. The conversion is fine, open it in another player.')}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-4 px-2 pb-2">
        <button type="button" className="btn btn-main size-12 rounded-full p-0" aria-label={isPlaying ? tr('暂停', 'Pause') : tr('播放', 'Play')} disabled={state !== 'ready'} onClick={toggle}>
          {isPlaying ? <Pause size={18} weight="fill" /> : <Play size={18} weight="fill" />}
        </button>
        <p className="name text-[19px]">
          {formatTimecode(time)}
          <span className="font-normal text-soft"> / {formatTimecode(duration)}</span>
        </p>
        <p className="ml-2 text-[13px] text-soft">{tr('播放时按 A、B 换着听，位置不变', 'Press A or B while playing to change over without losing the place')}</p>
        <div className="ml-auto">
          <Choice
            label={tr('显示', 'Show')}
            value={view}
            options={[
              { value: 'wave', label: tr('波形', 'Waveform') },
              { value: 'spectrum', label: tr('频谱', 'Spectrum') },
            ]}
            onChange={setView}
          />
        </div>
      </div>
    </div>
  );
}

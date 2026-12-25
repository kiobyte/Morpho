import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { FormatDefinition } from '../../shared/types';
import { isComposing } from '../ui/controls';
import { tr } from '../i18n/lang';
import { calm } from '../form/stage';
import { soundEngine } from '../utils/soundEngine';

interface FormatWheelProps {
  formats: FormatDefinition[];
  value: string;
  disabled?: boolean;
  onChange: (id: string) => void;
  /** Where the wheel stands while it turns: between `at` and `at + 1`. */
  onTurn?: (position: number) => void;
}

const SIZE = 46;
const PITCH = 104;
/** How wide the name in the middle is meant to be. */
const FULL = 236;
/** In a wide page everything is larger by this. */
const largerIn = (width: number) => Math.min(1.34, Math.max(1, width / 460));
/** How far a thrown wheel runs on: it loses this share of its speed each millisecond. */
const GLIDE = 0.9955;

/** Widths of a name at the narrow and the wide end of the typeface. */
const measured = new Map<string, [number, number]>();
function measure(label: string): [number, number] {
  let widths = measured.get(label);
  if (!widths) {
    const probe = document.createElement('span');
    probe.textContent = label;
    probe.className = 'name';
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font-size:${SIZE}px;font-weight:800`;
    document.body.append(probe);
    widths = [50, 150].map((wdth) => {
      probe.style.fontStretch = `${wdth}%`;
      return probe.offsetWidth;
    }) as [number, number];
    probe.remove();
    if (document.fonts.check(`800 ${SIZE}px "Anybody Variable"`)) measured.set(label, widths);
  }
  return widths;
}

/**
 * The formats a file can become, on a wheel: drag it, scroll it, use the arrow keys or type a name. The name in the
 * middle takes all the width the typeface has.
 */
export function FormatWheel({ formats, value, disabled, onChange, onTurn }: FormatWheelProps) {
  const box = useRef<HTMLDivElement>(null);
  const names = useRef<Array<HTMLButtonElement | null>>([]);
  const state = useRef({ position: 0, speed: 0, goal: 0, held: false, frame: 0, last: 0, shown: 0 });
  const latest = useRef({ formats, value, onChange, onTurn });
  latest.current = { formats, value, onChange, onTurn };

  const draw = useCallback(() => {
    const { position } = state.current;
    const { formats } = latest.current;
    const width = box.current?.clientWidth ?? 600;
    const k = largerIn(width);
    formats.forEach((format, i) => {
      const el = names.current[i];
      if (!el) return;
      const d = i - position;
      const far = Math.abs(d);
      if (far * PITCH * k > width / 2 + PITCH) {
        el.style.visibility = 'hidden';
        return;
      }
      const near = Math.max(0, 1 - far);
      const [narrow, wide] = measure(format.label);
      const stretch = Math.min(150, Math.max(50, 50 + ((FULL - narrow) / Math.max(1, wide - narrow)) * 100));
      const push = Math.sign(d) * Math.min(1, far) * (FULL / 2 - PITCH * 0.36);
      const label = el.firstElementChild as HTMLElement;
      const scale = 0.4 + 0.6 * near * near * (3 - 2 * near);
      label.style.fontStretch = `${75 + (stretch - 75) * near}%`;
      label.style.fontWeight = String(Math.round(600 + 200 * near));
      el.style.visibility = 'visible';
      el.style.transform = `translate(-50%, 0) translateX(${(d * PITCH + push) * k}px) scale(${scale * k})`;
      el.style.opacity = String(Math.max(0.12, far < 1 ? 1 - far * 0.42 : 0.7 - far * 0.12));
    });
    box.current?.style.setProperty('--turn', `${-position * PITCH * k}px`);
    box.current?.style.setProperty('--pitch', `${(PITCH * k) / 8}px`);
  }, []);

  const run = useCallback(() => {
    const s = state.current;
    if (s.frame) return;
    s.last = performance.now();
    const tick = (time: number) => {
      s.frame = 0;
      const dt = Math.min(0.032, (time - s.last) / 1000);
      s.last = time;
      if (!s.held) {
        if (calm()) {
          s.position = s.goal;
          s.speed = 0;
        }
        for (let k = 0; k < 4; k++) {
          s.speed += (210 * (s.goal - s.position) - 26 * s.speed) * (dt / 4);
          s.position += s.speed * (dt / 4);
        }
        if (Math.abs(s.goal - s.position) < 0.002 && Math.abs(s.speed) < 0.02) {
          s.position = s.goal;
          s.speed = 0;
        }
      }
      const nearest = Math.round(s.position);
      if (nearest !== s.shown) {
        s.shown = nearest;
        soundEngine.playClick(540 + (nearest % 7) * 34);
      }
      draw();
      latest.current.onTurn?.(Math.min(latest.current.formats.length - 1, Math.max(0, s.position)));
      if (s.held || s.position !== s.goal) s.frame = requestAnimationFrame(tick);
    };
    s.frame = requestAnimationFrame(tick);
  }, [draw]);

  const go = useCallback(
    (index: number) => {
      const { formats, value, onChange } = latest.current;
      const next = Math.min(formats.length - 1, Math.max(0, index));
      state.current.goal = next;
      run();
      if (formats[next] && formats[next].id !== value) onChange(formats[next].id);
    },
    [run]
  );

  // Another file, or a format chosen elsewhere
  const ids = formats.map((f) => f.id).join();
  const shownIds = useRef('');
  useLayoutEffect(() => {
    const s = state.current;
    const at = Math.max(0, latest.current.formats.findIndex((f) => f.id === value));
    if (s.held) return;
    s.goal = at;
    if (shownIds.current !== ids) {
      shownIds.current = ids;
      s.position = at;
      s.speed = 0;
      s.shown = at;
      draw();
    } else if (s.position !== at) {
      run();
    }
  }, [ids, value, draw, run]);

  useEffect(() => {
    const observer = new ResizeObserver(draw);
    observer.observe(box.current!);
    void document.fonts.load(`800 ${SIZE}px "Anybody Variable"`).then(draw);
    const s = state.current;
    return () => {
      observer.disconnect();
      cancelAnimationFrame(s.frame);
      s.frame = 0;
    };
  }, [draw]);

  // React listens to the wheel passively, and then the page would scroll along
  useEffect(() => {
    const el = box.current!;
    let sum = 0;
    const onWheel = (e: WheelEvent) => {
      if (disabled || e.ctrlKey) return;
      e.preventDefault();
      sum += Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (Math.abs(sum) < 40) return;
      go(state.current.goal + Math.sign(sum));
      sum = 0;
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [disabled, go]);

  const typed = useRef({ text: '', at: 0 });
  const drag = useRef<{ pitch: number; x: number; position: number; moved: boolean; trail: Array<[number, number]> } | null>(null);
  const current = formats.find((f) => f.id === value);

  return (
    <div
      ref={box}
      role="listbox"
      tabIndex={disabled ? -1 : 0}
      aria-label={tr('转换成', 'Convert to')}
      aria-activedescendant={current && `wheel-${current.id}`}
      aria-disabled={disabled}
      className={`@container relative h-[100px] w-full touch-none overflow-hidden rounded-2xl [mask-image:linear-gradient(to_right,transparent,#000_16%,#000_84%,transparent)] ${disabled ? 'pointer-events-none' : 'cursor-grab active:cursor-grabbing'}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        // Catches the wheel while it is still running
        const s = state.current;
        if (Math.abs(s.speed) > 0.6) s.goal = s.position;
        drag.current = { pitch: PITCH * largerIn(e.currentTarget.clientWidth), x: e.clientX, position: s.position, moved: false, trail: [[e.clientX, e.timeStamp]] };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        if (!d.moved) {
          if (Math.abs(e.clientX - d.x) < 5) return;
          d.moved = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          state.current.held = true;
        }
        const last = formats.length - 1;
        let position = d.position - (e.clientX - d.x) / d.pitch;
        // Beyond the ends it gives way less and less
        const soften = (over: number) => (over * 0.55 * 3) / (3 + 0.55 * over);
        if (position < 0) position = -soften(-position);
        if (position > last) position = last + soften(position - last);
        state.current.position = position;
        d.trail = [...d.trail.filter(([, t]) => e.timeStamp - t < 90), [e.clientX, e.timeStamp]];
        run();
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        drag.current = null;
        const s = state.current;
        if (!d?.moved) {
          if (s.goal !== Math.round(s.goal)) go(Math.round(s.goal));
          return;
        }
        s.held = false;
        const [x, t] = d.trail[0];
        s.speed = -(e.clientX - x) / d.pitch / Math.max(0.016, (e.timeStamp - t) / 1000);
        go(Math.round(s.position + (s.speed / 1000) * (GLIDE / (1 - GLIDE))));
      }}
      onPointerCancel={() => {
        drag.current = null;
        state.current.held = false;
        go(Math.round(state.current.position));
      }}
      onKeyDown={(e) => {
        if (isComposing(e) || e.ctrlKey || e.metaKey || e.altKey) return;
        const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (step) go(state.current.goal + step);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(formats.length - 1);
        else if (/^[a-z0-9]$/i.test(e.key)) {
          const t = typed.current;
          t.text = Date.now() - t.at < 900 ? t.text + e.key.toLowerCase() : e.key.toLowerCase();
          t.at = Date.now();
          const at = formats.findIndex((f) => f.id.startsWith(t.text) || f.label.toLowerCase().startsWith(t.text));
          if (at >= 0) go(at);
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {formats.map((format, i) => (
        <button
          key={format.id}
          id={`wheel-${format.id}`}
          ref={(el) => {
            names.current[i] = el;
          }}
          type="button"
          role="option"
          aria-selected={format.id === value}
          tabIndex={-1}
          onClick={() => go(i)}
          className="absolute left-1/2 top-[18px] whitespace-nowrap leading-none will-change-transform"
          style={{ transformOrigin: '50% 60%' }}
        >
          <span className="name block" style={{ fontSize: SIZE }}>
            {format.label}
          </span>
        </button>
      ))}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 bottom-1 h-[9px] opacity-45"
        style={{
          backgroundImage: 'linear-gradient(to right, var(--edge) 1.5px, transparent 1.5px)',
          backgroundSize: 'var(--pitch) 100%',
          backgroundPositionX: 'calc(50% + var(--turn))',
          maskImage: 'linear-gradient(to right, transparent, #000 30%, #000 70%, transparent)',
        }}
      />
      <span aria-hidden="true" className="absolute bottom-0 left-1/2 h-[18px] w-[3px] -translate-x-1/2 rounded-full bg-hue transition-colors duration-300" />
    </div>
  );
}

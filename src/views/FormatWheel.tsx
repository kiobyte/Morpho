import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { FormatDefinition } from '../../shared/types';
import { isComposing } from '../ui/controls';
import { tr } from '../i18n/lang';
import { calm } from '../form/stage';
import { soundEngine } from '../utils/soundEngine';

interface FormatWheelProps {
  formats: FormatDefinition[];
  value: string;
  disabled?: boolean;
  /** Said at the end of the line, by format. */
  notes?: Record<string, string>;
  onChange: (id: string) => void;
  /** Where the wheel stands while it turns: between `at` and `at + 1`. */
  onTurn?: (position: number) => void;
  /** Lies below the chosen name while the wheel is at rest. */
  children?: ReactNode;
}

/** Letters of the chosen name, and at most this wide. */
const SIZE = 66;
const WIDTH = 322;
/** From the chosen name to the one above, to the one below, and from there to every other one. */
const ABOVE = 82;
const BELOW = 112;
const PITCH = 46;
/** The chosen name stands here, as a share of the height. */
const MIDDLE = 0.45;
/** At this height everything has its full size. */
const FULL = 330;
/** How far a thrown wheel runs on: it loses this share of its speed each millisecond. */
const GLIDE = 0.9955;
/** How far the hand moves for one name. */
const DRAG = 62;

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
 * The formats a file can become, on a wheel: drag it, scroll it, use the arrow keys or type a name. The chosen name
 * takes all the width the typeface has.
 */
export function FormatWheel({ formats, value, disabled, notes, onChange, onTurn, children }: FormatWheelProps) {
  const box = useRef<HTMLDivElement>(null);
  const below = useRef<HTMLDivElement>(null);
  const names = useRef<Array<HTMLButtonElement | null>>([]);
  const state = useRef({ position: 0, speed: 0, goal: 0, held: false, frame: 0, last: 0, shown: 0 });
  const latest = useRef({ formats, value, onChange, onTurn });
  latest.current = { formats, value, onChange, onTurn };

  const draw = useCallback(() => {
    const { position, goal, held } = state.current;
    const { formats } = latest.current;
    const height = box.current?.clientHeight ?? FULL;
    const k = Math.min(1, Math.max(0.7, height / FULL));
    const middle = height * MIDDLE;
    formats.forEach((format, i) => {
      const el = names.current[i];
      if (!el) return;
      const d = i - position;
      const far = Math.abs(d);
      // The two lines below the chosen name do not get smaller with the wheel
      const words = d > 0 ? Math.min(1, far) * (1 - k) * 30 : 0;
      const y = middle + (Math.min(1, far) * (d < 0 ? -ABOVE : BELOW) + Math.max(0, far - 1) * (d < 0 ? -PITCH : PITCH)) * k + words;
      if (y < -20 || y > height + 20) {
        el.style.visibility = 'hidden';
        return;
      }
      const near = Math.max(0, 1 - far);
      const [narrow, wide] = measure(format.label);
      const stretch = Math.min(150, Math.max(50, 50 + ((WIDTH - narrow) / Math.max(1, wide - narrow)) * 100));
      const fits = Math.min(1, WIDTH / narrow);
      const [label, note] = Array.from(el.children) as HTMLElement[];
      const small = Math.max(0.3, 0.44 - Math.max(0, far - 1) * 0.1);
      label.style.fontStretch = `${stretch}%`;
      label.style.scale = String((small + (1 - small) * near * near * (3 - 2 * near)) * k * fits);
      note.style.opacity = String(Math.max(0, 1 - Math.abs(far - 1) * 2.4));
      el.style.visibility = 'visible';
      el.style.transform = `translateY(${y}px) translateY(-50%)`;
      el.style.opacity = String(Math.max(0, far < 1 ? 1 - far * 0.38 : 0.7 - (far - 1) * 0.24));
    });
    if (below.current) {
      const away = held ? 1 : Math.min(1, Math.abs(position - goal) * 4);
      below.current.style.top = `${middle + 34 * k}px`;
      below.current.style.opacity = String(1 - away);
      below.current.style.pointerEvents = away > 0.5 ? 'none' : '';
    }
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
  const drag = useRef<{ y: number; position: number; moved: boolean; trail: Array<[number, number]> } | null>(null);
  const current = formats.find((f) => f.id === value);

  return (
    <div className="relative h-full">
      <div
        ref={box}
        role="listbox"
        tabIndex={disabled ? -1 : 0}
        aria-label={tr('转换成', 'Convert to')}
        aria-orientation="vertical"
        aria-activedescendant={current && `wheel-${current.id}`}
        aria-disabled={disabled}
        className={`relative h-full touch-none overflow-hidden rounded-lg outline-offset-8 [mask-image:linear-gradient(to_bottom,transparent,#000_12%,#000_90%,transparent)] ${disabled ? 'pointer-events-none' : 'cursor-grab active:cursor-grabbing'}`}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          // Catches the wheel while it is still running
          const s = state.current;
          if (Math.abs(s.speed) > 0.6) s.goal = s.position;
          drag.current = { y: e.clientY, position: s.position, moved: false, trail: [[e.clientY, e.timeStamp]] };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          if (!d.moved) {
            if (Math.abs(e.clientY - d.y) < 5) return;
            d.moved = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            state.current.held = true;
          }
          const last = formats.length - 1;
          let position = d.position - (e.clientY - d.y) / DRAG;
          // Beyond the ends it gives way less and less
          const soften = (over: number) => (over * 0.55 * 3) / (3 + 0.55 * over);
          if (position < 0) position = -soften(-position);
          if (position > last) position = last + soften(position - last);
          state.current.position = position;
          d.trail = [...d.trail.filter(([, t]) => e.timeStamp - t < 90), [e.clientY, e.timeStamp]];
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
          const [y, t] = d.trail[0];
          s.speed = -(e.clientY - y) / DRAG / Math.max(0.016, (e.timeStamp - t) / 1000);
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
            className="absolute inset-x-0 top-0 flex items-center justify-between whitespace-nowrap leading-none will-change-transform"
          >
            <span className="name block w-0 origin-left leading-none" style={{ fontSize: SIZE, fontWeight: 800 }}>
              {format.label}
            </span>
            <span className="text-[13px]">{notes?.[format.id]}</span>
          </button>
        ))}
      </div>
      <div ref={below} className="absolute inset-x-0">
        {children}
      </div>
    </div>
  );
}

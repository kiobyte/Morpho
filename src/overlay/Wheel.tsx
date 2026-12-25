import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { CaretRight, X } from '@phosphor-icons/react';
import { motion } from 'motion/react';
import type { FormatCategory } from '../../shared/types';
import { FormIcon, MorphIcon } from '../form/FormIcon';
import { tr } from '../i18n/lang';
import { soundEngine } from '../utils/soundEngine';

export interface WheelForm {
  format: string;
  category: FormatCategory;
  label: string;
}

export interface WheelChoice extends WheelForm {
  id: string;
  hint?: string;
}

interface WheelProps {
  /** Radius of the middle, where nothing is picked, and of the whole. */
  hole: number;
  outer: number;
  /** The part of the circle that can be used, clockwise from the top. */
  from?: number;
  sweep?: number;
  /** What the targets are for. */
  label?: string;
  /** What is shown in the middle. Without it the middle is open, and the file below can be seen. */
  source?: WheelForm & { hint?: ReactNode };
  choices: WheelChoice[];
  onPick: (id: string) => void;
  /** With this, the middle closes the wheel. */
  onCancel?: () => void;
}

const TAU = Math.PI * 2;
/** Along the circle, in pixels: the most that one target takes when there are few of them. */
const WIDEST = 112;

/** Part of a ring around 0, 0. Corners are rounded by drawing it with a line twice as wide as `round`. */
function sector(inner: number, outer: number, from: number, to: number, round: number): string {
  const [r0, r1] = [inner + round, outer - round];
  const at = (r: number, a: number) => `${(r * Math.sin(a)).toFixed(2)} ${(-r * Math.cos(a)).toFixed(2)}`;
  const [a0, a1, b0, b1] = [from + round / r0, to - round / r0, from + round / r1, to - round / r1];
  return `M${at(r0, a0)} L${at(r1, b0)} A${r1} ${r1} 0 ${b1 - b0 > Math.PI ? 1 : 0} 1 ${at(r1, b1)} L${at(r0, a1)} A${r0} ${r0} 0 ${a1 - a0 > Math.PI ? 1 : 0} 0 ${at(r0, a0)}Z`;
}

/**
 * Targets around the file. Which one is meant follows from the direction of the pointer alone,
 * so a short flick is enough and nothing small has to be hit.
 */
export function Wheel({ hole, outer, from = 0, sweep = TAU, label, source, choices, onPick, onCancel }: WheelProps) {
  const [aimed, setAimed] = useState<number | null>(null);
  const [leaving, setLeaving] = useState(false);
  // The pointer usually rests on the file when the wheel opens: that does not mean closing it yet
  const wentOut = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const outside = useId();
  const n = choices.length;
  const orbit = (hole + outer) / 2;
  const whole = sweep > TAU - 0.02;
  // On an open arc the first and the last target stand at its ends, unless there are so few that they would drift apart
  const slice = whole ? TAU / n : Math.min(sweep / Math.max(1, n - 1), WIDEST / orbit);
  const start = whole ? 0 : from + (sweep - slice * (n - 1)) / 2;

  const aim = (i: number | null) => {
    if (i === aimed) return;
    setAimed(i);
    if (i !== null) soundEngine.playClick(540 + i * 28);
  };
  const fromMiddle = (e: React.PointerEvent): [number, number] => {
    const rect = box.current!.getBoundingClientRect();
    return [e.clientX - rect.left - outer, e.clientY - rect.top - outer];
  };
  const inHole = (e: React.PointerEvent) => Math.hypot(...fromMiddle(e)) < hole;
  const at = (e: React.PointerEvent): number | null => {
    const [x, y] = fromMiddle(e);
    const far = Math.hypot(x, y);
    if (far < hole || far > outer) return null;
    const angle = Math.atan2(x, -y) - start + slice / 2;
    const i = Math.floor((((angle % TAU) + TAU) % TAU) / slice);
    return i < n ? i : null;
  };
  // The lit slice goes round to the next one the short way
  const turn = useRef(0);
  const seen = useRef(false);
  if (aimed !== null) {
    const step = (((aimed - turn.current) % n) + n) % n;
    turn.current = !seen.current ? aimed : turn.current + (whole && step > n / 2 ? step - n : whole ? step : aimed - turn.current);
  }
  useEffect(() => {
    seen.current = aimed !== null;
  }, [aimed]);
  const goal = aimed === null ? null : choices[aimed];
  const shown = goal ?? source;

  const half = Math.min(slice / 2, Math.PI * 0.499);
  const gap = 3 / orbit;
  const pad = sector(hole + 6, outer - 6, gap - half, half - gap, 9);
  const back = whole
    ? `M0 ${-outer} A${outer} ${outer} 0 1 1 0 ${outer} A${outer} ${outer} 0 1 1 0 ${-outer}Z M0 ${-hole} A${hole} ${hole} 0 1 0 0 ${hole} A${hole} ${hole} 0 1 0 0 ${-hole}Z`
    : sector(hole, outer, start - half - gap, start + slice * (n - 1) + half + gap, 16);
  // Below the file, on the inner edge. An open arc has its label in the bar, as there is little room next to the file
  const side = from + sweep / 2;
  const middle = whole ? [0, hole + 2] : [Math.sin(side) * hole * 0.3, -Math.cos(side) * hole * 0.3];
  const degrees = (a: number) => (a * 180) / Math.PI;

  return (
    <div
      ref={box}
      role="menu"
      aria-label={tr('变成', 'Turn into')}
      className="relative shrink-0 rounded-full"
      style={{ width: outer * 2, height: outer * 2 }}
      onPointerMove={(e) => {
        aim(at(e));
        const inside = inHole(e);
        if (!inside) wentOut.current = true;
        setLeaving(onCancel !== undefined && inside && wentOut.current);
      }}
      onPointerLeave={() => {
        wentOut.current = true;
        aim(null);
        setLeaving(false);
      }}
      onPointerUp={(e) => {
        if (e.button !== 0) return;
        const i = at(e);
        if (i !== null) onPick(choices[i].id);
        else onCancel?.();
      }}
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        const next = ((aimed ?? (step > 0 ? -1 : 0)) + step + n) % n;
        aim(next);
        box.current!.querySelectorAll<HTMLElement>('[role=menuitem]')[next]?.focus();
      }}
    >
      <svg width={outer * 2} height={outer * 2} viewBox={`${-outer} ${-outer} ${outer * 2} ${outer * 2}`} className="absolute inset-0 overflow-visible" aria-hidden="true">
        {/* No shadow falls on the files in the middle */}
        <mask id={outside} maskUnits="userSpaceOnUse" x={-outer * 1.5} y={-outer * 1.5} width={outer * 3} height={outer * 3}>
          <rect x={-outer * 1.5} y={-outer * 1.5} width={outer * 3} height={outer * 3} fill="#fff" />
          <circle r={hole - 1} fill="#000" />
        </mask>
        <g mask={`url(#${outside})`}>
          <path d={back} fill="var(--sheet)" stroke="var(--sheet)" strokeWidth={whole ? 0 : 32} strokeLinejoin="round" style={{ filter: 'drop-shadow(0 0 0.8px color-mix(in srgb, var(--ink) 45%, transparent)) drop-shadow(0 10px 18px rgb(15 18 28 / 0.26))' }} />
        </g>
        {source && <circle r={hole + 1} fill="var(--sheet)" />}
        {choices.map((c, i) => (
          <path key={c.id} d={pad} fill="var(--well)" stroke="var(--well)" strokeWidth="18" strokeLinejoin="round" transform={`rotate(${degrees(start + i * slice)})`} />
        ))}
        <path
          d={pad}
          fill="var(--tint)"
          stroke="var(--tint)"
          strokeWidth="18"
          strokeLinejoin="round"
          style={{
            transform: `rotate(${degrees(start + turn.current * slice)}deg)`,
            opacity: goal ? 1 : 0,
            transition: `${aimed === null || !seen.current ? '' : 'transform 220ms var(--ease-out), '}opacity 110ms`,
          }}
        />
      </svg>
      {choices.map((c, i) => {
        const angle = start + i * slice;
        // They come out of the file, and lean towards the pointer
        const reach = orbit + (i === aimed ? 5 : 0);
        return (
          <motion.button
            key={c.id}
            type="button"
            role="menuitem"
            tabIndex={i === (aimed ?? 0) ? 0 : -1}
            aria-label={c.label}
            title={c.hint}
            initial={{ x: Math.sin(angle) * hole * 0.4, y: -Math.cos(angle) * hole * 0.4, opacity: 0, scale: 0.4 }}
            animate={{ x: Math.sin(angle) * reach, y: -Math.cos(angle) * reach, opacity: 1, scale: i === aimed ? 1.12 : 1 }}
            transition={{ type: 'spring', visualDuration: 0.3, bounce: 0.22, delay: aimed === null ? i * 0.016 : 0 }}
            className="absolute flex w-[74px] flex-col items-center"
            style={{ left: outer - 37, top: outer - 27, height: 54 }}
            onFocus={() => aim(i)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              onPick(c.id);
            }}
          >
            <FormIcon format={c.format} category={c.category} size={34} />
            <span className={`name mt-0.5 max-w-full truncate leading-tight ${c.label.length > 7 ? 'text-[10.5px]' : 'text-[12.5px]'}`}>{c.label}</span>
          </motion.button>
        );
      })}
      {!source && label && (whole || leaving) && (
        <motion.span
          initial={{ opacity: 0, scale: 0.8 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: 'spring', visualDuration: 0.26, bounce: 0.2, delay: 0.08 }}
          className={`pointer-events-none absolute flex h-[30px] w-max items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold shadow-[var(--raise)] ${leaving ? 'bg-ink text-sheet' : 'bg-sheet text-ink'}`}
          style={{ left: outer + middle[0], top: outer + middle[1], translate: '-50% -50%', maxWidth: hole * 1.5 }}
        >
          {leaving ? (
            <>
              <X size={13} weight="bold" />
              {tr('关闭', 'Close')}
            </>
          ) : (
            <>
              <span className="truncate">{label}</span>
              {goal ? (
                <>
                  <CaretRight size={11} weight="bold" className="shrink-0 text-soft" />
                  <span className="shrink-0">{goal.label}</span>
                </>
              ) : (
                <span className="-ml-1 shrink-0 font-normal text-soft">{tr('变成…', 'into…')}</span>
              )}
            </>
          )}
        </motion.span>
      )}
      {source && shown && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
          <MorphIcon format={shown.format} category={shown.category} size={hole * 0.84} />
          <span className="name mt-0.5 truncate text-[14px] leading-tight" style={{ maxWidth: hole * 1.78 }}>
            {shown.label}
          </span>
          {!goal && source.hint && !leaving && (
            <span className="truncate text-[12px] leading-tight text-soft" style={{ maxWidth: hole * 1.6 }}>
              {source.hint}
            </span>
          )}
          <span className="absolute grid place-items-center rounded-full bg-well text-ink" style={{ width: hole * 2 - 14, height: hole * 2 - 14, opacity: leaving ? 1 : 0, scale: leaving ? 1 : 0.86, transition: 'opacity 140ms, scale 220ms var(--ease-out)' }}>
            <span className="flex flex-col items-center gap-1 text-[14px] font-semibold">
              <X size={hole * 0.42} weight="bold" />
              {tr('关闭', 'Close')}
            </span>
          </span>
        </div>
      )}
    </div>
  );
}

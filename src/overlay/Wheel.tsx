import { useEffect, useRef, useState, type ReactNode } from 'react';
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
  radius: number;
  source: WheelForm & { hint?: ReactNode };
  choices: WheelChoice[];
  onPick: (id: string) => void;
}

/** Share of the radius that belongs to the middle, where nothing is picked. */
const HUB = 0.4;

/**
 * Targets around the file. Which one is meant follows from the direction of the pointer alone,
 * so a short flick is enough and nothing small has to be hit.
 */
export function Wheel({ radius, source, choices, onPick }: WheelProps) {
  const [aimed, setAimed] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const n = choices.length;
  const slice = (Math.PI * 2) / n;
  const orbit = radius * 0.72;
  const aim = (i: number | null) => {
    if (i === aimed) return;
    setAimed(i);
    if (i !== null) soundEngine.playClick(540 + i * 28);
  };
  const at = (e: React.PointerEvent): number | null => {
    const rect = box.current!.getBoundingClientRect();
    const x = e.clientX - rect.left - radius;
    const y = e.clientY - rect.top - radius;
    const far = Math.hypot(x, y);
    if (far < radius * HUB || far > radius) return null;
    const angle = Math.atan2(y, x) + Math.PI / 2 + slice / 2;
    return Math.floor((((angle % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)) / slice);
  };
  // The lit slice goes round to the next one the short way
  const turn = useRef(0);
  const seen = useRef(false);
  if (aimed !== null) {
    const step = (((aimed - turn.current) % n) + n) % n;
    turn.current = seen.current ? turn.current + (step > n / 2 ? step - n : step) : aimed;
  }
  useEffect(() => {
    seen.current = aimed !== null;
  }, [aimed]);
  const goal = aimed === null ? null : choices[aimed];
  const shown = goal ?? source;

  /** The slice around the first choice; the others are the same, turned. */
  const outer = radius - 5;
  const inner = radius * HUB;
  const gap = 0.03;
  const point = (r: number, a: number) => `${radius + r * Math.sin(a)} ${radius - r * Math.cos(a)}`;
  const half = Math.min(slice / 2, Math.PI * 0.499) - gap;
  const wedge = `M${point(inner, -half)} L${point(outer, -half)} A${outer} ${outer} 0 0 1 ${point(outer, half)} L${point(inner, half)} A${inner} ${inner} 0 0 0 ${point(inner, -half)}Z`;

  return (
    <div
      ref={box}
      role="menu"
      aria-label={tr('变成', 'Turn into')}
      className="relative shrink-0 rounded-full"
      style={{ width: radius * 2, height: radius * 2 }}
      onPointerMove={(e) => aim(at(e))}
      onPointerLeave={() => aim(null)}
      onPointerUp={(e) => {
        const i = at(e);
        if (e.button === 0 && i !== null) onPick(choices[i].id);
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
      <svg width={radius * 2} height={radius * 2} className="absolute inset-0" aria-hidden="true">
        <circle cx={radius} cy={radius} r={radius} fill="var(--sheet)" />
        {choices.map((c, i) => (
          <path key={c.id} d={wedge} fill="var(--well)" transform={`rotate(${(i * 360) / n} ${radius} ${radius})`} />
        ))}
        <path
          d={wedge}
          fill="var(--tint)"
          stroke="var(--hue)"
          strokeWidth="2.5"
          strokeLinejoin="round"
          style={{
            transformOrigin: `${radius}px ${radius}px`,
            transform: `rotate(${(turn.current * 360) / n}deg)`,
            opacity: goal ? 1 : 0,
            transition: `${aimed === null || !seen.current ? '' : 'transform 220ms var(--ease-out), '}opacity 110ms`,
          }}
        />
      </svg>
      {choices.map((c, i) => {
        const angle = i * slice - Math.PI / 2;
        // They come out of the middle, and lean towards the pointer
        const reach = orbit + (i === aimed ? radius * 0.03 : 0);
        return (
          <motion.button
            key={c.id}
            type="button"
            role="menuitem"
            tabIndex={i === (aimed ?? 0) ? 0 : -1}
            aria-label={c.label}
            title={c.hint}
            initial={{ x: 0, y: 0, opacity: 0, scale: 0.4 }}
            animate={{ x: Math.cos(angle) * reach, y: Math.sin(angle) * reach, opacity: 1, scale: i === aimed ? 1.1 : 1 }}
            transition={{ type: 'spring', duration: 0.34, bounce: 0.2, delay: aimed === null ? i * 0.014 : 0 }}
            className="absolute flex w-[72px] flex-col items-center"
            style={{ left: radius - 36, top: radius - 27, height: 54 }}
            onFocus={() => aim(i)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              onPick(c.id);
            }}
          >
            <FormIcon format={c.format} category={c.category} size={34} />
            <span className="name mt-0.5 max-w-full truncate text-[12.5px] leading-tight">{c.label}</span>
          </motion.button>
        );
      })}
      <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
        <MorphIcon format={shown.format} category={shown.category} size={radius * 0.34} />
        <span className="name mt-0.5 truncate text-[14px] leading-tight" style={{ maxWidth: radius * 0.72 }}>
          {shown.label}
        </span>
        {!goal && source.hint && (
          <span className="truncate text-[12px] leading-tight text-soft" style={{ maxWidth: radius * 0.72 }}>
            {source.hint}
          </span>
        )}
      </div>
    </div>
  );
}

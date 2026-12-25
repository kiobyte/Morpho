import { useEffect, useId, useRef, useState } from 'react';
import type { FormatCategory } from '../../shared/types';
import { outlineOf, pathOf } from './shapes';

interface FormIconProps {
  format: string;
  category: FormatCategory;
  size?: number;
  /** Fills the form instead of its colour. */
  picture?: string | null;
  className?: string;
  muted?: boolean;
}

/** The outline of a format in its colour: the small counterpart of the stage. */
export function FormIcon({ format, category, size = 24, picture, className, muted }: FormIconProps) {
  const clip = useId();
  const [loaded, setLoaded] = useState<{ url: string; ok: boolean } | null>(null);
  const known = loaded?.url === picture ? loaded : null;
  const path = pathOf(outlineOf(format, category), 48);
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={`shrink-0 ${className ?? ''}`} aria-hidden="true">
      <path d={path} fill={muted || known?.ok ? 'var(--line)' : `var(--wave-${category})`} />
      {picture && known?.ok !== false && (
        <>
          <clipPath id={clip}>
            <path d={path} />
          </clipPath>
          <image href={picture} width="48" height="48" preserveAspectRatio="xMidYMid slice" clipPath={`url(#${clip})`} onLoad={() => setLoaded({ url: picture, ok: true })} onError={() => setLoaded({ url: picture, ok: false })} />
        </>
      )}
    </svg>
  );
}

/** A form that flows into the next one instead of being replaced by it. */
export function MorphIcon({ format, category, size = 24, className }: FormIconProps) {
  const path = useRef<SVGPathElement>(null);
  const now = useRef<{ radii: Float32Array; speed: Float32Array } | null>(null);
  now.current ??= { radii: outlineOf(format, category).slice(), speed: new Float32Array(outlineOf(format, category).length) };

  useEffect(() => {
    const goal = outlineOf(format, category);
    const { radii, speed } = now.current!;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) radii.set(goal);
    let frame = 0;
    let last = performance.now();
    const tick = (time: number) => {
      const dt = Math.min(0.032, (time - last) / 1000) / 4;
      last = time;
      let energy = 0;
      for (let k = 0; k < 4; k++) {
        for (let i = 0; i < radii.length; i++) {
          speed[i] += (340 * (goal[i] - radii[i]) - 22 * speed[i]) * dt;
          radii[i] += speed[i] * dt;
          energy = Math.max(energy, Math.abs(speed[i]), Math.abs(goal[i] - radii[i]) * 10);
        }
      }
      path.current?.setAttribute('d', pathOf(radii, 48));
      if (energy > 0.02) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [format, category]);

  return (
    <svg width={size} height={size} viewBox="0 0 48 48" className={`shrink-0 ${className ?? ''}`} aria-hidden="true">
      <path
        ref={path}
        d={pathOf(now.current.radii, 48)}
        fill={`var(--wave-${category})`}
        style={{ transition: 'fill 200ms' }}
      />
    </svg>
  );
}

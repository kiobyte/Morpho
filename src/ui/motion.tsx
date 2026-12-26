import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'motion/react';

/** Critically damped: arrives without going past. For everything that was not thrown. */
export const SETTLE = { type: 'spring', visualDuration: 0.32, bounce: 0 } as const;
/** For what has momentum. */
export const TOSS = { type: 'spring', visualDuration: 0.34, bounce: 0.2 } as const;
export const EASE = [0.23, 1, 0.32, 1] as const;

/** A number whose digits roll to their next value, each by itself. */
export function Digits({ value, className = '' }: { value: string; className?: string }) {
  const letters = Array.from(value);
  return (
    <span className={`digits ${className}`}>
      <span className="sr-only">{value}</span>
      {letters.map((letter, i) => {
        const key = letters.length - i; // units stay units when a number grows longer
        if (!/\d/.test(letter)) return <span key={`${key}${letter}`} aria-hidden="true" className="whitespace-pre">{letter}</span>;
        return (
          <span key={key} aria-hidden="true">
            <span style={{ transform: `translateY(${-10 * Number(letter)}%)` }}>
              {Array.from({ length: 10 }, (_, n) => (
                <b key={n}>{n}</b>
              ))}
            </span>
          </span>
        );
      })}
    </span>
  );
}

/** Replaces its content; for a moment both are there, blurred into each other. */
export function Swap({ id, block, className = '', inner = '', children }: { id: string; block?: boolean; className?: string; inner?: string; children: ReactNode }) {
  const [Outer, Inner] = block ? (['div', motion.div] as const) : (['span', motion.span] as const);
  // What is there first does not animate in, and Motion keeps to that: coming back while others are still going, it would stay
  // invisible. So it has a key of its own, and a new one comes instead.
  const [first, setFirst] = useState<string | null>(id);
  if (first !== null && first !== id) setFirst(null);
  return (
    <Outer className={`relative ${block ? '' : 'inline-grid'} ${className}`}>
      <AnimatePresence mode="popLayout" initial={false}>
        <Inner
          key={id === first ? `first ${id}` : id}
          className={inner || (block ? '' : 'inline-flex items-center gap-[inherit]')}
          initial={{ opacity: 0, y: 8, filter: 'blur(3px)' }}
          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
          exit={{ opacity: 0, y: -8, filter: 'blur(3px)', transition: { duration: 0.12 } }}
          transition={{ duration: 0.26, ease: EASE }}
        >
          {children}
        </Inner>
      </AnimatePresence>
    </Outer>
  );
}

/** A box that grows and shrinks to what is in it, so that one thing turns into the next. */
export function Island({ id, className = '', children }: { id: string; className?: string; children: ReactNode }) {
  const inside = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const read = () => inside.current && setWidth(inside.current.offsetWidth);
    read();
    const observer = new ResizeObserver(read);
    observer.observe(inside.current!);
    return () => observer.disconnect();
  }, [id]);
  return (
    <div className={`relative flex justify-center transition-[width] duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${className}`} style={{ width }}>
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.div
          key={id}
          ref={inside}
          className="w-max shrink-0"
          initial={{ opacity: 0, scale: 0.94, filter: 'blur(4px)' }}
          animate={{ opacity: 1, scale: 1, filter: 'blur(0px)' }}
          exit={{ opacity: 0, scale: 0.94, filter: 'blur(4px)', transition: { duration: 0.13 } }}
          transition={{ duration: 0.3, ease: EASE }}
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </div>
  );
}

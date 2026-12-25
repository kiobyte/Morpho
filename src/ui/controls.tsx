import { Children, createContext, isValidElement, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { CaretDown } from '@phosphor-icons/react';
import { soundEngine } from '../utils/soundEngine';

/** Pressing Enter to pick a word from an input method is not a command to the program. */
export const isComposing = (e: KeyboardEvent | React.KeyboardEvent): boolean => {
  const event = 'nativeEvent' in e ? e.nativeEvent : e;
  return event.isComposing || event.keyCode === 229;
};

export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable);

/** A button that shows only a symbol, so it has to bring its name. */
export function IconButton({
  label,
  className = '',
  children,
  ...rest
}: { label: string; ref?: Ref<HTMLButtonElement> } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" aria-label={label} title={label} className={`icon-btn ${className}`} {...rest}>
      {children}
    </button>
  );
}

export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="switch"
      onClick={() => {
        soundEngine.playClick(checked ? 480 : 640);
        onChange(!checked);
      }}
    />
  );
}

/** A line with its switch at the end; the whole line can be clicked. */
export function SwitchLine({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const rows = useContext(Rows);
  return (
    <div className={`flex items-center gap-4 ${rows ? 'min-h-10 py-1' : ''}`} title={rows && typeof hint === 'string' ? hint : undefined}>
      <div className="min-w-0 flex-1" onClick={() => !disabled && onChange(!checked)}>
        <p className={rows ? 'text-soft' : 'font-medium'}>{label}</p>
        {hint && (!rows || checked) && <p className="text-[13px] text-soft">{hint}</p>}
      </div>
      <Switch label={label} checked={checked} disabled={disabled} onChange={onChange} />
    </div>
  );
}

export interface ChoiceOption<T> {
  value: T;
  label: string;
  title?: string;
}

/** One of a few. Arrow keys move through them like through any group of radio buttons. */
export function Choice<T extends string | number | undefined>({
  label,
  options,
  value,
  disabled,
  onChange,
}: {
  label: string;
  options: Array<ChoiceOption<T>>;
  value: T;
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const lid = useRef<HTMLSpanElement>(null);
  const at = options.findIndex((o) => o.value === value);
  const words = options.map((o) => o.label).join('|');

  // The lid lies where the chosen one is, wherever the line happens to break
  useLayoutEffect(() => {
    const place = () => {
      const chosen = box.current?.querySelector<HTMLElement>('[aria-checked="true"]');
      const { style } = lid.current!;
      style.opacity = chosen ? '1' : '0';
      if (!chosen) return;
      style.transform = `translate(${chosen.offsetLeft}px, ${chosen.offsetTop}px)`;
      style.width = `${chosen.offsetWidth}px`;
      style.height = `${chosen.offsetHeight}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [at, words]);

  const pick = (i: number) => {
    if (i !== at) soundEngine.playClick(560 + i * 24);
    onChange(options[i].value);
  };
  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label={label}
      className="choice"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        const next = (Math.max(0, at) + step + options.length) % options.length;
        pick(next);
        box.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
      }}
    >
      <span ref={lid} aria-hidden="true" className="lid" />
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={i === at}
          tabIndex={i === Math.max(0, at) ? 0 : -1}
          title={o.title}
          disabled={disabled}
          onClick={() => pick(i)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** On or off, next to others that are too. */
export function Toggle({
  label,
  title,
  on,
  disabled,
  onChange,
}: {
  label: string;
  title?: string;
  on: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      title={title}
      disabled={disabled}
      className="chip"
      onClick={() => {
        soundEngine.playClick(on ? 480 : 640);
        onChange(!on);
      }}
    >
      {label}
    </button>
  );
}

/** Drawn with one stroke when it is set. */
export const CheckMark = () => (
  <svg width="11" height="9" viewBox="0 0 11 9" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="m1 4.5 3 3L10 1" />
  </svg>
);

export function Tick({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      className="flex items-center gap-2.5 py-1 text-left"
      onClick={() => {
        soundEngine.playClick(checked ? 480 : 640);
        onChange(!checked);
      }}
    >
      <span className="tick">
        <CheckMark />
      </span>
      {label}
    </button>
  );
}

interface RowsState {
  open: string | null;
  toggle: (label: string) => void;
}
const Rows = createContext<RowsState | null>(null);

/** Every setting in here takes a single line with what is chosen, and opens when it is clicked, one at a time. */
export function SettingRows({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<string | null>(null);
  const state = useMemo(() => ({ open, toggle: (label: string) => setOpen((now) => (now === label ? null : label)) }), [open]);
  return <Rows.Provider value={state}>{children}</Rows.Provider>;
}

/** The name of what is chosen in the first group of buttons. */
function chosenIn(children: ReactNode): string | undefined {
  for (const child of Children.toArray(children)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if (child.type === Choice) {
      const { options, value } = child.props as unknown as { options: Array<ChoiceOption<unknown>>; value: unknown };
      return options.find((o) => o.value === value)?.label;
    }
    const inside = chosenIn(child.props.children);
    if (inside) return inside;
  }
  return undefined;
}

interface SettingProps {
  label: string;
  /** Something to know about it, at the end of the line. */
  value?: ReactNode;
  /** What is chosen, where it cannot be told from the buttons. */
  now?: ReactNode;
  hint?: ReactNode;
  children: ReactNode;
}

/** A labelled setting: name, optional value at the end of the line, control below. */
export function Setting({ label, value, now, hint, children }: SettingProps) {
  const rows = useContext(Rows);
  const box = useRef<HTMLDivElement>(null);
  const inside = (
    <>
      {children}
      {hint && <p className="text-[13px] leading-snug text-soft">{hint}</p>}
    </>
  );
  if (!rows) {
    return (
      <div className="space-y-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="font-medium">{label}</span>
          {value !== undefined && <span className="text-[13px] text-soft">{value}</span>}
        </div>
        {inside}
      </div>
    );
  }
  const open = rows.open === label;
  return (
    <div ref={box} className="scroll-my-8">
      <button type="button" aria-expanded={open} className="setting-row" onClick={() => rows.toggle(label)}>
        <span className="shrink-0">{label}</span>
        <span className="min-w-0 flex-1 truncate text-right font-semibold text-ink">{now ?? chosenIn(children)}</span>
        <CaretDown size={12} weight="bold" className={`shrink-0 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            className="overflow-hidden"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ type: 'spring', visualDuration: 0.28, bounce: 0 }}
            onAnimationComplete={() => box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
          >
            <div className="space-y-2 pb-4 pt-1">
              {inside}
              {value !== undefined && <p className="text-[13px] text-soft">{value}</p>}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

/**
 * A scale to drag along, with a line per step. Marked steps catch the pointer. The number can be typed as well.
 */
export function Ruler({
  label,
  value,
  min,
  max,
  unit = '',
  note,
  marks = [],
  disabled,
  onChange,
  onRelease,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  unit?: string;
  note?: string;
  marks?: number[];
  disabled?: boolean;
  onChange: (value: number) => void;
  onRelease?: (value: number) => void;
}) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const now = useRef(value);
  now.current = value;
  const [draft, setDraft] = useState<string | null>(null);
  const [held, setHeld] = useState(false);
  const share = (v: number) => (v - min) / (max - min);
  const lines = Math.min(44, max - min);

  const set = (v: number) => {
    const next = Math.min(max, Math.max(min, Math.round(v)));
    if (next === now.current) return;
    now.current = next;
    soundEngine.playClick(marks.includes(next) ? 820 : 420 + share(next) * 240);
    onChange(next);
  };
  const follow = (clientX: number) => {
    const rect = box.current!.getBoundingClientRect();
    let v = min + ((clientX - rect.left) / rect.width) * (max - min);
    const near = marks.find((m) => Math.abs(m - v) < (max - min) * 0.018);
    if (near !== undefined) v = near;
    set(v);
  };
  const finish = () => {
    if (draft !== null && draft.trim() !== '' && Number.isFinite(Number(draft))) {
      set(Number(draft));
      onRelease?.(now.current);
    }
    setDraft(null);
  };

  return (
    <div className={`ruler-setting ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="font-medium">
          {label}
        </label>
        <span className="flex items-baseline gap-0.5">
          {note && <span className="mr-2 text-[13px] text-soft">{note}</span>}
          <input
            id={id}
            inputMode="numeric"
            disabled={disabled}
            value={draft ?? String(value)}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, ''))}
            onBlur={finish}
            onKeyDown={(e) => e.key === 'Enter' && !isComposing(e) && finish()}
            style={{ width: `${Math.max(2, (draft ?? String(value)).length) + 0.6}ch` }}
            className="name rounded-lg bg-transparent text-right text-[20px] transition-colors hover:bg-well"
          />
          {unit && <span className="text-[13px] text-soft">{unit}</span>}
        </span>
      </div>
      <div
        ref={box}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={`${value}${unit}`}
        aria-disabled={disabled}
        className="ruler"
        onPointerDown={(e) => {
          if (disabled || e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setHeld(true);
          follow(e.clientX);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && follow(e.clientX)}
        onPointerUp={() => !disabled && onRelease?.(now.current)}
        onLostPointerCapture={() => setHeld(false)}
        onKeyDown={(e) => {
          const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, PageUp: 10, PageDown: -10 }[e.key];
          const jump = e.key === 'Home' ? min : e.key === 'End' ? max : undefined;
          if (disabled || (step === undefined && jump === undefined)) return;
          e.preventDefault();
          e.stopPropagation();
          set(jump ?? now.current + step!);
        }}
        onKeyUp={(e) => e.key.startsWith('Arrow') && onRelease?.(now.current)}
      >
        {/* The lines stand up around the value like grass around a hand */}
        {Array.from({ length: lines + 1 }, (_, i) => {
          const at = i / lines;
          const past = at <= share(value) + 0.0001;
          const near = Math.exp(-(((at - share(value)) / (held ? 0.075 : 0.045)) ** 2));
          const base = marks.some((m) => Math.abs(share(m) - at) < 0.5 / lines) ? 0.56 : 0.34;
          return (
            <i
              key={i}
              aria-hidden="true"
              style={{
                left: `${at * 100}%`,
                transform: `scaleY(${base + (0.94 - base) * near * (held ? 1 : 0.72)})`,
                background: past ? 'var(--hue)' : undefined,
                opacity: past ? 0.35 + 0.65 * Math.max(near, at) : 0.42,
              }}
            />
          );
        })}
        <span
          aria-hidden="true"
          className="absolute top-1/2 h-[30px] w-[8px] rounded-full bg-hue ring-3 ring-sheet transition-[scale,background-color] duration-200"
          style={{ left: `${share(value) * 100}%`, translate: '-50% -50%', scale: held ? '1.15 1.1' : '1' }}
        />
      </div>
    </div>
  );
}

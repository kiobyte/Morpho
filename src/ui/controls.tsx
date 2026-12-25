import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react';
import { Check } from '@phosphor-icons/react';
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
  return (
    <div className="flex items-center gap-4">
      <div className="min-w-0 flex-1" onClick={() => !disabled && onChange(!checked)}>
        <p className="font-medium">{label}</p>
        {hint && <p className="text-[13px] text-soft">{hint}</p>}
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
  const at = options.findIndex((o) => o.value === value);
  const pick = (i: number) => {
    soundEngine.playClick(560 + i * 24);
    onChange(options[i].value);
  };
  return (
    <div
      ref={box}
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap gap-1.5"
      onKeyDown={(e) => {
        const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        e.stopPropagation();
        const next = (Math.max(0, at) + step + options.length) % options.length;
        pick(next);
        (box.current?.children[next] as HTMLElement | undefined)?.focus();
      }}
    >
      {options.map((o, i) => (
        <button
          key={String(o.value)}
          type="button"
          role="radio"
          aria-checked={i === at}
          tabIndex={i === Math.max(0, at) ? 0 : -1}
          title={o.title}
          disabled={disabled}
          className="chip"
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
        <Check size={13} weight="bold" />
      </span>
      {label}
    </button>
  );
}

/** A labelled setting: name, optional value at the end of the line, control below. */
export function Setting({ label, value, hint, children }: { label: string; value?: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{label}</span>
        {value !== undefined && <span className="text-[13px] text-soft">{value}</span>}
      </div>
      {children}
      {hint && <p className="text-[13px] leading-snug text-soft">{hint}</p>}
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
  const share = (v: number) => (v - min) / (max - min);
  const lines = Math.min(60, max - min);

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
    <div className={disabled ? 'opacity-50' : ''}>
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
            className="name rounded-md bg-transparent text-right text-[19px] hover:bg-well"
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
          follow(e.clientX);
        }}
        onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && follow(e.clientX)}
        onPointerUp={() => !disabled && onRelease?.(now.current)}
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
        <svg width="100%" height="34" className="absolute inset-0 overflow-visible" aria-hidden="true">
          {Array.from({ length: lines + 1 }, (_, i) => {
            const past = i / lines <= share(value) + 0.0001;
            return (
              <line
                key={i}
                x1={`${(i / lines) * 100}%`}
                x2={`${(i / lines) * 100}%`}
                y1={i % 10 === 0 ? 9 : 13}
                y2={i % 10 === 0 ? 25 : 21}
                stroke={past ? 'var(--blue-ink)' : 'var(--edge)'}
                strokeOpacity={past ? 1 : 0.55}
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            );
          })}
          {marks.map((m) => (
            <circle key={m} cx={`${share(m) * 100}%`} cy="31" r="1.6" fill="var(--edge)" />
          ))}
        </svg>
        <span
          className="absolute top-1 h-[26px] w-[7px] -translate-x-1/2 rounded-full bg-blue ring-3 ring-sheet"
          style={{ left: `${share(value) * 100}%` }}
        />
      </div>
    </div>
  );
}

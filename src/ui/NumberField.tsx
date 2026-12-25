import { useState, type InputHTMLAttributes } from 'react';
import { isComposing } from './controls';

interface NumberFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange' | 'min' | 'max'> {
  value: number | undefined;
  onCommit: (value: number | undefined) => void;
  min: number;
  max?: number;
  integer?: boolean;
  /** Clearing the field means "no value"; otherwise it returns to the previous one. */
  clearable?: boolean;
}

/**
 * Number input that leaves the text alone while it is being typed: "7" on the way to "75" is not yet a value below the
 * minimum. Values inside the range apply immediately, the rest is limited when the field is left or Enter is pressed.
 */
export function NumberField({
  value,
  onCommit,
  min,
  max = Number.POSITIVE_INFINITY,
  integer = true,
  clearable = false,
  onBlur,
  onKeyDown,
  ...rest
}: NumberFieldProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const handleChange = (raw: string) => {
    setDraft(raw);
    if (raw === '') {
      if (clearable) onCommit(undefined);
      return;
    }
    const n = Number(raw);
    if (n >= min && n <= max && (!integer || Number.isInteger(n))) onCommit(n);
  };

  const finish = () => {
    if (draft !== null && draft !== '' && Number.isFinite(Number(draft))) {
      const n = Math.max(min, Math.min(max, Number(draft)));
      onCommit(integer ? Math.round(n) : n);
    }
    setDraft(null);
  };

  return (
    <input
      {...rest}
      type="number"
      className={`field ${rest.className ?? ''}`}
      min={min}
      max={Number.isFinite(max) ? max : undefined}
      value={draft ?? value ?? ''}
      onChange={(e) => handleChange(e.target.value)}
      onBlur={(e) => {
        finish();
        onBlur?.(e);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !isComposing(e)) finish();
        onKeyDown?.(e);
      }}
    />
  );
}

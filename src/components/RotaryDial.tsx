import { useState } from 'react';
import { soundEngine } from '../utils/soundEngine';

interface RotaryDialProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  tierLabel?: string;
  detents?: number[];
  onChange: (next: number) => void;
}

/**
 * Precision Pro Studio Fader Strip (replaces redundant knob+slider combo).
 * Click-to-edit tabular readout, wheel-scrub support, hairline fader, and quick detent notches.
 */
export function RotaryDial({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  tierLabel,
  detents,
  onChange,
}: RotaryDialProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(String(value));

  const ratio = Math.max(0, Math.min(1, (value - min) / Math.max(1, max - min)));
  const pct = Math.round(ratio * 100);

  const commitValue = (raw: number) => {
    const stepped = Math.round(raw / step) * step;
    const clamped = Math.max(min, Math.min(max, stepped));
    if (clamped !== value) {
      soundEngine.playClick(460 + Math.round(((clamped - min) / Math.max(1, max - min)) * 220));
      onChange(clamped);
    }
  };

  const commitEdit = () => {
    setEditing(false);
    const parsed = Number(draft);
    if (!Number.isNaN(parsed)) commitValue(parsed);
  };

  return (
    <div
      onWheel={(e) => {
        if (document.activeElement?.tagName === 'INPUT') return;
        e.preventDefault();
        commitValue(value + (e.deltaY < 0 ? step : -step));
      }}
      className="rounded-lg border border-[var(--border)] bg-[var(--bg-surface)]/70 px-3 py-2.5 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[12px] font-medium text-[var(--ink-2)]">{label}</span>
        <div className="flex items-center gap-1.5 shrink-0">
          {tierLabel && (
            <span className="rounded bg-[var(--bg-active)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-2)]">
              {tierLabel}
            </span>
          )}
          {editing ? (
            <input
              type="number"
              min={min}
              max={max}
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') commitEdit();
                if (e.key === 'Escape') setEditing(false);
              }}
              className="desk-input font-mono-tech h-6 w-14 rounded px-1.5 text-right text-[12px] font-semibold"
            />
          ) : (
            <button
              type="button"
              title="点击直接输入数值"
              onClick={() => {
                setDraft(String(value));
                setEditing(true);
              }}
              className="font-mono-tech rounded px-1.5 py-0.5 text-[13px] font-semibold text-[var(--ink)] hover:bg-[var(--bg-hover)] cursor-text transition-colors"
            >
              {value}
              {unit}
            </button>
          )}
        </div>
      </div>

      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--slider-pct': `${pct}%` } as React.CSSProperties}
        onChange={(e) => commitValue(Number(e.target.value))}
        className="desk-slider block w-full"
        aria-label={label}
      />

      {detents && detents.length > 0 && (
        <div className="flex items-center justify-between font-mono-tech text-[10px] text-[var(--ink-3)]">
          {detents.map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => commitValue(d)}
              className={`rounded px-1 py-0.5 transition-colors cursor-pointer ${
                value === d ? 'text-[var(--accent)] font-semibold' : 'hover:text-[var(--ink)]'
              }`}
            >
              {d}
              {unit}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

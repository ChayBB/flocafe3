'use client';

import { useState, type KeyboardEvent } from 'react';
import { Minus, Plus } from 'lucide-react';
import { useTranslations } from 'use-intl';

function decimalsOf(step: number): number {
  const text = String(step);
  const dot = text.indexOf('.');
  return dot < 0 ? 0 : text.length - dot - 1;
}

function snap(value: number, min: number, max: number, step: number): number {
  const decimals = decimalsOf(step);
  const stepped = Math.round((value - min) / step) * step + min;
  return Number(Math.min(max, Math.max(min, stepped)).toFixed(decimals));
}

export function NumericStepper({
  id,
  label,
  value,
  min,
  max,
  step,
  unit,
  precision,
  disabled = false,
  size = 'sm',
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit?: string;
  /** Decimal places shown; defaults to the step's own precision. */
  precision?: number;
  disabled?: boolean;
  /** 'lg' gives touch-sized buttons and a larger value. */
  size?: 'sm' | 'lg';
  onChange: (value: number) => void;
}) {
  const t = useTranslations('settings');
  const large = size === 'lg';
  const decimals = precision ?? decimalsOf(step);
  const shown = Math.min(max, Math.max(min, value)).toFixed(decimals);
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (raw: string) => Number(raw.replace(',', '.'));
  const isValid = (raw: string) =>
    raw.trim() !== '' && Number.isFinite(parse(raw)) && parse(raw) >= min && parse(raw) <= max;
  const invalid = draft !== null && !isValid(draft);

  const commit = (next: number) => {
    const snapped = snap(next, min, max, step);
    setDraft(null);
    if (snapped !== value) onChange(snapped);
  };

  const onType = (raw: string) => {
    setDraft(raw);
    if (isValid(raw)) {
      const snapped = snap(parse(raw), min, max, step);
      if (snapped !== value) onChange(snapped);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      commit(Number(shown) + (event.key === 'ArrowUp' ? step : -step));
    } else if (event.key === 'Enter') {
      setDraft(null);
    }
  };

  const atMin = Number(shown) <= min;
  const atMax = Number(shown) >= max;
  const buttonClass = `grid ${large ? 'h-11 w-11' : 'h-8 w-8'} shrink-0 place-items-center text-muted-foreground hover:bg-muted hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40`;
  const rangeText = `${min.toFixed(decimals)} – ${max.toFixed(decimals)}${unit ? ` ${unit}` : ''}`;

  return (
    <div className="flex flex-col items-end">
      <div
        className={`flex ${large ? 'h-11 rounded-lg' : 'h-8 rounded-md'} items-center overflow-hidden border bg-background ${
          invalid ? 'border-red-500' : 'border-border focus-within:border-brand'
        } ${disabled ? 'opacity-60' : ''}`}
        dir="ltr"
      >
        <button
          type="button"
          className={buttonClass}
          disabled={disabled || atMin}
          onClick={() => commit(Number(shown) - step)}
          aria-label={`${label} −`}
          tabIndex={-1}
        >
          <Minus size={large ? 18 : 14} />
        </button>
        <span className="flex h-full items-center border-x border-border">
          <input
            id={id}
            type="text"
            inputMode="decimal"
            role="spinbutton"
            aria-valuemin={min}
            aria-valuemax={max}
            aria-valuenow={Number(shown)}
            aria-invalid={invalid || undefined}
            value={draft ?? shown}
            disabled={disabled}
            onChange={(event) => onType(event.target.value)}
            onKeyDown={onKeyDown}
            onBlur={() => setDraft(null)}
            className={`h-full bg-transparent px-1 font-medium tabular-nums text-foreground outline-none disabled:cursor-not-allowed ${
              large ? 'w-16 text-center text-base' : 'w-14 text-end text-[13px]'
            }`}
          />
          {unit && <span className="pe-2 ps-0.5 text-xs text-muted-foreground">{unit}</span>}
        </span>
        <button
          type="button"
          className={buttonClass}
          disabled={disabled || atMax}
          onClick={() => commit(Number(shown) + step)}
          aria-label={`${label} +`}
          tabIndex={-1}
        >
          <Plus size={large ? 18 : 14} />
        </button>
      </div>
      {invalid && (
        <span className="mt-0.5 text-[11px] text-red-600" role="alert">
          {t('numericStepperRange', { range: rangeText })}
        </span>
      )}
    </div>
  );
}

/** A compact labelled row: label (and an optional note or reset) on the left, stepper on the right. */
export function StepperRow({
  label,
  note,
  onReset,
  resetLabel,
  disabled = false,
  ...stepper
}: Parameters<typeof NumericStepper>[0] & {
  note?: string;
  onReset?: () => void;
  resetLabel?: string;
}) {
  return (
    <div className="flex min-h-9 items-center justify-between gap-3 py-0.5">
      <span className="min-w-0">
        <label htmlFor={stepper.id} className="block text-[13px] text-foreground">
          {label}
        </label>
        {(note || (onReset && !disabled)) && (
          <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
            {note}
            {onReset && !disabled && (
              <button
                type="button"
                onClick={onReset}
                className="rounded px-1 text-brand hover:bg-muted"
              >
                {resetLabel}
              </button>
            )}
          </span>
        )}
      </span>
      <NumericStepper label={label} disabled={disabled} {...stepper} />
    </div>
  );
}

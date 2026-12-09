'use client';

import { useId, useState, type FormEvent } from 'react';
import { Link2 } from 'lucide-react';
import { useTranslations } from 'use-intl';

/** Pairs an unknown staff device with a one-time code shown in the POS settings. */
export function PairDeviceForm({ onSubmit }: { onSubmit: (code: string) => Promise<boolean> }) {
  const t = useTranslations('auth');
  const inputId = useId();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const normalized = code.toUpperCase().replace(/[\s-]/g, '');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || normalized.length !== 8) return;
    setBusy(true);
    setError(false);
    const paired = await onSubmit(normalized);
    setBusy(false);
    if (paired) setCode('');
    else setError(true);
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-testid="pair-device-form"
      className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-sm"
    >
      <p className="flex items-center gap-2 font-medium text-foreground">
        <Link2 size={16} aria-hidden />
        {t('pairDeviceTitle')}
      </p>
      <p className="text-xs text-muted-foreground">{t('pairDeviceHint')}</p>
      <label htmlFor={inputId} className="sr-only">
        {t('pairDeviceCode')}
      </label>
      <div className="flex gap-2">
        <input
          id={inputId}
          value={code}
          onChange={(event) => {
            setError(false);
            setCode(event.target.value);
          }}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={11}
          placeholder={t('pairDeviceCode')}
          aria-invalid={error}
          className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-2 font-mono tracking-widest uppercase"
        />
        <button
          type="submit"
          disabled={busy || normalized.length !== 8}
          className="rounded-lg bg-brand px-4 py-2 font-medium text-white disabled:opacity-50"
        >
          {t(busy ? 'pairDeviceWorking' : 'pairDeviceSubmit')}
        </button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {t('pairDeviceInvalid')}
        </p>
      )}
    </form>
  );
}

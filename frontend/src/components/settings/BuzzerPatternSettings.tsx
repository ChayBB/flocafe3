'use client';

import { useEffect, useState } from 'react';
import { Play, Square, Volume2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import {
  BUZZER_PATTERNS,
  buzzerPatternDurationMs,
  findBuzzerPattern,
} from '@shared/buzzer-patterns';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { playBuzzerPreview, stopBuzzerPreview } from '@/lib/buzzer-preview';

export type PrinterBeepMode = 'off' | 'buzzer' | 'drawer_pin2' | 'drawer_pin5';

export interface BuzzerSettingsValue {
  beep_before_print: PrinterBeepMode;
  beep_count: 1 | 2;
  beep_pattern: string | null;
}

const LEGACY_TIMINGS: Record<1 | 2, number[]> = { 1: [150], 2: [150, 300, 150] };

const seconds = (ms: number) => (ms / 1000).toFixed(2);

function choiceOf(value: BuzzerSettingsValue): string {
  if (value.beep_before_print === 'off') return 'off';
  if (findBuzzerPattern(value.beep_pattern)) return value.beep_pattern as string;
  return value.beep_count === 2 ? 'twice' : 'once';
}

export function BuzzerPatternSettings({
  value,
  onChange,
  printerId,
  connectionType,
}: {
  value: BuzzerSettingsValue;
  onChange: (next: BuzzerSettingsValue) => void;
  printerId: string | null;
  connectionType: string;
}) {
  const t = useTranslations('settings');
  const [previewing, setPreviewing] = useState(false);
  const [testing, setTesting] = useState(false);
  const choice = choiceOf(value);
  const pattern = findBuzzerPattern(value.beep_pattern);
  const timings =
    choice === 'off' ? [] : pattern ? [...pattern.timings] : LEGACY_TIMINGS[value.beep_count];
  const totalMs = buzzerPatternDurationMs({ timings });

  useEffect(() => stopBuzzerPreview, []);
  useEffect(() => {
    stopBuzzerPreview();
  }, [choice]);

  const choose = (next: string) => {
    const output = value.beep_before_print === 'off' ? 'buzzer' : value.beep_before_print;
    if (next === 'off') onChange({ ...value, beep_before_print: 'off', beep_pattern: null });
    else if (next === 'once' || next === 'twice')
      onChange({
        beep_before_print: output,
        beep_count: next === 'twice' ? 2 : 1,
        beep_pattern: null,
      });
    else onChange({ ...value, beep_before_print: output, beep_pattern: next });
  };

  const preview = () => {
    if (previewing) return stopBuzzerPreview();
    setPreviewing(true);
    playBuzzerPreview(timings, () => setPreviewing(false));
  };

  const testPrinter = async () => {
    if (!printerId) return;
    setTesting(true);
    try {
      const { data } = await api.post(`/printers/${printerId}/test-buzzer`, value);
      await new Promise((resolve) => setTimeout(resolve, Math.max(800, data.duration_ms ?? 0)));
    } catch {
      toast.error(t('printerBeepTestFailed'));
    } finally {
      setTesting(false);
    }
  };

  const stopPrinter = async () => {
    if (!printerId) return;
    await api.post(`/printers/${printerId}/test-buzzer/stop`).catch(() => undefined);
    setTesting(false);
  };

  const patternLabel = (number: number) =>
    t(`buzzerPatternLabel${number}` as 'buzzerPatternLabel6');

  return (
    <div className="mt-4 space-y-2" data-testid="printer-buzzer-settings">
      <label htmlFor="printer-beep-pattern" className="mb-1 block text-xs text-muted-foreground">
        {t('printerBeepPattern')}
      </label>
      <div className="flex flex-wrap gap-2">
        <select
          id="printer-beep-pattern"
          data-testid="printer-beep-pattern"
          value={choice}
          onChange={(event) => choose(event.target.value)}
          className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
        >
          <option value="off">{t('printerBeepOff')}</option>
          <option value="once">{t('printerBeepOnce')}</option>
          <option value="twice">{t('printerBeepTwice')}</option>
          {BUZZER_PATTERNS.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {t('printerBeepPatternOption', {
                number: entry.number,
                label: patternLabel(entry.number),
                seconds: seconds(buzzerPatternDurationMs(entry)),
              })}
              {entry.recommended ? ` — ${t('printerBeepRecommended')}` : ''}
            </option>
          ))}
        </select>
        {choice !== 'off' && (
          <select
            aria-label={t('printerBeepOutput')}
            data-testid="printer-beep-before-print"
            value={value.beep_before_print}
            onChange={(event) =>
              onChange({ ...value, beep_before_print: event.target.value as PrinterBeepMode })
            }
            className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
          >
            <option value="buzzer">{t('printerBeepBuzzer')}</option>
            <option value="drawer_pin2">{t('printerBeepDrawerPin2')}</option>
            <option value="drawer_pin5">{t('printerBeepDrawerPin5')}</option>
          </select>
        )}
      </div>

      {choice !== 'off' && (
        <>
          <div
            role="img"
            aria-label={t('printerBeepRhythm', { seconds: seconds(totalMs) })}
            data-testid="printer-beep-rhythm"
            className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
          >
            {timings.map((ms, index) => (
              <span
                key={index}
                data-tone={index % 2 === 0 ? 'on' : 'off'}
                style={{ flexGrow: ms }}
                className={index % 2 === 0 ? 'bg-brand' : 'bg-transparent'}
              />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground" data-testid="printer-beep-total">
              {t('printerBeepTotal', { seconds: seconds(totalMs) })}
            </span>
            <Button type="button" size="sm" variant="outline" onClick={preview}>
              {previewing ? <Square size={14} /> : <Play size={14} />}
              {previewing ? t('printerBeepStop') : t('printerBeepPreview')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!printerId || testing}
              title={printerId ? undefined : t('printerBeepSaveFirst')}
              onClick={() => void testPrinter()}
            >
              <Volume2 size={14} />
              {t('printerBeepTestPrinter')}
            </Button>
            {testing && pattern && connectionType === 'network' && (
              <Button type="button" size="sm" variant="ghost" onClick={() => void stopPrinter()}>
                <Square size={14} />
                {t('printerBeepStop')}
              </Button>
            )}
          </div>
          {testing && (
            <p role="status" className="text-xs text-brand">
              {t('printerBeepTesting')}
            </p>
          )}
          {previewing && (
            <p role="status" className="text-xs text-muted-foreground">
              {t('printerBeepPreviewing')}
            </p>
          )}
          {pattern && connectionType !== 'network' && (
            <p role="alert" className="text-xs text-destructive">
              {t('printerBeepPatternUnsupported', { count: value.beep_count })}
            </p>
          )}
          {pattern && connectionType === 'network' && value.beep_before_print === 'buzzer' && (
            <p className="text-xs text-muted-foreground">{t('printerBeepBuiltinLimit')}</p>
          )}
          <p className="text-xs text-muted-foreground">
            {pattern ? t('printerBeepPatternWhen') : t('printerBeepLegacyWhen')}
          </p>
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('printerBeepHint')}</p>
    </div>
  );
}

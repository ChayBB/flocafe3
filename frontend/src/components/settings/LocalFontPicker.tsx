'use client';

import { Check, Minus, Plus } from 'lucide-react';
import { isAxiosError } from 'axios';
import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import {
  DEFAULT_STAFF_ORDERING_FONT,
  readStaffOrderingFont,
  STAFF_ORDERING_FONT_KEY,
  STAFF_ORDERING_FONT_SCALE_KEY,
  STAFF_ORDERING_FONTS,
  type StaffOrderingFont,
} from '@shared/staff-ordering-font';
import {
  DEFAULT_FONT_SCALE,
  FONT_SCALE_MAX,
  FONT_SCALE_MIN,
  FONT_SCALE_STEP,
  isFontScale,
} from '@shared/font-scale';

const FONT_LABELS: Record<StaffOrderingFont, string> = {
  'th-sarabun-new': 'TH Sarabun New',
  'flo-sans-condensed': 'Flo Sans Condensed',
  sukhumvit: 'Sukhumvit',
};
const FONT_SETTING_PATH = `/settings/${STAFF_ORDERING_FONT_KEY}`;
const FONT_SCALE_SETTING_PATH = `/settings/${STAFF_ORDERING_FONT_SCALE_KEY}`;
const SCALE_BUTTON =
  'flex size-11 items-center justify-center rounded-lg hover:bg-muted disabled:opacity-40';

export function LocalFontPicker() {
  const t = useTranslations('settings');
  const profile = useTranslations('staffProfile');
  const kds = useTranslations('kds');
  const [font, setFont] = useState<StaffOrderingFont | null>(null);
  const [fontScale, setFontScale] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const displayedScale = fontScale ?? DEFAULT_FONT_SCALE;

  useEffect(() => {
    const controller = new AbortController();
    const config = { signal: controller.signal, timeout: 5000 };
    void Promise.allSettled([
      api.get(FONT_SETTING_PATH, config),
      api.get(FONT_SCALE_SETTING_PATH, config),
    ]).then(([fontResult, scaleResult]) => {
      if (controller.signal.aborted) return;
      if (fontResult.status === 'fulfilled') {
        setFont(readStaffOrderingFont(fontResult.value.data?.setting?.value));
      }
      if (scaleResult.status === 'fulfilled') {
        const value = Number(scaleResult.value.data?.setting?.value);
        if (isFontScale(value)) setFontScale(value);
      }
      if (fontResult.status === 'rejected' || scaleResult.status === 'rejected') {
        toast.error(t('reloadFailed'));
      }
      setLoading(false);
    });
    return () => controller.abort();
  }, [t]);

  const save = async <T extends StaffOrderingFont | number>(
    path: string,
    value: T,
    current: T | null,
    apply: (value: T) => void,
  ) => {
    if (loading || saving || value === current) return;
    setSaving(true);
    try {
      await api.put(path, { value });
      apply(value);
    } catch (error) {
      const response = isAxiosError<{ code?: string; error?: string }>(error)
        ? error.response
        : undefined;
      if (response?.data?.code === 'permission_denied') {
        toast.error(t('localFontPermissionDenied'));
      } else if (
        response?.status === 404 ||
        response?.status === 405 ||
        (response?.status === 403 &&
          response.data?.error === 'This setting cannot be updated via wildcard route')
      ) {
        toast.error(t('localFontServerUnavailable'));
      } else {
        toast.error(t('saveFailed'));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="staff-font-picker">
      <fieldset className="space-y-3" disabled={loading || saving}>
        <legend className="mb-3 font-semibold">{t('localFontTitle')}</legend>
        {STAFF_ORDERING_FONTS.map((id) => (
          <label
            key={id}
            className={`flex cursor-pointer items-center gap-3 rounded-xl border p-3 ${font === id ? 'border-brand bg-brand-light' : 'border-border'}`}
          >
            <input
              type="radio"
              name="local-font"
              value={id}
              checked={font === id}
              onChange={() => void save(FONT_SETTING_PATH, id, font, setFont)}
              className="size-4 accent-brand"
            />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{FONT_LABELS[id]}</span>
              <span
                data-testid={`font-preview-${id}`}
                className="block text-xl leading-relaxed"
                style={{ fontFamily: `var(--font-${id}), sans-serif` }}
              >
                {t('localFontPreview')}
              </span>
            </span>
            {font === id && <Check size={20} className="shrink-0 text-brand" aria-hidden="true" />}
          </label>
        ))}
      </fieldset>
      <button
        type="button"
        onClick={() => void save(FONT_SETTING_PATH, DEFAULT_STAFF_ORDERING_FONT, font, setFont)}
        disabled={loading || saving}
        aria-pressed={font === DEFAULT_STAFF_ORDERING_FONT}
        className="min-h-11 rounded-lg border border-border px-3 text-sm hover:bg-muted"
      >
        {t('localFontDefault')}
      </button>
      <div
        role="group"
        aria-label={profile('fontSize')}
        className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3"
      >
        <span className="flex items-center gap-2 font-semibold">
          <span aria-hidden="true" className="inline-flex items-baseline text-muted-foreground">
            <span className="text-xs">A</span>
            <span className="text-2xl leading-none">A</span>
          </span>
          {profile('fontSize')}
        </span>
        <div className="inline-flex items-center rounded-lg border border-border bg-background">
          <button
            type="button"
            data-testid="staff-default-font-smaller"
            aria-label={kds('fontSizeSmaller')}
            disabled={loading || saving || displayedScale <= FONT_SCALE_MIN}
            onClick={() =>
              void save(
                FONT_SCALE_SETTING_PATH,
                displayedScale - FONT_SCALE_STEP,
                fontScale,
                setFontScale,
              )
            }
            className={SCALE_BUTTON}
          >
            <Minus size={18} aria-hidden="true" />
          </button>
          <output
            data-testid="staff-default-font-scale"
            className="min-w-14 px-1 text-center font-semibold tabular-nums"
          >
            {fontScale === null ? '—' : `${fontScale}%`}
          </output>
          <button
            type="button"
            data-testid="staff-default-font-larger"
            aria-label={kds('fontSizeLarger')}
            disabled={loading || saving || displayedScale >= FONT_SCALE_MAX}
            onClick={() =>
              void save(
                FONT_SCALE_SETTING_PATH,
                displayedScale + FONT_SCALE_STEP,
                fontScale,
                setFontScale,
              )
            }
            className={SCALE_BUTTON}
          >
            <Plus size={18} aria-hidden="true" />
          </button>
        </div>
      </div>
    </div>
  );
}

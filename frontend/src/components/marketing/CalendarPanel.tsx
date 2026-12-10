'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useLocale, useTranslations } from 'use-intl';
import { Pencil, Trash2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { useFormatDate } from '@/hooks/useFormatDate';
import type { CalendarCategory, CalendarEvent } from '@shared/marketing';
import { marketingApi, marketingErrorCode, type CalendarRange } from './marketing-api';

interface Draft {
  id?: string;
  bundled: boolean;
  name_th: string;
  name_en: string;
  rule: 'fixed' | 'dated';
  month: string;
  day: string;
  date: string;
  duration_days: string;
}

const EMPTY: Draft = {
  bundled: false,
  name_th: '',
  name_en: '',
  rule: 'fixed',
  month: '1',
  day: '1',
  date: '',
  duration_days: '1',
};

const CATEGORY_KEYS: Record<CalendarCategory, string> = {
  public: 'calendarCategoryPublic',
  buddhist: 'calendarCategoryBuddhist',
  cultural: 'calendarCategoryCultural',
  commercial: 'calendarCategoryCommercial',
  custom: 'calendarCategoryCustom',
};

const ERROR_KEYS: Record<string, string> = {
  name_invalid: 'calendarNameInvalid',
  duration_invalid: 'calendarDurationInvalid',
  date_invalid: 'calendarDateInvalid',
  rule_invalid: 'calendarDateInvalid',
  event_locked: 'calendarEventLocked',
};

const pad = (value: number) => String(value).padStart(2, '0');

export function CalendarPanel() {
  const t = useTranslations('marketing');
  const locale = useLocale();
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.manage');
  const { formatDate } = useFormatDate();
  const [range, setRange] = useState<CalendarRange | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [lunarInputs, setLunarInputs] = useState<Record<string, string>>({});
  const [draft, setDraft] = useState<Draft | null>(null);

  const showError = useCallback(
    (error: unknown) => {
      const key = ERROR_KEYS[marketingErrorCode(error) ?? ''];
      toast.error(key ? t(key as 'calendarDateInvalid') : t('saveFailed'));
    },
    [t],
  );

  const reload = useCallback(() => {
    marketingApi
      .calendar()
      .then(setRange)
      .catch(() => toast.error(t('loadFailed')));
    marketingApi
      .calendarEvents()
      .then(setEvents)
      .catch(() => toast.error(t('loadFailed')));
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const name = (item: { name_th?: string; name_en?: string; nameTh?: string; nameEn?: string }) =>
    locale.startsWith('th') ? (item.name_th ?? item.nameTh) : (item.name_en ?? item.nameEn);
  const day = (value: string, options?: Intl.DateTimeFormatOptions) =>
    formatDate(`${value} 00:00:00`, { timeZone: 'UTC', ...options });
  const span = (start: string, end: string) =>
    start === end ? day(start) : t('calendarSpan', { start: day(start), end: day(end) });
  const yearLabel = (year: number) => day(`${year}-01-01`, { month: undefined, day: undefined });
  const monthName = (month: number) =>
    day(`2024-${pad(month)}-01`, { year: undefined, day: undefined, month: 'long' });
  const weekdayName = (weekday: number) =>
    new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(
      new Date(Date.UTC(2024, 0, 7 + weekday)),
    );

  const lunarDates = useMemo(() => {
    const byKey = new Map<string, CalendarEvent[]>();
    for (const event of events)
      if (event.rule === 'dated' && event.festival_key && event.date)
        byKey.set(event.festival_key, [...(byKey.get(event.festival_key) ?? []), event]);
    return byKey;
  }, [events]);
  const festivals = events.filter((event) => !(event.rule === 'dated' && event.festival_key));

  const ruleLabel = (event: CalendarEvent) => {
    if (event.rule === 'fixed')
      return t('calendarRuleYearly', {
        date: day(`2024-${pad(event.month!)}-${pad(event.day!)}`, {
          year: undefined,
          month: 'long',
        }),
      });
    if (event.rule === 'nth_weekday')
      return t('calendarRuleNthWeekday', {
        nth: event.nth!,
        weekday: weekdayName(event.weekday!),
        month: monthName(event.month!),
      });
    if (event.rule === 'lunar') return t('calendarRuleLunar');
    return t('calendarRuleOnce', { date: day(event.date!) });
  };

  const saveLunar = async (festivalKey: string, year: number, date: string | null) => {
    try {
      await marketingApi.setLunarDate(festivalKey, year, date);
      setLunarInputs((current) => ({ ...current, [`${festivalKey}:${year}`]: '' }));
      toast.success(t('saved'));
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const toggle = async (event: CalendarEvent) => {
    try {
      await marketingApi.saveCalendarEvent({
        id: event.id,
        name_th: event.name_th,
        name_en: event.name_en,
        rule: event.rule === 'dated' ? 'dated' : 'fixed',
        month: event.month ?? undefined,
        day: event.day ?? undefined,
        date: event.date ?? undefined,
        duration_days: event.duration_days,
        active: !event.active,
      });
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const edit = (event: CalendarEvent) =>
    setDraft({
      id: event.id,
      bundled: event.source === 'bundled',
      name_th: event.name_th,
      name_en: event.name_en,
      rule: event.rule === 'dated' ? 'dated' : 'fixed',
      month: String(event.month ?? 1),
      day: String(event.day ?? 1),
      date: event.date ?? '',
      duration_days: String(event.duration_days),
    });

  const saveDraft = async () => {
    if (!draft) return;
    try {
      await marketingApi.saveCalendarEvent({
        id: draft.id,
        name_th: draft.name_th,
        name_en: draft.name_en.trim() || draft.name_th,
        rule: draft.rule,
        month: Number(draft.month),
        day: Number(draft.day),
        date: draft.date,
        duration_days: Number(draft.duration_days),
      });
      setDraft(null);
      toast.success(t('saved'));
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const remove = async (id: string) => {
    try {
      await marketingApi.deleteCalendarEvent(id);
      if (draft?.id === id) setDraft(null);
      reload();
    } catch (error) {
      showError(error);
    }
  };

  if (!range) return <p className="text-sm text-muted-foreground">{t('loading')}</p>;

  return (
    <div className="space-y-6" data-testid="marketing-calendar">
      {range.missing.length > 0 && (
        <section
          className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-4"
          data-testid="calendar-missing"
        >
          <h2 className="font-medium text-foreground">{t('calendarMissingTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('calendarMissingHint')}</p>
          <ul className="divide-y divide-border">
            {range.missing.map((item) => {
              const key = `${item.festivalKey}:${item.year}`;
              return (
                <li key={key} className="flex flex-wrap items-center gap-2 py-2">
                  <span className="min-w-0 flex-1 text-sm text-foreground">
                    {name(item)} · {yearLabel(item.year)}
                  </span>
                  {canManage && (
                    <>
                      <DatePickerInput
                        type="date"
                        aria-label={t('calendarLunarDate')}
                        min={`${item.year}-01-01`}
                        max={`${item.year}-12-31`}
                        value={lunarInputs[key] ?? ''}
                        onChange={(e) =>
                          setLunarInputs((current) => ({ ...current, [key]: e.target.value }))
                        }
                        className="min-h-9 rounded-md border border-input bg-background ps-2 text-sm"
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={!lunarInputs[key]}
                        onClick={() => saveLunar(item.festivalKey, item.year, lunarInputs[key])}
                      >
                        {t('save')}
                      </Button>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-medium text-foreground">
          {t('calendarUpcoming', { from: day(range.from), to: day(range.to) })}
        </h2>
        <ul
          className="divide-y divide-border rounded-lg border border-border"
          data-testid="calendar-upcoming"
        >
          {range.occurrences.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('calendarNone')}</li>
          )}
          {range.occurrences.map((item) => (
            <li key={`${item.eventId}:${item.start}`} className="flex items-center gap-3 px-3 py-2">
              <span className="w-44 shrink-0 text-sm text-muted-foreground">
                {span(item.start, item.end)}
              </span>
              <span className="min-w-0 flex-1 text-sm font-medium text-foreground">
                {name(item)}
              </span>
              <Badge variant="secondary">
                {t(CATEGORY_KEYS[item.category] as 'calendarCategoryPublic')}
              </Badge>
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="font-medium text-foreground">{t('calendarAllTitle')}</h2>
          {canManage && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setDraft({ ...EMPTY })}
            >
              {t('calendarAdd')}
            </Button>
          )}
        </div>

        {draft && (
          <div
            className="space-y-3 rounded-lg border border-border bg-card p-4"
            data-testid="calendar-form"
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">{t('calendarNameTh')}</span>
                <Input
                  maxLength={80}
                  value={draft.name_th}
                  onChange={(e) => setDraft({ ...draft, name_th: e.target.value })}
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block text-muted-foreground">{t('calendarNameEn')}</span>
                <Input
                  maxLength={80}
                  value={draft.name_en}
                  onChange={(e) => setDraft({ ...draft, name_en: e.target.value })}
                />
              </label>
            </div>
            {!draft.bundled && (
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex gap-2">
                  {(['fixed', 'dated'] as const).map((rule) => (
                    <Button
                      key={rule}
                      type="button"
                      size="sm"
                      variant={draft.rule === rule ? 'default' : 'outline'}
                      onClick={() => setDraft({ ...draft, rule })}
                    >
                      {rule === 'fixed' ? t('calendarYearly') : t('calendarOnce')}
                    </Button>
                  ))}
                </div>
                {draft.rule === 'fixed' ? (
                  <>
                    <label className="block text-sm">
                      <span className="mb-1 block text-muted-foreground">{t('calendarDay')}</span>
                      <Input
                        type="number"
                        min={1}
                        max={31}
                        className="w-20"
                        value={draft.day}
                        onChange={(e) => setDraft({ ...draft, day: e.target.value })}
                      />
                    </label>
                    <label className="block text-sm">
                      <span className="mb-1 block text-muted-foreground">{t('calendarMonth')}</span>
                      <select
                        className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                        value={draft.month}
                        onChange={(e) => setDraft({ ...draft, month: e.target.value })}
                      >
                        {Array.from({ length: 12 }, (_, index) => (
                          <option key={index + 1} value={index + 1}>
                            {monthName(index + 1)}
                          </option>
                        ))}
                      </select>
                    </label>
                  </>
                ) : (
                  <label className="block text-sm">
                    <span className="mb-1 block text-muted-foreground">{t('calendarDate')}</span>
                    <DatePickerInput
                      type="date"
                      value={draft.date}
                      onChange={(e) => setDraft({ ...draft, date: e.target.value })}
                      className="min-h-9 rounded-md border border-input bg-background ps-2 text-sm"
                    />
                  </label>
                )}
              </div>
            )}
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">{t('calendarDuration')}</span>
              <Input
                type="number"
                min={1}
                max={31}
                className="w-24"
                value={draft.duration_days}
                onChange={(e) => setDraft({ ...draft, duration_days: e.target.value })}
              />
            </label>
            <div className="flex gap-2">
              <Button type="button" onClick={saveDraft}>
                {t('save')}
              </Button>
              <Button type="button" variant="outline" onClick={() => setDraft(null)}>
                {t('cancel')}
              </Button>
            </div>
          </div>
        )}

        <ul
          className="divide-y divide-border rounded-lg border border-border"
          data-testid="calendar-events"
        >
          {festivals.map((event) => (
            <li key={event.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 accent-primary"
                aria-label={t('calendarActive')}
                checked={!!event.active}
                disabled={!canManage}
                onChange={() => toggle(event)}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium text-foreground">{name(event)}</span>
                <span className="block text-xs text-muted-foreground">{ruleLabel(event)}</span>
                {event.rule === 'lunar' && event.festival_key && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {(lunarDates.get(event.festival_key) ?? []).map((dated) => (
                      <Badge key={dated.id} variant="outline" className="gap-1">
                        {span(dated.date!, addDays(dated.date!, event.duration_days - 1))}
                        {canManage && (
                          <button
                            type="button"
                            aria-label={t('remove')}
                            onClick={() =>
                              saveLunar(event.festival_key!, Number(dated.date!.slice(0, 4)), null)
                            }
                          >
                            <X size={12} />
                          </button>
                        )}
                      </Badge>
                    ))}
                  </span>
                )}
              </span>
              <Badge variant="secondary">
                {t(CATEGORY_KEYS[event.category] as 'calendarCategoryPublic')}
              </Badge>
              {canManage && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('calendarEdit')}
                  onClick={() => edit(event)}
                >
                  <Pencil size={14} />
                </Button>
              )}
              {canManage && event.source === 'owner' && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('remove')}
                  onClick={() => remove(event.id)}
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

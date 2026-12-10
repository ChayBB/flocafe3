'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import api from '@/lib/api';

type ManualState = 'OPEN' | 'PAUSED' | 'CLOSED';
type Day = { opens: string; closes: string } | null;

interface Config {
  manual_state: ManualState;
  hours_enabled: boolean;
  timezone: string;
  days: Day[];
  cutoff_minutes: number;
  max_order_age_s: number;
}

interface Access {
  state: 'OPEN' | 'PAUSED' | 'CLOSING' | 'CLOSED' | 'UNKNOWN';
  code: string | null;
  business_date: string;
  configured: boolean;
  config: Config;
}

interface AuditRow {
  id: number;
  actor_name: string | null;
  action: 'state_changed' | 'settings_changed';
  from_state: string | null;
  to_state: string | null;
  created_at: string;
}

const DAY_KEYS = ['oaMon', 'oaTue', 'oaWed', 'oaThu', 'oaFri', 'oaSat', 'oaSun'] as const;
const STATE_KEYS = {
  OPEN: 'oaStateOpen',
  PAUSED: 'oaStatePaused',
  CLOSING: 'oaStateClosing',
  CLOSED: 'oaStateClosed',
  UNKNOWN: 'oaStateUnknown',
} as const;
const STATE_STYLE: Record<Access['state'], string> = {
  OPEN: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  PAUSED: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  CLOSING: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
  CLOSED: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300',
  UNKNOWN: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
};

/** ตั้งค่า → QR Ordering → ระบบควบคุมการรับออเดอร์: state, weekly hours and their audit history. */
export function OrderAccessControl({ canManage }: { canManage: boolean }) {
  const t = useTranslations('settings');
  const [access, setAccess] = useState<Access | null>(null);
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [draft, setDraft] = useState<Config | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState(false);

  const apply = (data: { access: Access; audit: AuditRow[] }) => {
    setAccess(data.access);
    setAudit(data.audit);
    setDraft(data.access.config);
  };

  useEffect(() => {
    let cancelled = false;
    api
      .get('/qr-cloud/order-access')
      .then(({ data }) => {
        if (!cancelled) apply(data);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save(changes: Partial<Config>) {
    setBusy(true);
    setError(false);
    setSaved(false);
    try {
      const { data } = await api.put('/qr-cloud/order-access', changes);
      apply(data);
      setSaved(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  if (!access || !draft) {
    return (
      <section className="rounded-md border border-border p-3 text-sm text-muted-foreground">
        {error ? t('oaLoadFailed') : t('oaLoading')}
      </section>
    );
  }

  const setDay = (index: number, day: Day) =>
    setDraft({ ...draft, days: draft.days.map((value, i) => (i === index ? day : value)) });

  return (
    <section
      data-setting-section="qr-order-access"
      data-testid="order-access-control"
      className="space-y-4 rounded-xl border border-border bg-card p-6 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold text-foreground">{t('oaTitle')}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{t('oaHint')}</p>
        </div>
        <span
          data-testid="order-access-state"
          className={`rounded-full px-3 py-1 text-xs font-semibold ${STATE_STYLE[access.state]}`}
        >
          {t(STATE_KEYS[access.state])}
        </span>
      </div>
      {access.code === 'BUSINESS_SESSION_CLOSED' && (
        <p className="rounded-md bg-muted px-3 py-2 text-xs">{t('oaDayClosed')}</p>
      )}

      <div className="flex flex-wrap gap-2">
        {(['OPEN', 'PAUSED', 'CLOSED'] as const).map((state) => (
          <Button
            key={state}
            type="button"
            variant={access.config.manual_state === state ? 'default' : 'outline'}
            disabled={!canManage || busy || access.config.manual_state === state}
            onClick={() => void save({ manual_state: state })}
            data-testid={`order-access-${state.toLowerCase()}`}
          >
            {t(
              state === 'OPEN' ? 'oaActionOpen' : state === 'PAUSED' ? 'oaActionPause' : 'oaActionClose',
            )}
          </Button>
        ))}
      </div>

      <fieldset disabled={!canManage || busy} className="space-y-3">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={draft.hours_enabled}
            onChange={(event) => setDraft({ ...draft, hours_enabled: event.target.checked })}
          />
          <span>{t('oaHoursEnabled')}</span>
        </label>
        {draft.hours_enabled && (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">{t('oaHoursHint')}</p>
            {DAY_KEYS.map((key, index) => {
              const day = draft.days[index];
              return (
                <div key={key} className="flex flex-wrap items-center gap-2">
                  <label className="flex w-28 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={day !== null}
                      onChange={(event) =>
                        setDay(index, event.target.checked ? { opens: '10:00', closes: '22:00' } : null)
                      }
                    />
                    {t(key)}
                  </label>
                  {day ? (
                    <>
                      <Input
                        type="time"
                        value={day.opens}
                        onChange={(event) => setDay(index, { ...day, opens: event.target.value })}
                        className="w-32"
                        aria-label={t('oaOpens')}
                      />
                      <span>–</span>
                      <Input
                        type="time"
                        value={day.closes}
                        onChange={(event) => setDay(index, { ...day, closes: event.target.value })}
                        className="w-32"
                        aria-label={t('oaCloses')}
                      />
                      {day.closes <= day.opens && (
                        <span className="text-xs text-muted-foreground">{t('oaOvernight')}</span>
                      )}
                    </>
                  ) : (
                    <span className="text-xs text-muted-foreground">{t('oaDayOff')}</span>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">
            <span className="block text-xs text-muted-foreground">{t('oaCutoff')}</span>
            <Input
              type="number"
              min={0}
              max={240}
              value={draft.cutoff_minutes}
              onChange={(event) => setDraft({ ...draft, cutoff_minutes: Number(event.target.value) })}
            />
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-muted-foreground">{t('oaMaxAge')}</span>
            <Input
              type="number"
              min={1}
              max={60}
              value={Math.round(draft.max_order_age_s / 60)}
              onChange={(event) =>
                setDraft({ ...draft, max_order_age_s: Number(event.target.value) * 60 })
              }
            />
          </label>
          <label className="space-y-1">
            <span className="block text-xs text-muted-foreground">{t('oaTimezone')}</span>
            <Input
              value={draft.timezone}
              onChange={(event) => setDraft({ ...draft, timezone: event.target.value })}
            />
          </label>
        </div>
        {canManage && (
          <div className="flex items-center gap-3">
            <Button
              type="button"
              onClick={() => {
                const { manual_state: _state, ...settings } = draft;
                void save(settings);
              }}
              data-testid="order-access-save"
            >
              {t('oaSave')}
            </Button>
            {saved && <span className="text-xs text-emerald-600">{t('oaSaved')}</span>}
            {error && <span className="text-xs text-red-600">{t('oaSaveFailed')}</span>}
          </div>
        )}
      </fieldset>

      <div className="space-y-2">
        <h3 className="font-medium">{t('oaAuditTitle')}</h3>
        {audit.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t('oaAuditEmpty')}</p>
        ) : (
          <ul data-testid="order-access-audit" className="divide-y divide-border text-xs">
            {audit.map((row) => (
              <li key={row.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span>
                  {row.action === 'state_changed'
                    ? t('oaAuditState', {
                        from: row.from_state ? t(STATE_KEYS[row.from_state as ManualState]) : '—',
                        to: row.to_state ? t(STATE_KEYS[row.to_state as ManualState]) : '—',
                      })
                    : t('oaAuditSettings')}
                </span>
                <span className="text-muted-foreground">
                  {row.actor_name ?? '—'} · {new Date(`${row.created_at.replace(' ', 'T')}Z`).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

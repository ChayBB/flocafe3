'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { LoaderCircle, Plus, RefreshCw, X } from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Toggle } from '@/components/settings/Toggle';
import { BestsellerBadge } from '@/components/pos/BestsellerBadge';
import { ProductSearchInput } from '@/components/pos/ProductSearchInput';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { matchesProductSearch, parseQuantitySearch } from '@/lib/quantity-search';
import { useFormatDate } from '@/hooks/useFormatDate';
import {
  BESTSELLER_BADGE_STYLES,
  BESTSELLER_LABEL_MAX_LENGTH,
  BESTSELLER_LOOKBACK_DAYS,
  BESTSELLER_MAXIMUM_RANKS,
  BESTSELLER_MINIMUM_QUANTITY,
  normalizeBestsellerSettings,
  type BestsellerSettings,
} from '@shared/bestseller';

type Run = {
  id: number;
  trigger: string;
  status: 'running' | 'success' | 'failed';
  window_start_date: string | null;
  window_end_date: string | null;
  ranked_count: number | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

type Status = {
  settings: BestsellerSettings;
  last_run: Run | null;
  last_success: Run | null;
  next_run: string | null;
};

type PreviewRow = {
  product_id: string;
  product_name: string;
  category_name: string | null;
  net_quantity: number;
  rank: number | null;
  status: 'badge' | 'excluded' | 'below_minimum' | 'outside_top_n' | 'disabled';
};

type Named = { id: string; name: string };

/** Picks menu items or categories that never get the badge, e.g. rice, ice or towels. */
function ExclusionList({
  label,
  placeholder,
  options,
  selected,
  disabled,
  onChange,
  removeLabel,
  searchLabel,
}: {
  label: string;
  placeholder: string;
  options: Named[];
  selected: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
  removeLabel: string;
  searchLabel?: string;
}) {
  const tCommon = useTranslations('common');
  const [search, setSearch] = useState('');
  const query = parseQuantitySearch(search)?.query ?? search.trim();
  const nameOf = new Map(options.map((option) => [option.id, option.name]));
  const available = options.filter(
    (option) => !selected.includes(option.id) && matchesProductSearch(option.name, query),
  );
  const add = (id: string) => onChange([...selected, id].sort());
  return (
    <div className="grid gap-1.5">
      <span className="text-sm text-muted-foreground">{label}</span>
      {searchLabel && (
        <ProductSearchInput
          placeholder={searchLabel}
          value={search}
          onChange={setSearch}
          disabled={disabled}
          onSubmit={() => {
            if (!query) return;
            const match =
              available.find((option) => option.name.toLowerCase() === query.toLowerCase()) ??
              (available.length === 1 ? available[0] : undefined);
            if (match) add(match.id);
          }}
        />
      )}
      {query &&
        (available.length ? (
          <ul
            aria-label={label}
            className="mb-2 grid max-h-48 gap-1 overflow-y-auto rounded-lg border border-border bg-background p-1"
          >
            {available.map((option) => (
              <li key={option.id}>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => add(option.id)}
                  className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-start text-sm hover:bg-muted focus-visible:outline-brand disabled:opacity-50"
                >
                  <Plus size={14} aria-hidden="true" className="shrink-0 text-brand" />
                  <span className="min-w-0 break-words">{option.name}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="mb-2 text-sm text-muted-foreground">
            {tCommon('noResults')}
          </p>
        ))}
      <div className="flex flex-wrap gap-1.5">
        {selected.map((id) => (
          <span
            key={id}
            className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1 text-xs"
          >
            {nameOf.get(id) ?? id}
            {!disabled && (
              <button
                type="button"
                aria-label={`${removeLabel} ${nameOf.get(id) ?? id}`}
                onClick={() => onChange(selected.filter((item) => item !== id))}
                className="rounded-full text-muted-foreground hover:text-foreground"
              >
                <X size={12} />
              </button>
            )}
          </span>
        ))}
        {!query && (
          <select
            aria-label={label}
            value=""
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value) add(event.target.value);
            }}
            className="h-8 max-w-full rounded-md border border-border bg-background px-2 text-xs"
          >
            <option value="">{placeholder}</option>
            {available.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
        )}
      </div>
    </div>
  );
}

const SWITCHES = [
  'showOnCustomerMenu',
  'showOnQrOrdering',
  'showOnStaffMenu',
] as const satisfies readonly (keyof BestsellerSettings)[];

export function BestsellerSettingsCard() {
  const t = useTranslations('bestseller');
  const tenant = useAuthStore((state) => state.currentTenant);
  const canManage = tenantCan(tenant, 'settings.manage');
  const canSeeSales = tenantCan(tenant, 'reports.view');
  const { formatDateTime } = useFormatDate();
  const [status, setStatus] = useState<Status | null>(null);
  const [draft, setDraft] = useState<BestsellerSettings | null>(null);
  const [preview, setPreview] = useState<PreviewRow[] | null>(null);
  const [busy, setBusy] = useState<'save' | 'recalculate' | null>(null);
  const [menuItems, setMenuItems] = useState<Named[]>([]);
  const [menuCategories, setMenuCategories] = useState<Named[]>([]);

  useEffect(() => {
    let cancelled = false;
    const flat = (rows: unknown): { id?: unknown; name?: unknown }[] =>
      (Array.isArray(rows) ? rows : []).flatMap((row) => [row, ...flat(row?.children)]);
    const names = (rows: unknown): Named[] =>
      flat(rows)
        .filter((row): row is Named => Boolean(row?.id && row?.name))
        .map(({ id, name }) => ({ id: String(id), name: String(name) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'th'));
    Promise.all([api.get('/products'), api.get('/categories')])
      .then(([products, categories]) => {
        if (cancelled) return;
        setMenuItems(names(products.data?.products ?? products.data));
        setMenuCategories(names(categories.data?.categories ?? categories.data));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const loadPreview = useCallback(() => {
    if (!canSeeSales) return;
    api
      .get('/bestseller/preview')
      .then(({ data }) => setPreview(data.rows ?? []))
      .catch(() => setPreview(null));
  }, [canSeeSales]);

  const apply = useCallback(
    (data: Status) => {
      setStatus(data);
      setDraft(data.settings);
      loadPreview();
    },
    [loadPreview],
  );

  useEffect(() => {
    let cancelled = false;
    api
      .get('/bestseller/settings')
      .then(({ data }) => !cancelled && apply(data))
      .catch(() => !cancelled && toast.error(t('loadFailed')));
    return () => {
      cancelled = true;
    };
  }, [apply, t]);

  if (!status || !draft) {
    return (
      <section className="rounded-xl border border-border bg-card p-5 flex justify-center">
        <LoaderCircle className="animate-spin" />
      </section>
    );
  }

  const set = <K extends keyof BestsellerSettings>(key: K, value: BestsellerSettings[K]) =>
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  const checked = normalizeBestsellerSettings(draft, status.settings);
  const dirty = JSON.stringify(draft) !== JSON.stringify(status.settings);

  async function save() {
    if (!checked.ok) return;
    setBusy('save');
    try {
      const { data } = await api.put('/bestseller/settings', checked.settings);
      apply(data);
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(null);
    }
  }

  async function recalculate() {
    setBusy('recalculate');
    try {
      const { data } = await api.post('/bestseller/recalculate');
      apply(data);
      toast.success(t('recalculated'));
    } catch (failure) {
      const code = (failure as { response?: { data?: { code?: string } } })?.response?.data?.code;
      toast.error(code === 'bestseller_busy' ? t('busy') : t('recalculateFailed'));
    } finally {
      setBusy(null);
    }
  }

  const last = status.last_run;
  const fieldClass =
    'w-full rounded-md border border-input bg-background px-3 py-2 text-sm disabled:opacity-50';

  return (
    <section
      className="rounded-xl border border-border bg-card p-5 space-y-5"
      data-testid="bestseller-settings"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h3 className="font-semibold text-foreground">{t('title')}</h3>
          <p className="text-sm text-muted-foreground">{t('description')}</p>
        </div>
        <Toggle
          value={draft.enabled}
          onChange={(value) => set('enabled', value)}
          label={t('enabled')}
          disabled={!canManage}
          dataTestId="bestseller-enabled"
        />
      </div>

      <div className="grid gap-5 md:grid-cols-[1fr_200px] items-start">
        <div className="grid gap-3 sm:grid-cols-2 content-start">
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('lookbackDays')}</span>
            <Input
              type="number"
              min={BESTSELLER_LOOKBACK_DAYS.min}
              max={BESTSELLER_LOOKBACK_DAYS.max}
              value={draft.lookbackDays}
              disabled={!canManage}
              onChange={(event) => set('lookbackDays', Number(event.target.value))}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('minimumQuantity')}</span>
            <Input
              type="number"
              min={BESTSELLER_MINIMUM_QUANTITY.min}
              max={BESTSELLER_MINIMUM_QUANTITY.max}
              value={draft.minimumQuantity}
              disabled={!canManage}
              onChange={(event) => set('minimumQuantity', Number(event.target.value))}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('maximumRank')}</span>
            <select
              className={fieldClass}
              value={draft.maximumRank}
              disabled={!canManage}
              onChange={(event) =>
                set('maximumRank', Number(event.target.value) as BestsellerSettings['maximumRank'])
              }
            >
              {BESTSELLER_MAXIMUM_RANKS.map((rank) => (
                <option key={rank} value={rank}>
                  {t('topN', { count: rank })}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('rankingScope')}</span>
            <select
              className={fieldClass}
              value={draft.rankingScope}
              disabled={!canManage}
              onChange={(event) =>
                set('rankingScope', event.target.value as BestsellerSettings['rankingScope'])
              }
            >
              <option value="category">{t('scopeCategory')}</option>
              <option value="store">{t('scopeStore')}</option>
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('badgeStyle')}</span>
            <select
              className={fieldClass}
              value={draft.badgeStyle}
              disabled={!canManage}
              onChange={(event) =>
                set('badgeStyle', event.target.value as BestsellerSettings['badgeStyle'])
              }
            >
              {BESTSELLER_BADGE_STYLES.map((style) => (
                <option key={style} value={style}>
                  {t(
                    `style.${style}` as
                      | 'style.corner_ribbon'
                      | 'style.flame_pill'
                      | 'style.crown_badge'
                      | 'style.gold_ribbon'
                      | 'style.minimal_pill',
                  )}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('labelTh')}</span>
            <Input
              value={draft.badgeLabelTh}
              maxLength={BESTSELLER_LABEL_MAX_LENGTH}
              disabled={!canManage}
              onChange={(event) => set('badgeLabelTh', event.target.value)}
            />
          </label>
          <label className="space-y-1 text-sm">
            <span className="text-muted-foreground">{t('labelEn')}</span>
            <Input
              value={draft.badgeLabelEn}
              maxLength={BESTSELLER_LABEL_MAX_LENGTH}
              disabled={!canManage}
              onChange={(event) => set('badgeLabelEn', event.target.value)}
            />
          </label>
          <div className="space-y-1 text-sm sm:col-span-2">
            <span className="text-muted-foreground">{t('refreshTime')}</span>
            <div className="flex items-center gap-3">
              <Toggle
                value={draft.autoRefresh}
                onChange={(value) => set('autoRefresh', value)}
                label={t('autoRefresh')}
                disabled={!canManage}
              />
              <Input
                type="time"
                className="w-32"
                value={draft.refreshTime}
                disabled={!canManage || !draft.autoRefresh}
                onChange={(event) => set('refreshTime', event.target.value)}
              />
            </div>
          </div>
        </div>

        <div className="space-y-1">
          <span className="text-sm text-muted-foreground">{t('preview')}</span>
          <div className="grid grid-cols-2 gap-2">
            {(['th', 'en'] as const).map((language) => (
              <div key={language} className="rounded-xl border border-border p-1.5">
                <div className="relative aspect-square overflow-hidden rounded-lg bg-gradient-to-br from-amber-200 via-orange-300 to-rose-300">
                  <BestsellerBadge
                    style={draft.badgeStyle}
                    label={language === 'th' ? draft.badgeLabelTh : draft.badgeLabelEn}
                  />
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {language === 'th' ? 'ไทย' : 'English'}
                </p>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        {SWITCHES.map((key) => (
          <div
            key={key}
            className="flex items-center justify-between gap-3 rounded-lg bg-muted/40 px-3 py-2"
          >
            <span className="text-sm">{t(key)}</span>
            <Toggle
              value={draft[key]}
              onChange={(value) => set(key, value)}
              label={t(key)}
              disabled={!canManage}
            />
          </div>
        ))}
      </div>

      <div className="grid gap-3 rounded-lg bg-muted/40 p-3">
        <p className="text-xs text-muted-foreground">{t('exclusionsHint')}</p>
        <ExclusionList
          label={t('excludedProducts')}
          searchLabel={t('searchExcludedProducts')}
          placeholder={t('addExclusion')}
          options={menuItems}
          selected={draft.excludedProductIds}
          disabled={!canManage}
          onChange={(ids) => set('excludedProductIds', ids)}
          removeLabel={t('removeExclusion')}
        />
        <ExclusionList
          label={t('excludedCategories')}
          placeholder={t('addExclusion')}
          options={menuCategories}
          selected={draft.excludedCategoryIds}
          disabled={!canManage}
          onChange={(ids) => set('excludedCategoryIds', ids)}
          removeLabel={t('removeExclusion')}
        />
      </div>

      {!checked.ok && <p className="text-sm text-red-600">{t('invalid')}</p>}

      <div className="flex flex-wrap items-center gap-2">
        {canManage && (
          <>
            <Button disabled={!dirty || !checked.ok || busy !== null} onClick={save}>
              {busy === 'save' && <LoaderCircle className="me-2 animate-spin" size={16} />}
              {t('save')}
            </Button>
            <Button variant="outline" disabled={busy !== null} onClick={recalculate}>
              <RefreshCw
                className={`me-2 ${busy === 'recalculate' ? 'animate-spin' : ''}`}
                size={16}
              />
              {t('recalculate')}
            </Button>
          </>
        )}
      </div>

      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        <dt className="text-muted-foreground">{t('lastCalculated')}</dt>
        <dd data-testid="bestseller-last-run">
          {status.last_success?.finished_at
            ? formatDateTime(`${status.last_success.finished_at.replace(' ', 'T')}Z`)
            : t('never')}
        </dd>
        <dt className="text-muted-foreground">{t('status')}</dt>
        <dd>
          {last
            ? t(
                `runStatus.${last.status}` as
                  | 'runStatus.running'
                  | 'runStatus.success'
                  | 'runStatus.failed',
              )
            : t('never')}
          {last?.status === 'failed' && (
            <span className="ms-1 text-red-600">({t('keptPrevious')})</span>
          )}
        </dd>
        <dt className="text-muted-foreground">{t('window')}</dt>
        <dd>
          {status.last_success?.window_start_date
            ? `${status.last_success.window_start_date} – ${status.last_success.window_end_date}`
            : '—'}
        </dd>
        <dt className="text-muted-foreground">{t('nextCalculation')}</dt>
        <dd>{status.next_run ?? t('manualOnly')}</dd>
      </dl>

      {canSeeSales && preview && (
        <div className="overflow-x-auto">
          <h4 className="mb-2 text-sm font-medium">{t('rankingPreview')}</h4>
          {preview.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('noSales')}</p>
          ) : (
            <table className="w-full text-sm" data-testid="bestseller-preview">
              <thead className="text-muted-foreground">
                <tr className="text-start">
                  <th className="py-1 pe-2 text-start font-normal">{t('colRank')}</th>
                  <th className="py-1 pe-2 text-start font-normal">{t('colMenu')}</th>
                  <th className="py-1 pe-2 text-start font-normal">{t('colCategory')}</th>
                  <th className="py-1 pe-2 text-end font-normal">{t('colSold')}</th>
                  <th className="py-1 text-start font-normal">{t('colStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((row) => (
                  <tr key={row.product_id} className="border-t border-border">
                    <td className="py-1 pe-2">{row.rank ?? '—'}</td>
                    <td className="py-1 pe-2">{row.product_name}</td>
                    <td className="py-1 pe-2 text-muted-foreground">{row.category_name ?? '—'}</td>
                    <td className="py-1 pe-2 text-end tabular-nums">{row.net_quantity}</td>
                    <td
                      className={`py-1 ${row.status === 'badge' ? 'text-green-700 dark:text-green-400' : 'text-muted-foreground'}`}
                    >
                      {t(
                        `rowStatus.${row.status}` as
                          | 'rowStatus.badge'
                          | 'rowStatus.excluded'
                          | 'rowStatus.below_minimum'
                          | 'rowStatus.outside_top_n'
                          | 'rowStatus.disabled',
                        { minimum: draft.minimumQuantity },
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}

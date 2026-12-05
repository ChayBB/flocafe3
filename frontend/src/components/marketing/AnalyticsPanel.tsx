'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import type { RfmBand } from '@shared/marketing';
import { TRIGGER_KEYS } from './AutomationPanel';
import {
  marketingApi,
  marketingErrorCode,
  type Attribution,
  type AttributionResult,
  type MemberAnalytics,
} from './marketing-api';

const RFM_KEYS: Record<RfmBand, string> = {
  champion: 'rfmChampion',
  loyal: 'rfmLoyal',
  recent: 'rfmRecent',
  at_risk: 'rfmAtRisk',
  lapsed: 'rfmLapsed',
  no_visits: 'rfmNoVisits',
};

const WINDOWS = [3, 7, 14, 30];

const localDate = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

function defaultRange() {
  const to = new Date();
  const from = new Date(to);
  from.setDate(from.getDate() - 29);
  return { from: localDate(from), to: localDate(to) };
}

export function AnalyticsPanel() {
  const t = useTranslations('marketing');
  const formatCurrency = useFormatCurrency();
  const { formatDate } = useFormatDate();
  const [range, setRange] = useState(defaultRange);
  const [windowDays, setWindowDays] = useState(7);
  const [members, setMembers] = useState<MemberAnalytics | null>(null);
  const [results, setResults] = useState<Attribution | null>(null);

  const tr = (key: string, values?: Record<string, string | number>) =>
    t(key as 'saved', values as never);

  const load = useCallback(() => {
    Promise.all([
      marketingApi.memberAnalytics(range.from, range.to),
      marketingApi.attribution(range.from, range.to, windowDays),
    ])
      .then(([nextMembers, nextResults]) => {
        setMembers(nextMembers);
        setResults(nextResults);
      })
      .catch((error) =>
        toast.error(
          marketingErrorCode(error) === 'range_invalid'
            ? t('analyticsRangeInvalid')
            : t('loadFailed'),
        ),
      );
  }, [range, windowDays, t]);

  useEffect(() => {
    load();
  }, [load]);

  const percent = (value: number | null) =>
    value === null ? '—' : `${Math.round(value * 1000) / 10}%`;
  const share = (part: number, whole: number) => (whole ? percent(part / whole) : '—');

  const resultCells = (row: AttributionResult) => (
    <>
      <td className="px-2 py-1.5 text-end">{row.messaged}</td>
      <td className="px-2 py-1.5 text-end">
        {row.returned}{' '}
        <span className="text-muted-foreground">({share(row.returned, row.messaged)})</span>
      </td>
      <td className="px-2 py-1.5 text-end">{row.redeemed}</td>
      <td className="px-2 py-1.5 text-end">{row.bills}</td>
      <td className="px-2 py-1.5 text-end">{formatCurrency(row.revenue)}</td>
    </>
  );

  const resultHead = (
    <>
      <th className="px-2 py-1.5 text-end font-medium">{t('analyticsMessaged')}</th>
      <th className="px-2 py-1.5 text-end font-medium">{t('analyticsReturned')}</th>
      <th className="px-2 py-1.5 text-end font-medium">{t('analyticsRedeemed')}</th>
      <th className="px-2 py-1.5 text-end font-medium">{t('analyticsBills')}</th>
      <th className="px-2 py-1.5 text-end font-medium">{t('analyticsRevenue')}</th>
    </>
  );

  return (
    <div className="space-y-4" data-testid="marketing-analytics">
      <div className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-card p-4">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('analyticsFrom')}</span>
          <DatePickerInput
            type="date"
            value={range.from}
            max={range.to}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, from: e.target.value }))}
            className="min-h-9 rounded-md border border-input bg-background ps-2 text-sm"
            data-testid="analytics-from"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-muted-foreground">{t('analyticsTo')}</span>
          <DatePickerInput
            type="date"
            value={range.to}
            min={range.from}
            onChange={(e) => e.target.value && setRange((r) => ({ ...r, to: e.target.value }))}
            className="min-h-9 rounded-md border border-input bg-background ps-2 text-sm"
            data-testid="analytics-to"
          />
        </label>
        <Button type="button" variant="outline" onClick={load}>
          {t('analyticsRefresh')}
        </Button>
        <p className="w-full text-xs text-muted-foreground">{t('analyticsRangeHint')}</p>
      </div>

      {members && (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Kpi label={t('analyticsActiveMembers')} value={String(members.members.active)} />
            <Kpi label={t('analyticsJoined')} value={String(members.members.joined)} />
            <Kpi
              label={t('analyticsRepeatRate')}
              value={percent(members.repeat.rate)}
              note={t('analyticsRepeatNote', {
                repeat: members.repeat.repeatCustomers,
                customers: members.repeat.customers,
              })}
            />
            <Kpi
              label={t('analyticsMemberRevenue')}
              value={formatCurrency(members.repeat.revenue)}
              note={t('analyticsBillsCount', { count: members.repeat.bills })}
            />
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="mb-2 font-medium text-foreground">{t('analyticsTierMix')}</h3>
              <ul className="space-y-1 text-sm">
                {members.tierMix.map((tier) => (
                  <li key={tier.code ?? 'none'} className="flex justify-between gap-2">
                    <span>{tier.name ?? tier.code ?? t('analyticsNoTier')}</span>
                    <span className="text-muted-foreground">
                      {tier.members} ({share(tier.members, members.members.active)})
                    </span>
                  </li>
                ))}
              </ul>
              <div className="mt-4 border-t border-border pt-3">
                <h3 className="font-medium text-foreground">{t('analyticsLiability')}</h3>
                <p className="text-sm text-muted-foreground">
                  {members.points.mode === 'points'
                    ? t('analyticsLiabilityPoints', {
                        points: members.points.outstanding,
                        value: formatCurrency(members.points.value ?? 0),
                      })
                    : t('analyticsLiabilityCashback')}
                </p>
              </div>
            </section>

            <section className="rounded-xl border border-border bg-card p-4">
              <h3 className="mb-1 font-medium text-foreground">{t('analyticsRfm')}</h3>
              <p className="mb-2 text-xs text-muted-foreground">{t('analyticsRfmHint')}</p>
              <table className="w-full text-sm">
                <tbody>
                  {members.rfm.map((row) => (
                    <tr
                      key={row.band}
                      className="border-t border-border"
                      data-testid={`rfm-${row.band}`}
                    >
                      <td className="py-1.5">
                        <p>{tr(RFM_KEYS[row.band])}</p>
                        <p className="text-xs text-muted-foreground">
                          {tr(`${RFM_KEYS[row.band]}Hint`)}
                        </p>
                      </td>
                      <td className="py-1.5 text-end">{row.members}</td>
                      <td className="py-1.5 text-end">{formatCurrency(row.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          </div>
        </>
      )}

      {results && (
        <section className="space-y-3 rounded-xl border border-border bg-card p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-medium text-foreground">{t('analyticsResults')}</h3>
              <p className="text-xs text-muted-foreground">
                {t('analyticsResultsHint', { days: results.windowDays })}
              </p>
            </div>
            <div className="flex gap-1" role="group" aria-label={t('analyticsWindow')}>
              {WINDOWS.map((days) => (
                <Button
                  key={days}
                  type="button"
                  size="sm"
                  variant={windowDays === days ? 'default' : 'outline'}
                  onClick={() => setWindowDays(days)}
                >
                  {t('analyticsWindowDays', { days })}
                </Button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 text-start font-medium">{t('analyticsCampaign')}</th>
                  {resultHead}
                </tr>
              </thead>
              <tbody>
                {results.campaigns.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-2 py-2 text-muted-foreground">
                      {t('analyticsNoCampaigns')}
                    </td>
                  </tr>
                )}
                {results.campaigns.map((row) => (
                  <tr key={row.id} className="border-t border-border">
                    <td className="px-2 py-1.5">
                      <span>{row.name}</span>{' '}
                      <span className="text-xs text-muted-foreground">{formatDate(row.at)}</span>
                      {row.sendMode === 'dry_run' && (
                        <Badge variant="outline" className="ms-1">
                          {t('analyticsDryRun')}
                        </Badge>
                      )}
                    </td>
                    {resultCells(row)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 text-start font-medium">{t('analyticsAutomation')}</th>
                  {resultHead}
                </tr>
              </thead>
              <tbody>
                {results.automations.length === 0 && (
                  <tr>
                    <td colSpan={6} className="px-2 py-2 text-muted-foreground">
                      {t('analyticsNoAutomations')}
                    </td>
                  </tr>
                )}
                {results.automations.map((row) => (
                  <tr key={row.id} className="border-t border-border">
                    <td className="px-2 py-1.5">
                      <span>{row.name}</span>{' '}
                      <span className="text-xs text-muted-foreground">
                        {tr(TRIGGER_KEYS[row.trigger])}
                      </span>
                      {row.dryRun && (
                        <Badge variant="outline" className="ms-1">
                          {t('analyticsDryRun')}
                        </Badge>
                      )}
                    </td>
                    {resultCells(row)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted-foreground">{t('analyticsAttributionNote')}</p>
        </section>
      )}
    </div>
  );
}

function Kpi({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="truncate text-lg font-semibold text-foreground">{value}</p>
      {note && <p className="truncate text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

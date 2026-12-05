'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Download, ShieldOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import { Ltr } from '@/components/layout/Ltr';
import type { ConsentPurpose, TimelineEvent } from '@shared/marketing';
import { marketingApi, marketingErrorCode, type MemberSummary } from './marketing-api';

const PURPOSE_KEYS = {
  marketing_sms: 'purposeSms',
  marketing_whatsapp: 'purposeWhatsapp',
  marketing_social_audience: 'purposeSocial',
  profiling: 'purposeProfiling',
} as const;

const KIND_KEYS = {
  bill: 'eventBill',
  points: 'eventPoints',
  wallet: 'eventWallet',
  tier: 'eventTier',
  message: 'eventMessage',
  consent: 'eventConsent',
} as const;

export function MemberPanel({
  customerId,
  onChanged,
}: {
  customerId: string;
  onChanged: () => void;
}) {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const formatCurrency = useFormatCurrency();
  const { formatDate, formatTime } = useFormatDate();
  const [member, setMember] = useState<MemberSummary | null>(null);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [points, setPoints] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmAnonymize, setConfirmAnonymize] = useState(false);

  const canConsent = tenantCan(tenant, 'marketing.consent.manage');
  const canAdjust = tenantCan(tenant, 'marketing.settings.manage');
  const canExport = tenantCan(tenant, 'marketing.member.export');

  const [reloadKey, setReloadKey] = useState(0);
  const load = useCallback(() => setReloadKey((key) => key + 1), []);

  useEffect(() => {
    let cancelled = false;
    Promise.all([marketingApi.member(customerId), marketingApi.timeline(customerId)])
      .then(([summary, timeline]) => {
        if (cancelled) return;
        setMember(summary);
        setEvents(timeline);
        setHasMore(timeline.length === 30);
      })
      .catch(() => {
        if (!cancelled) toast.error(t('loadFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [customerId, reloadKey, t]);

  const loadMore = async () => {
    const last = events[events.length - 1];
    if (!last) return;
    try {
      const next = await marketingApi.timeline(customerId, last.at);
      setEvents((current) => [...current, ...next]);
      setHasMore(next.length === 30);
    } catch {
      toast.error(t('loadFailed'));
    }
  };

  const setConsent = async (purpose: ConsentPurpose, granted: boolean) => {
    setBusy(true);
    try {
      const consents = await marketingApi.recordConsent(
        customerId,
        purpose,
        granted ? 'granted' : 'withdrawn',
      );
      setMember((current) => (current ? { ...current, consents } : current));
      toast.success(t('saved'));
      load();
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const submitAdjust = async () => {
    const value = Number(points);
    if (!Number.isInteger(value) || value === 0 || !reason.trim()) {
      toast.error(t('adjustInvalid'));
      return;
    }
    setBusy(true);
    try {
      await marketingApi.adjustPoints(customerId, value, reason.trim());
      setPoints('');
      setReason('');
      toast.success(t('saved'));
      load();
    } catch (error) {
      toast.error(
        marketingErrorCode(error) === 'points_insufficient'
          ? t('pointsInsufficient')
          : t('saveFailed'),
      );
    } finally {
      setBusy(false);
    }
  };

  const downloadExport = async () => {
    try {
      const data = await marketingApi.exportMember(customerId);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `member-${customerId}.json`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const anonymize = async () => {
    setBusy(true);
    try {
      await marketingApi.anonymize(customerId);
      setConfirmAnonymize(false);
      toast.success(t('anonymized'));
      onChanged();
      load();
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!member) return <p className="p-6 text-sm text-muted-foreground">{t('loading')}</p>;
  const { customer, stats } = member;
  const tierCode = customer.tier_override_code ?? customer.tier_code;

  return (
    <div className="space-y-5" data-testid="marketing-member-panel">
      <div>
        <p className="text-lg font-semibold text-foreground">{customer.name}</p>
        <p className="text-sm text-muted-foreground">
          {customer.phone ? <Ltr>{customer.phone}</Ltr> : t('noPhone')}
          {customer.birthday ? ` · ${t('birthday')}: ${formatDate(customer.birthday)}` : ''}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label={t('tier')} value={tierCode ?? '-'} />
        <Stat
          label={member.loyaltyMode === 'points' ? t('pointsBalance') : t('walletBalance')}
          value={
            member.loyaltyMode === 'points'
              ? String(member.pointsBalance)
              : formatCurrency(member.walletBalance)
          }
        />
        <Stat label={t('visits')} value={String(stats.visits)} />
        <Stat label={t('totalSpent')} value={formatCurrency(Number(stats.total_spent))} />
      </div>

      <section>
        <p className="mb-2 font-medium text-foreground">{t('consentTitle')}</p>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {member.consents.map((consent) => (
            <li
              key={consent.purpose}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <span className="min-w-0">
                <span className="block text-sm text-foreground">
                  {t(PURPOSE_KEYS[consent.purpose])}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {consent.status === 'granted'
                    ? t('consentGranted')
                    : consent.status === 'withdrawn'
                      ? t('consentWithdrawn')
                      : t('consentUnknown')}
                  {consent.created_at ? ` · ${formatDate(consent.created_at)}` : ''}
                </span>
              </span>
              {canConsent && (
                <Button
                  type="button"
                  size="sm"
                  variant={consent.status === 'granted' ? 'outline' : 'default'}
                  disabled={busy}
                  data-testid={`consent-toggle-${consent.purpose}`}
                  onClick={() => setConsent(consent.purpose, consent.status !== 'granted')}
                >
                  {consent.status === 'granted' ? t('withdraw') : t('grant')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      </section>

      {canAdjust && member.loyaltyMode === 'points' && (
        <section>
          <p className="mb-2 font-medium text-foreground">{t('adjustTitle')}</p>
          <div className="flex flex-wrap gap-2">
            <Input
              className="w-28"
              inputMode="numeric"
              value={points}
              placeholder="+50 / -20"
              onChange={(event) => setPoints(event.target.value)}
              aria-label={t('adjustPoints')}
            />
            <Input
              className="min-w-40 flex-1"
              value={reason}
              placeholder={t('adjustReason')}
              onChange={(event) => setReason(event.target.value)}
              aria-label={t('adjustReason')}
            />
            <Button type="button" disabled={busy} onClick={submitAdjust}>
              {t('adjustSave')}
            </Button>
          </div>
        </section>
      )}

      <section>
        <p className="mb-2 font-medium text-foreground">{t('timelineTitle')}</p>
        {events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('timelineEmpty')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {events.map((event) => (
              <li
                key={`${event.kind}-${event.ref}`}
                className="flex justify-between gap-3 px-4 py-2 text-sm"
              >
                <span className="min-w-0">
                  <span className="font-medium text-foreground">{t(KIND_KEYS[event.kind])}</span>{' '}
                  <span className="text-muted-foreground">
                    {event.label}
                    {event.detail ? ` · ${event.detail}` : ''}
                  </span>
                </span>
                <span className="shrink-0 text-end text-muted-foreground">
                  {event.amount !== null && (
                    <span className="block text-foreground">
                      {event.kind === 'points'
                        ? event.amount
                        : formatCurrency(Number(event.amount))}
                    </span>
                  )}
                  <span className="block text-xs">
                    {formatDate(event.at)} {formatTime(event.at)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
        {hasMore && (
          <Button type="button" variant="outline" size="sm" className="mt-2" onClick={loadMore}>
            {t('loadMore')}
          </Button>
        )}
      </section>

      {canExport && (
        <section className="flex flex-wrap gap-2 border-t border-border pt-4">
          <Button type="button" variant="outline" onClick={downloadExport}>
            <Download size={15} className="me-1" />
            {t('exportData')}
          </Button>
          {customer.is_active === 1 && (
            <Button type="button" variant="destructive" onClick={() => setConfirmAnonymize(true)}>
              <ShieldOff size={15} className="me-1" />
              {t('anonymize')}
            </Button>
          )}
        </section>
      )}

      <Dialog open={confirmAnonymize} onOpenChange={setConfirmAnonymize}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('anonymizeTitle')}</DialogTitle>
            <DialogDescription>{t('anonymizeBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmAnonymize(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={anonymize}>
              {t('anonymizeConfirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="truncate font-semibold text-foreground">{value}</p>
    </div>
  );
}

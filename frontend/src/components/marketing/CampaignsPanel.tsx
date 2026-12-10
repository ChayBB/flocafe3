'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Send, Trash2 } from 'lucide-react';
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
import { useFormatDate } from '@/hooks/useFormatDate';
import { Ltr } from '@/components/layout/Ltr';
import { CAMPAIGN_MESSAGE_MAX, CAMPAIGN_PLACEHOLDERS, smsSegments } from '@shared/marketing';
import {
  marketingApi,
  marketingErrorCode,
  type Campaign,
  type CampaignPreview,
  type CampaignRecipient,
  type Segment,
} from './marketing-api';

interface Draft {
  id?: string;
  name: string;
  segmentId: string;
  message: string;
}

const EMPTY: Draft = { name: '', segmentId: '', message: '' };

const SKIP_KEYS = {
  no_phone: 'skipNoPhone',
  no_consent: 'skipNoConsent',
  frequency_cap: 'skipFrequencyCap',
  inactive: 'skipInactive',
} as const;

const STATUS_KEYS = {
  dry_run: 'recipientDryRun',
  sent: 'recipientSent',
  skipped: 'recipientSkipped',
  failed: 'recipientFailed',
} as const;

const SEND_ERROR_KEYS: Record<string, 'quietHoursBlocked' | 'liveUnavailable' | 'alreadySent'> = {
  quiet_hours: 'quietHoursBlocked',
  live_unavailable: 'liveUnavailable',
  campaign_not_draft: 'alreadySent',
};

export function CampaignsPanel() {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.campaigns.manage');
  const canSend = tenantCan(tenant, 'marketing.campaigns.send');
  const { formatDate, formatTime } = useFormatDate();
  const [campaigns, setCampaigns] = useState<Campaign[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [selected, setSelected] = useState<Campaign | null>(null);
  const [preview, setPreview] = useState<CampaignPreview | null>(null);
  const [recipients, setRecipients] = useState<CampaignRecipient[]>([]);
  const [confirmSend, setConfirmSend] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    Promise.all([marketingApi.campaigns(), marketingApi.segments()])
      .then(([list, segs]) => {
        setCampaigns(list);
        setSegments(segs);
      })
      .catch(() => toast.error(t('loadFailed')));
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const open = (campaign: Campaign) => {
    setSelected(campaign);
    setPreview(null);
    setDraft({
      id: campaign.id,
      name: campaign.name,
      segmentId: campaign.segment_id ?? '',
      message: campaign.message,
    });
    if (campaign.status !== 'draft')
      marketingApi
        .recipients(campaign.id)
        .then(setRecipients)
        .catch(() => toast.error(t('loadFailed')));
    else setRecipients([]);
  };

  const startNew = () => {
    setSelected(null);
    setPreview(null);
    setRecipients([]);
    setDraft(EMPTY);
  };

  const save = async (): Promise<Campaign | null> => {
    if (!draft.name.trim()) {
      toast.error(t('nameRequired'));
      return null;
    }
    try {
      const saved = await marketingApi.saveCampaign({
        id: draft.id,
        name: draft.name.trim(),
        segment_id: draft.segmentId || null,
        message: draft.message,
      });
      setSelected(saved);
      setDraft((current) => ({ ...current, id: saved.id }));
      reload();
      return saved;
    } catch {
      toast.error(t('saveFailed'));
      return null;
    }
  };

  const runPreview = async () => {
    const saved = await save();
    if (!saved) return;
    try {
      setPreview(await marketingApi.previewCampaign(saved.id));
    } catch (error) {
      const code = marketingErrorCode(error);
      toast.error(
        code === 'segment_required'
          ? t('segmentRequired')
          : code === 'message_required'
            ? t('messageRequired')
            : t('loadFailed'),
      );
    }
  };

  const send = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      const sent = await marketingApi.sendCampaign(selected.id);
      setConfirmSend(false);
      toast.success(t('campaignSent', { count: sent.sent_count }));
      reload();
      open(sent);
    } catch (error) {
      const key = SEND_ERROR_KEYS[marketingErrorCode(error) ?? ''];
      toast.error(key ? t(key) : t('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    try {
      await marketingApi.deleteCampaign(id);
      if (draft.id === id) startNew();
      reload();
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const editable = canManage && (!selected || selected.status === 'draft');
  const counter = smsSegments(draft.message);

  return (
    <div className="grid gap-5 lg:grid-cols-[18rem_1fr]" data-testid="marketing-campaigns">
      <div className="space-y-2">
        {canManage && (
          <Button type="button" variant="outline" className="w-full" onClick={startNew}>
            {t('newCampaign')}
          </Button>
        )}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {campaigns.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('noCampaigns')}</li>
          )}
          {campaigns.map((campaign) => (
            <li key={campaign.id} className="flex items-center gap-2 px-3 py-2">
              <button
                type="button"
                className="min-w-0 flex-1 text-start"
                onClick={() => open(campaign)}
              >
                <span className="block truncate text-sm font-medium text-foreground">
                  {campaign.name}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {campaign.status === 'draft'
                    ? t('statusDraft')
                    : `${t('statusSent')} · ${campaign.send_mode === 'dry_run' ? t('modeDryRun') : t('modeMock')} · ${campaign.sent_count}`}
                </span>
              </button>
              {canManage && campaign.status === 'draft' && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('remove')}
                  onClick={() => remove(campaign.id)}
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('campaignName')}</span>
            <Input
              value={draft.name}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('campaignSegment')}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={draft.segmentId}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, segmentId: e.target.value })}
            >
              <option value="">{t('chooseSegment')}</option>
              {segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('campaignMessage')}</span>
          <textarea
            className="min-h-28 w-full rounded-md border border-input bg-background p-2 text-sm"
            maxLength={CAMPAIGN_MESSAGE_MAX}
            value={draft.message}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, message: e.target.value })}
          />
          <span className="mt-1 flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">
            <span>
              {t('placeholdersHint', {
                list: CAMPAIGN_PLACEHOLDERS.map((p) => `{${p}}`).join(' '),
              })}
            </span>
            <span>{t('smsCounter', { length: counter.length, parts: counter.parts })}</span>
          </span>
        </label>
        <p className="text-xs text-muted-foreground">{t('optOutHint')}</p>

        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => void save().then((s) => s && toast.success(t('saved')))}
            >
              {t('save')}
            </Button>
            <Button type="button" variant="outline" onClick={runPreview}>
              {t('preview')}
            </Button>
            {canSend && preview && preview.eligible > 0 && (
              <Button type="button" onClick={() => setConfirmSend(true)}>
                <Send size={15} className="me-1" />
                {t('sendCampaign')}
              </Button>
            )}
          </div>
        )}

        {preview && (
          <div
            className="space-y-2 rounded-lg border border-border p-4 text-sm"
            data-testid="campaign-preview"
          >
            <p className="font-medium text-foreground">
              {t('previewSummary', { eligible: preview.eligible, matched: preview.matched })}
            </p>
            {Object.entries(preview.skipped).map(([reason, count]) => (
              <p key={reason} className="text-muted-foreground">
                {reason in SKIP_KEYS ? t(SKIP_KEYS[reason as keyof typeof SKIP_KEYS]) : reason}:{' '}
                {count}
              </p>
            ))}
            <p className="text-muted-foreground">
              {t('previewMode')}: {preview.sendMode === 'mock' ? t('modeMock') : t('modeDryRun')}
              {preview.quietHours ? ` · ${t('quietHoursBlocked')}` : ''}
            </p>
            {preview.samples.map((sample, index) => (
              <div key={index} className="rounded-md bg-muted/50 px-3 py-2">
                <p className="text-xs text-muted-foreground">
                  {sample.name} {sample.phone ? <Ltr>{sample.phone}</Ltr> : null}
                </p>
                <p className="whitespace-pre-wrap text-foreground">{sample.body}</p>
              </div>
            ))}
          </div>
        )}

        {selected && selected.status !== 'draft' && (
          <div className="space-y-2">
            <p className="text-sm text-muted-foreground">
              {t('sentSummary', {
                sent: selected.sent_count,
                skipped: selected.skipped_count,
                failed: selected.failed_count,
              })}
              {selected.sent_at
                ? ` · ${formatDate(selected.sent_at)} ${formatTime(selected.sent_at)}`
                : ''}
            </p>
            <ul className="max-h-80 divide-y divide-border overflow-y-auto rounded-lg border border-border">
              {recipients.map((recipient) => (
                <li key={recipient.id} className="flex justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate text-foreground">
                    {recipient.name} {recipient.phone ? <Ltr>{recipient.phone}</Ltr> : null}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {t(STATUS_KEYS[recipient.status])}
                    {recipient.skip_reason && recipient.skip_reason in SKIP_KEYS
                      ? ` · ${t(SKIP_KEYS[recipient.skip_reason as keyof typeof SKIP_KEYS])}`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <Dialog open={confirmSend} onOpenChange={setConfirmSend}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('sendConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {preview?.sendMode === 'mock'
                ? t('sendConfirmMock', { count: preview?.eligible ?? 0 })
                : t('sendConfirmDryRun', { count: preview?.eligible ?? 0 })}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmSend(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" disabled={busy} onClick={send}>
              {t('sendCampaign')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

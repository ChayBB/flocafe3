'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useLocale, useTranslations } from 'use-intl';
import { Play, Trash2 } from 'lucide-react';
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
import {
  AUTOMATION_DEFAULT_DAYS,
  AUTOMATION_TRIGGERS,
  CAMPAIGN_MESSAGE_MAX,
  CAMPAIGN_PLACEHOLDERS,
  smsSegments,
  type AutomationRule,
  type AutomationTrigger,
  type CalendarEvent,
  type SendMode,
} from '@shared/marketing';
import {
  marketingApi,
  marketingErrorCode,
  type AutomationPreview,
  type AutomationRun,
  type Segment,
} from './marketing-api';

interface Draft {
  id?: string;
  name: string;
  trigger: AutomationTrigger;
  days: string;
  calendarEventId: string;
  segmentId: string;
  message: string;
}

const emptyDraft = (trigger: AutomationTrigger = 'birthday'): Draft => ({
  name: '',
  trigger,
  days: String(AUTOMATION_DEFAULT_DAYS[trigger]),
  calendarEventId: '',
  segmentId: '',
  message: '',
});

export const TRIGGER_KEYS: Record<AutomationTrigger, string> = {
  birthday: 'triggerBirthday',
  winback: 'triggerWinback',
  tier_promoted: 'triggerTierPromoted',
  points_expiry: 'triggerPointsExpiry',
  festival: 'triggerFestival',
};

const DAYS_KEYS: Partial<Record<AutomationTrigger, string>> = {
  birthday: 'automationDaysBirthday',
  winback: 'automationDaysWinback',
  points_expiry: 'automationDaysExpiry',
  festival: 'automationDaysFestival',
};

const SKIP_KEYS: Record<string, string> = {
  no_phone: 'skipNoPhone',
  no_consent: 'skipNoConsent',
  frequency_cap: 'skipFrequencyCap',
  inactive: 'skipInactive',
};

const RUN_STATUS_KEYS: Record<string, string> = {
  pending: 'automationRunPending',
  dry_run: 'recipientDryRun',
  sent: 'recipientSent',
  skipped: 'recipientSkipped',
  failed: 'recipientFailed',
};

const ERROR_KEYS: Record<string, string> = {
  name_invalid: 'automationNameRequired',
  message_required: 'messageRequired',
  message_too_long: 'messageRequired',
  days_invalid: 'automationDaysInvalid',
  festival_invalid: 'automationFestivalRequired',
  automation_has_runs: 'automationHasRuns',
};

export function AutomationPanel() {
  const t = useTranslations('marketing');
  const locale = useLocale();
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.campaigns.manage');
  const canSend = tenantCan(tenant, 'marketing.campaigns.send');
  const { formatDate, formatTime } = useFormatDate();
  const [rules, setRules] = useState<AutomationRule[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [festivals, setFestivals] = useState<CalendarEvent[]>([]);
  const [draft, setDraft] = useState<Draft>(emptyDraft());
  const [preview, setPreview] = useState<AutomationPreview | null>(null);
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [sendMode, setSendMode] = useState<SendMode>('dry_run');
  const [confirmRun, setConfirmRun] = useState(false);
  const [busy, setBusy] = useState(false);

  const tr = (key: string, values?: Record<string, string | number>) =>
    t(key as 'saved', values as never);

  const showError = useCallback(
    (error: unknown) => {
      const key = ERROR_KEYS[marketingErrorCode(error) ?? ''];
      toast.error(key ? t(key as 'saved') : t('saveFailed'));
    },
    [t],
  );

  const reload = useCallback(() => {
    marketingApi
      .automationRules()
      .then(setRules)
      .catch(() => toast.error(t('loadFailed')));
    marketingApi
      .segments()
      .then(setSegments)
      .catch(() => setSegments([]));
    marketingApi
      .calendarEvents()
      .then((events) => setFestivals(events.filter((e) => !(e.rule === 'dated' && e.festival_key))))
      .catch(() => setFestivals([]));
    marketingApi
      .campaignSettings()
      .then((settings) => setSendMode(settings.sendMode))
      .catch(() => undefined);
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const open = (rule: AutomationRule) => {
    setPreview(null);
    setDraft({
      id: rule.id,
      name: rule.name,
      trigger: rule.trigger,
      days: String(rule.days),
      calendarEventId: rule.calendar_event_id ?? '',
      segmentId: rule.segment_id ?? '',
      message: rule.message,
    });
    marketingApi
      .automationRuns(rule.id)
      .then(setRuns)
      .catch(() => setRuns([]));
  };

  const startNew = () => {
    setPreview(null);
    setRuns([]);
    setDraft(emptyDraft());
  };

  const save = async (): Promise<AutomationRule | null> => {
    if (!draft.name.trim()) {
      toast.error(t('automationNameRequired'));
      return null;
    }
    try {
      const saved = await marketingApi.saveAutomationRule({
        id: draft.id,
        name: draft.name.trim(),
        trigger: draft.trigger,
        days: Number(draft.days),
        calendar_event_id: draft.trigger === 'festival' ? draft.calendarEventId || null : null,
        segment_id: draft.segmentId || null,
        message: draft.message,
      });
      setDraft((current) => ({ ...current, id: saved.id }));
      reload();
      return saved;
    } catch (error) {
      showError(error);
      return null;
    }
  };

  const runPreview = async () => {
    const saved = await save();
    if (!saved) return;
    try {
      setPreview(await marketingApi.previewAutomationRule(saved.id));
    } catch (error) {
      showError(error);
    }
  };

  const toggle = async (rule: AutomationRule) => {
    try {
      await marketingApi.enableAutomationRule(rule.id, !rule.enabled);
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const remove = async (id: string) => {
    try {
      await marketingApi.deleteAutomationRule(id);
      if (draft.id === id) startNew();
      reload();
    } catch (error) {
      showError(error);
    }
  };

  const runNow = async () => {
    setBusy(true);
    try {
      const summary = await marketingApi.runAutomations();
      setConfirmRun(false);
      if (summary.status === 'quiet_hours') toast.error(t('quietHoursBlocked'));
      else if (summary.status === 'live_unavailable') toast.error(t('liveUnavailable'));
      else
        toast.success(
          t('automationRunDone', {
            sent: summary.sent + summary.dryRun,
            skipped: summary.skipped,
            failed: summary.failed,
          }),
        );
      if (draft.id)
        marketingApi
          .automationRuns(draft.id)
          .then(setRuns)
          .catch(() => undefined);
    } catch (error) {
      showError(error);
    } finally {
      setBusy(false);
    }
  };

  const festivalName = (event: CalendarEvent) =>
    locale.startsWith('th') ? event.name_th : event.name_en;
  const daysKey = DAYS_KEYS[draft.trigger];
  const counter = smsSegments(draft.message);

  return (
    <div className="grid gap-5 lg:grid-cols-[18rem_1fr]" data-testid="marketing-automation">
      <div className="space-y-2">
        {canManage && (
          <Button type="button" variant="outline" className="w-full" onClick={startNew}>
            {t('newAutomation')}
          </Button>
        )}
        {canSend && (
          <Button
            type="button"
            variant="outline"
            className="w-full"
            onClick={() => setConfirmRun(true)}
          >
            <Play size={15} className="me-1" />
            {t('automationRunNow')}
          </Button>
        )}
        <ul className="divide-y divide-border rounded-lg border border-border">
          {rules.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('noAutomations')}</li>
          )}
          {rules.map((rule) => (
            <li key={rule.id} className="flex items-center gap-2 px-3 py-2">
              <input
                type="checkbox"
                className="h-4 w-4 shrink-0 accent-primary"
                aria-label={t('automationEnabled')}
                checked={!!rule.enabled}
                disabled={!canSend}
                onChange={() => toggle(rule)}
              />
              <button
                type="button"
                className="min-w-0 flex-1 text-start"
                onClick={() => open(rule)}
              >
                <span className="block truncate text-sm font-medium text-foreground">
                  {rule.name}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {tr(TRIGGER_KEYS[rule.trigger])} ·{' '}
                  {rule.enabled ? t('automationOn') : t('automationOff')}
                </span>
              </button>
              {canManage && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('remove')}
                  onClick={() => remove(rule.id)}
                >
                  <Trash2 size={14} />
                </Button>
              )}
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">{t('automationHint')}</p>
      </div>

      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('automationName')}</span>
            <Input
              maxLength={80}
              value={draft.name}
              disabled={!canManage}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('automationTrigger')}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={draft.trigger}
              disabled={!canManage || !!draft.id}
              onChange={(e) => {
                const trigger = e.target.value as AutomationTrigger;
                setDraft({ ...draft, trigger, days: String(AUTOMATION_DEFAULT_DAYS[trigger]) });
              }}
            >
              {AUTOMATION_TRIGGERS.map((trigger) => (
                <option key={trigger} value={trigger}>
                  {tr(TRIGGER_KEYS[trigger])}
                </option>
              ))}
            </select>
          </label>
          {daysKey && (
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">{tr(daysKey)}</span>
              <Input
                type="number"
                min={0}
                max={365}
                value={draft.days}
                disabled={!canManage}
                onChange={(e) => setDraft({ ...draft, days: e.target.value })}
              />
            </label>
          )}
          {draft.trigger === 'festival' && (
            <label className="block text-sm">
              <span className="mb-1 block text-muted-foreground">{t('automationFestival')}</span>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
                value={draft.calendarEventId}
                disabled={!canManage}
                onChange={(e) => setDraft({ ...draft, calendarEventId: e.target.value })}
              >
                <option value="">{t('automationChooseFestival')}</option>
                {festivals.map((event) => (
                  <option key={event.id} value={event.id}>
                    {festivalName(event)}
                  </option>
                ))}
              </select>
              {festivals.length === 0 && (
                <span className="mt-1 block text-xs text-muted-foreground">
                  {t('automationFestivalNeedsCalendar')}
                </span>
              )}
            </label>
          )}
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('campaignSegment')}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={draft.segmentId}
              disabled={!canManage}
              onChange={(e) => setDraft({ ...draft, segmentId: e.target.value })}
            >
              <option value="">{t('automationAllMembers')}</option>
              {segments.map((segment) => (
                <option key={segment.id} value={segment.id}>
                  {segment.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          {tr(`${TRIGGER_KEYS[draft.trigger]}Hint`, { tier: '{tier}', points: '{points}' })}
        </p>
        <label className="block text-sm">
          <span className="mb-1 block text-muted-foreground">{t('campaignMessage')}</span>
          <textarea
            className="min-h-28 w-full rounded-md border border-input bg-background p-2 text-sm"
            maxLength={CAMPAIGN_MESSAGE_MAX}
            value={draft.message}
            disabled={!canManage}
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

        {canManage && (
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
          </div>
        )}

        {preview && (
          <div
            className="space-y-2 rounded-lg border border-border p-4 text-sm"
            data-testid="automation-preview"
          >
            <p className="font-medium text-foreground">
              {t('automationPreviewSummary', {
                eligible: preview.eligible,
                matched: preview.matched,
                handled: preview.alreadyHandled,
              })}
            </p>
            {Object.entries(preview.skipped).map(([reason, count]) => (
              <p key={reason} className="text-muted-foreground">
                {SKIP_KEYS[reason] ? tr(SKIP_KEYS[reason]) : reason}: {count}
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

        {draft.id && (
          <div className="space-y-2">
            <p className="text-sm font-medium text-foreground">{t('automationRuns')}</p>
            <ul
              className="max-h-80 divide-y divide-border overflow-y-auto rounded-lg border border-border"
              data-testid="automation-runs"
            >
              {runs.length === 0 && (
                <li className="px-3 py-2 text-sm text-muted-foreground">{t('automationNoRuns')}</li>
              )}
              {runs.map((run) => (
                <li key={run.id} className="flex justify-between gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 truncate text-foreground">
                    {run.name ?? '—'} {run.phone ? <Ltr>{run.phone}</Ltr> : null}
                  </span>
                  <span className="shrink-0 text-muted-foreground">
                    {tr(RUN_STATUS_KEYS[run.status] ?? 'recipientFailed')}
                    {run.skip_reason && SKIP_KEYS[run.skip_reason]
                      ? ` · ${tr(SKIP_KEYS[run.skip_reason])}`
                      : ''}
                    {` · ${formatDate(run.created_at)} ${formatTime(run.created_at)}`}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      <Dialog open={confirmRun} onOpenChange={setConfirmRun}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('automationRunConfirmTitle')}</DialogTitle>
            <DialogDescription>
              {sendMode === 'mock'
                ? t('automationRunConfirmMock')
                : t('automationRunConfirmDryRun')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirmRun(false)}>
              {t('cancel')}
            </Button>
            <Button type="button" disabled={busy} onClick={runNow}>
              {t('automationRunNow')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { Ltr } from '@/components/layout/Ltr';
import { CONSENT_PURPOSES, type ConsentPurpose, type SegmentRules } from '@shared/marketing';
import { marketingApi, type Segment, type SegmentPreview } from './marketing-api';

interface Draft {
  id?: string;
  name: string;
  tiers: string;
  lastVisitWithinDays: string;
  lastVisitOlderThanDays: string;
  minVisits: string;
  minTotalSpent: string;
  birthdayMonth: string;
  consentPurpose: string;
}

const EMPTY: Draft = {
  name: '',
  tiers: '',
  lastVisitWithinDays: '',
  lastVisitOlderThanDays: '',
  minVisits: '',
  minTotalSpent: '',
  birthdayMonth: '',
  consentPurpose: '',
};

const PURPOSE_KEYS = {
  marketing_sms: 'purposeSms',
  marketing_whatsapp: 'purposeWhatsapp',
  marketing_social_audience: 'purposeSocial',
  profiling: 'purposeProfiling',
} as const;

function toRules(draft: Draft): SegmentRules {
  const rules: SegmentRules = {};
  const int = (value: string) => (value.trim() ? Number(value) : undefined);
  const tiers = draft.tiers
    .split(',')
    .map((code) => code.trim())
    .filter(Boolean);
  if (tiers.length) rules.tiers = tiers;
  if (int(draft.lastVisitWithinDays) !== undefined)
    rules.lastVisitWithinDays = int(draft.lastVisitWithinDays);
  if (int(draft.lastVisitOlderThanDays) !== undefined)
    rules.lastVisitOlderThanDays = int(draft.lastVisitOlderThanDays);
  if (int(draft.minVisits) !== undefined) rules.minVisits = int(draft.minVisits);
  if (int(draft.minTotalSpent) !== undefined) rules.minTotalSpent = int(draft.minTotalSpent);
  if (int(draft.birthdayMonth) !== undefined) rules.birthdayMonth = int(draft.birthdayMonth);
  if (draft.consentPurpose) rules.consentPurpose = draft.consentPurpose as ConsentPurpose;
  return rules;
}

function toDraft(segment: Segment): Draft {
  const r = segment.rules;
  const text = (value?: number) => (value === undefined ? '' : String(value));
  return {
    id: segment.id,
    name: segment.name,
    tiers: (r.tiers ?? []).join(', '),
    lastVisitWithinDays: text(r.lastVisitWithinDays),
    lastVisitOlderThanDays: text(r.lastVisitOlderThanDays),
    minVisits: text(r.minVisits),
    minTotalSpent: text(r.minTotalSpent),
    birthdayMonth: text(r.birthdayMonth),
    consentPurpose: r.consentPurpose ?? '',
  };
}

export function SegmentsPanel({ onOpenMember }: { onOpenMember: (id: string) => void }) {
  const t = useTranslations('marketing');
  const tenant = useAuthStore((s) => s.currentTenant);
  const canManage = tenantCan(tenant, 'marketing.manage');
  const formatCurrency = useFormatCurrency();
  const [segments, setSegments] = useState<Segment[]>([]);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [preview, setPreview] = useState<SegmentPreview | null>(null);

  const reload = useCallback(() => {
    marketingApi
      .segments()
      .then(setSegments)
      .catch(() => toast.error(t('loadFailed')));
  }, [t]);

  useEffect(() => {
    reload();
  }, [reload]);

  const set = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));

  const runPreview = async () => {
    try {
      setPreview(await marketingApi.previewRules(toRules(draft)));
    } catch {
      toast.error(t('rulesInvalid'));
    }
  };

  const save = async () => {
    if (!draft.name.trim()) {
      toast.error(t('nameRequired'));
      return;
    }
    try {
      const saved = await marketingApi.saveSegment({
        id: draft.id,
        name: draft.name.trim(),
        rules: toRules(draft),
      });
      setDraft(toDraft(saved));
      toast.success(t('saved'));
      reload();
    } catch {
      toast.error(t('rulesInvalid'));
    }
  };

  const remove = async (id: string) => {
    try {
      await marketingApi.deleteSegment(id);
      if (draft.id === id) setDraft(EMPTY);
      reload();
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const field = (key: keyof Draft, label: string, inputMode: 'numeric' | 'text' = 'numeric') => (
    <label className="block text-sm">
      <span className="mb-1 block text-muted-foreground">{label}</span>
      <Input
        inputMode={inputMode}
        value={draft[key] ?? ''}
        onChange={(e) => set({ [key]: e.target.value })}
      />
    </label>
  );

  return (
    <div className="grid gap-5 lg:grid-cols-[16rem_1fr]" data-testid="marketing-segments">
      <div className="space-y-2">
        <Button
          type="button"
          variant="outline"
          className="w-full"
          onClick={() => {
            setDraft(EMPTY);
            setPreview(null);
          }}
        >
          {t('newSegment')}
        </Button>
        <ul className="divide-y divide-border rounded-lg border border-border">
          {segments.length === 0 && (
            <li className="px-3 py-2 text-sm text-muted-foreground">{t('noSegments')}</li>
          )}
          {segments.map((segment) => (
            <li key={segment.id} className="flex items-center justify-between gap-2 px-3 py-2">
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-start text-sm text-foreground"
                onClick={() => {
                  setDraft(toDraft(segment));
                  setPreview(null);
                }}
              >
                {segment.name}
              </button>
              {canManage && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t('remove')}
                  onClick={() => remove(segment.id)}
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
          {field('name', t('segmentName'), 'text')}
          {field('tiers', t('ruleTiers'), 'text')}
          {field('lastVisitWithinDays', t('ruleVisitedWithin'))}
          {field('lastVisitOlderThanDays', t('ruleNotVisitedFor'))}
          {field('minVisits', t('ruleMinVisits'))}
          {field('minTotalSpent', t('ruleMinSpent'))}
          {field('birthdayMonth', t('ruleBirthdayMonth'))}
          <label className="block text-sm">
            <span className="mb-1 block text-muted-foreground">{t('ruleConsent')}</span>
            <select
              className="h-9 w-full rounded-md border border-input bg-background px-2 text-sm"
              value={draft.consentPurpose}
              onChange={(e) => set({ consentPurpose: e.target.value })}
            >
              <option value="">{t('ruleAny')}</option>
              {CONSENT_PURPOSES.map((purpose) => (
                <option key={purpose} value={purpose}>
                  {t(PURPOSE_KEYS[purpose])}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={runPreview}>
            {t('preview')}
          </Button>
          {canManage && (
            <Button type="button" onClick={save}>
              {t('save')}
            </Button>
          )}
        </div>
        {preview && (
          <div>
            <p className="mb-2 text-sm font-medium text-foreground">
              {t('matchCount', { count: preview.count })}
            </p>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {preview.members.map((member) => (
                <li key={member.id}>
                  <button
                    type="button"
                    className="flex w-full justify-between gap-3 px-3 py-2 text-start text-sm hover:bg-muted/50"
                    onClick={() => onOpenMember(member.id)}
                  >
                    <span className="min-w-0 truncate text-foreground">
                      {member.name} {member.phone ? <Ltr>{member.phone}</Ltr> : null}
                    </span>
                    <span className="shrink-0 text-muted-foreground">
                      {member.visits} · {formatCurrency(Number(member.total_spent))}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}

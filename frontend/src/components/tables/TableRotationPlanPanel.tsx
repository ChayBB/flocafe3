'use client';

import { useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { formatTableRanges } from '@/lib/table-ranges';

export interface RotationZoneDay {
  key: string;
  name: string;
  table_ids: string[];
  planned_owner: string | null;
  planned_owner_present: boolean;
  effective_owner: string | null;
  coverage: { user_id: string; reason: string } | null;
  status: 'ok' | 'covered' | 'uncovered';
  backup1: string | null;
  backup2: string | null;
  planned_backup1?: string | null;
  planned_backup2?: string | null;
  suggestions: string[];
}

export interface RotationStatus {
  plan: { start_business_date: string | null; zones: { key: string; name: string }[] };
  governs: boolean;
  blocked: boolean;
  issues: { code: string; blocking: boolean; ids: string[] }[];
  today: {
    business_date: string;
    started: boolean;
    day_number: number | null;
    zones: RotationZoneDay[];
  };
  standby: { id: string; present: boolean }[];
  preview: {
    business_date: string;
    day_number: number | null;
    zones: { key: string; owner: string | null; backup1: string | null; backup2: string | null }[];
  }[];
}

const TIER_STYLES = {
  primary: 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200',
  backup1: 'bg-yellow-100 text-yellow-800 dark:bg-yellow-950 dark:text-yellow-200',
  backup2: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
} as const;

function Chip({ tier, label }: { tier: keyof typeof TIER_STYLES; label: string }) {
  return (
    <span
      data-tier={tier}
      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium ${TIER_STYLES[tier]}`}
    >
      {label}
    </span>
  );
}

export default function TableRotationPlanPanel<R>({
  rotation,
  staff,
  tables,
  onRoster,
}: {
  rotation: RotationStatus;
  staff: { id: string; name: string }[];
  tables: { id: string; name: string }[];
  onRoster: (roster: R) => void;
}) {
  const t = useTranslations('tables');
  const [expanded, setExpanded] = useState(true);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [reason, setReason] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const nameOf = (id: string | null) =>
    id ? (staff.find((member) => member.id === id)?.name ?? t('rotationUnknownStaff')) : '—';
  const tableNames = (ids: string[]) =>
    formatTableRanges(ids.map((id) => tables.find((table) => table.id === id)?.name ?? id));
  const zoneName = (key: string) =>
    rotation.plan.zones.find((zone) => zone.key === key)?.name ?? key;

  const saveCover = async (zoneKey: string, userId: string | null) => {
    setSaving(zoneKey);
    try {
      const { data } = await api.put<R>('/tables/rotation-coverage', {
        zone_key: zoneKey,
        user_id: userId,
        reason: reason[zoneKey] ?? '',
      });
      onRoster(data);
      toast.success(userId ? t('rotationCoverSaved') : t('rotationCoverCleared'));
    } catch {
      toast.error(t('rotationCoverFailed'));
    } finally {
      setSaving(null);
    }
  };

  const issueText = (issue: RotationStatus['issues'][number]) => {
    const people = issue.ids.map((id) => nameOf(id)).join(', ');
    switch (issue.code) {
      case 'PLAN_MEMBER_INACTIVE':
        return t('rotationIssueMemberInactive', { names: people });
      case 'PLAN_STANDBY_INACTIVE':
        return t('rotationIssueStandbyInactive', { names: people });
      case 'PLAN_TABLE_INACTIVE':
        return t('rotationIssueTableInactive', { tables: issue.ids.join(', ') });
      case 'PLAN_TABLE_UNZONED':
        return t('rotationIssueTableUnzoned', { tables: tableNames(issue.ids) });
      case 'PLAN_NO_START_DATE':
        return t('rotationIssueNoStartDate');
      default:
        return t('rotationIssueMismatch');
    }
  };

  const { today } = rotation;
  const uncovered = today.zones.filter((zone) => zone.status === 'uncovered');

  return (
    <section className="mb-6 rounded-xl border border-border p-4" data-testid="table-rotation-plan">
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center justify-between gap-3 text-start"
        aria-expanded={expanded}
      >
        <div>
          <h3 className="text-sm font-semibold text-foreground">{t('rotationPlanTitle')}</h3>
          <p className="text-xs text-muted-foreground" data-testid="table-rotation-summary">
            {today.started
              ? t('rotationPlanDay', { day: today.day_number ?? 0, total: today.zones.length })
              : t('rotationPlanNotStarted', { date: rotation.plan.start_business_date ?? '—' })}
            {!rotation.governs && ` · ${t('rotationPlanOff')}`}
          </p>
        </div>
        {expanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
      </button>

      {expanded && (
        <div className="mt-4 space-y-4">
          {rotation.issues.length + uncovered.length > 0 && (
            <ul className="space-y-1" data-testid="table-rotation-alerts">
              {rotation.issues.map((issue) => (
                <li
                  key={issue.code}
                  className={`flex items-start gap-2 rounded-lg px-3 py-2 text-xs ${issue.blocking ? 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-200' : 'bg-amber-50 text-amber-800 dark:bg-amber-950 dark:text-amber-200'}`}
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>
                    {issueText(issue)}
                    {issue.blocking && ` ${t('rotationIssueBlocking')}`}
                  </span>
                </li>
              ))}
              {uncovered.map((zone) => (
                <li
                  key={`uncovered-${zone.key}`}
                  className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200"
                >
                  <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                  <span>
                    {t('rotationZoneUncovered', {
                      zone: zone.name,
                      name: nameOf(zone.planned_owner),
                    })}
                  </span>
                </li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
            <Chip tier="primary" label={t('rotationPrimary')} />
            <Chip tier="backup1" label={t('rotationBackup1')} />
            <Chip tier="backup2" label={t('rotationBackup2')} />
          </div>

          <ul className="space-y-3">
            {today.zones.map((zone) => {
              const selected = choice[zone.key] ?? zone.suggestions[0] ?? '';
              return (
                <li
                  key={zone.key}
                  className="rounded-lg border border-border p-3"
                  data-testid={`rotation-zone-${zone.key}`}
                  data-status={zone.status}
                >
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="text-sm font-semibold text-foreground">{zone.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {t('rotationZoneTables', { count: zone.table_ids.length })} ·{' '}
                      {tableNames(zone.table_ids)}
                    </span>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Chip
                      tier="primary"
                      label={
                        zone.effective_owner ? nameOf(zone.effective_owner) : t('rotationNobody')
                      }
                    />
                    {zone.backup1 && <Chip tier="backup1" label={nameOf(zone.backup1)} />}
                    {zone.backup2 && <Chip tier="backup2" label={nameOf(zone.backup2)} />}
                  </div>
                  {(zone.planned_backup1 !== undefined || zone.planned_backup2 !== undefined) &&
                    (zone.planned_backup1 !== zone.backup1 ||
                      zone.planned_backup2 !== zone.backup2) && (
                      <p
                        className="mt-1 text-xs text-muted-foreground"
                        data-testid="rotation-planned-backups"
                      >
                        {t('rotationPlannedBackups', {
                          backup1: zone.planned_backup1
                            ? nameOf(zone.planned_backup1)
                            : t('rotationNobody'),
                          backup2: zone.planned_backup2
                            ? nameOf(zone.planned_backup2)
                            : t('rotationNobody'),
                        })}
                      </p>
                    )}
                  {zone.status !== 'ok' && (
                    <p className="mt-2 text-xs text-muted-foreground">
                      {t('rotationPlannedAbsent', { name: nameOf(zone.planned_owner) })}
                      {zone.coverage?.reason ? ` · ${zone.coverage.reason}` : ''}
                    </p>
                  )}
                  {zone.status === 'uncovered' && zone.suggestions.length > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <select
                        aria-label={t('rotationCoverWho')}
                        value={selected}
                        onChange={(event) =>
                          setChoice({ ...choice, [zone.key]: event.target.value })
                        }
                        className="rounded-lg border border-border bg-background px-2 py-1 text-sm"
                      >
                        {zone.suggestions.map((id) => (
                          <option key={id} value={id}>
                            {nameOf(id)}
                            {rotation.standby.some((entry) => entry.id === id)
                              ? ` (${t('rotationStandby')})`
                              : ''}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        maxLength={200}
                        placeholder={t('rotationCoverReason')}
                        value={reason[zone.key] ?? ''}
                        onChange={(event) =>
                          setReason({ ...reason, [zone.key]: event.target.value })
                        }
                        className="min-w-0 flex-1 rounded-lg border border-border bg-background px-2 py-1 text-sm"
                      />
                      <Button
                        size="sm"
                        disabled={!selected || saving === zone.key}
                        onClick={() => saveCover(zone.key, selected)}
                      >
                        {t('rotationCoverConfirm')}
                      </Button>
                    </div>
                  )}
                  {zone.status === 'covered' && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-2"
                      disabled={saving === zone.key}
                      onClick={() => saveCover(zone.key, null)}
                    >
                      {t('rotationCoverClear')}
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>

          {rotation.standby.length > 0 && (
            <div className="text-xs text-muted-foreground" data-testid="table-rotation-standby">
              <span className="font-medium text-foreground">{t('rotationStandby')}: </span>
              {rotation.standby
                .map(
                  (entry) =>
                    `${nameOf(entry.id)}${entry.present ? '' : ` (${t('rotationAbsent')})`}`,
                )
                .join(', ')}
              <span> · {t('rotationStandbyHint')}</span>
            </div>
          )}

          <div>
            <button
              type="button"
              onClick={() => setPreviewOpen((value) => !value)}
              className="flex items-center gap-1 text-xs font-medium text-foreground"
              aria-expanded={previewOpen}
            >
              {previewOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              {t('rotationPreviewTitle', { days: rotation.preview.length })}
            </button>
            {previewOpen && (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs" data-testid="table-rotation-preview">
                  <thead>
                    <tr className="text-muted-foreground">
                      <th className="px-2 py-1 text-start">{t('rotationPreviewDate')}</th>
                      {rotation.plan.zones.map((zone) => (
                        <th key={zone.key} className="px-2 py-1 text-start">
                          {zoneName(zone.key)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rotation.preview.map((day) => (
                      <tr key={day.business_date} className="border-t border-border">
                        <td className="px-2 py-1 whitespace-nowrap">
                          {day.business_date}
                          {day.day_number !== null &&
                            ` · ${t('rotationPreviewDay', { day: day.day_number })}`}
                        </td>
                        {day.zones.map((zone) => (
                          <td key={zone.key} className="px-2 py-1">
                            <span className="font-medium text-green-700 dark:text-green-300">
                              {nameOf(zone.owner)}
                            </span>
                            <span className="text-muted-foreground">
                              {' '}
                              ({nameOf(zone.backup1)}, {nameOf(zone.backup2)})
                            </span>
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { formatTableRanges, resolveTableRange } from '@/lib/table-ranges';

type RezoneTable = {
  id: string;
  name: string;
  floor: string | null;
  owner_user_id?: string | null;
  backup_user_id?: string | null;
};

/** The tables among the declared unused numbers ("26, 12-13"); numbers with no table are simply nothing to leave out. */
export function resolveSkippedTables(skip: string, tables: RezoneTable[]) {
  const labelled = tables.map((table) => ({ ...table, label: table.name }));
  const tokens = skip.split(/[,\s]+/).filter(Boolean);
  const found = tokens.map((token) => {
    const exact = resolveTableRange({ from: token, to: '' }, labelled);
    if (exact.length) return exact;
    const [from, to = ''] = token.split(/(?<=\S)-(?=\S)/);
    return resolveTableRange({ from, to }, labelled);
  });
  const ids = new Set(found.flat().map((table) => table.id));
  return {
    ids,
    names: formatTableRanges(
      [...tables]
        .sort(byName)
        .filter((table) => ids.has(table.id))
        .map((table) => table.name),
    ),
  };
}

const byName = (a: RezoneTable, b: RezoneTable) =>
  a.name.localeCompare(b.name, undefined, { numeric: true });
const zoneName = (list: RezoneTable[]) =>
  [...new Set([list[0].name, list[list.length - 1].name])].join('-');

const staffOf = (list: RezoneTable[], key: 'owner_user_id' | 'backup_user_id') => [
  ...new Set(list.map((table) => table[key]).filter((id): id is string => Boolean(id))),
];

const field =
  'w-24 rounded-lg border border-border bg-background px-2 py-1 text-sm aria-[invalid=true]:border-red-500';

/** Splits the tables into one run of neighbouring tables per staff member and renames the floor-plan zones to match. */
export default function TableRezone({
  tables,
  skip,
  defaultStaff,
  staffNames,
  onRezoned,
}: {
  tables: RezoneTable[];
  skip: string;
  staffNames?: Map<string, string>;
  defaultStaff: number;
  onRezoned: () => void;
}) {
  const t = useTranslations('tables');
  const all = [...tables].sort(byName);
  const [staff, setStaff] = useState(String(Math.max(1, defaultStaff)));
  const [perStaff, setPerStaff] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [edited, setEdited] = useState(false);
  // A new attendance count refills the staff field; any count change makes re-zoning available.
  const [countsSeen, setCountsSeen] = useState({ staff: defaultStaff, tables: tables.length });
  if (countsSeen.staff !== defaultStaff || countsSeen.tables !== tables.length) {
    if (countsSeen.staff !== defaultStaff) {
      setStaff(String(Math.max(1, defaultStaff)));
      setPerStaff('');
    }
    setCountsSeen({ staff: defaultStaff, tables: tables.length });
    setConfirming(false);
    setEdited(true);
  }

  // Tables marked as not in use stay out of the split and are closed when the new zones are saved.
  const { ids: skipped, names: skippedNames } = resolveSkippedTables(skip, all);
  const sorted = all.filter((table) => !skipped.has(table.id));
  const staffNumber = Number(staff);
  const staffValid = Number.isInteger(staffNumber) && staffNumber >= 1;
  const staffMismatch = staffValid && staffNumber !== defaultStaff;
  const suggested = staffValid ? Math.max(1, Math.ceil(sorted.length / staffNumber)) : 0;
  const perNumber = perStaff.trim() === '' ? suggested : Number(perStaff);
  const perValid = Number.isInteger(perNumber) && perNumber >= 1;
  const proposed: RezoneTable[][] = [];
  if (staffValid && perValid) {
    for (let i = 0; i < sorted.length; i += perNumber)
      proposed.push(sorted.slice(i, i + perNumber));
  }
  const current = [
    ...all
      .reduce((map, table) => {
        const zone = table.floor?.trim() ?? '';
        return map.set(zone, [...(map.get(zone) ?? []), table]);
      }, new Map<string, RezoneTable[]>())
      .entries(),
  ];
  const unchanged = proposed.every((list) =>
    list.every((table) => (table.floor?.trim() ?? '') === zoneName(list)),
  );

  const apply = async () => {
    setSaving(true);
    try {
      const { data } = await api.put<{ busy_tables?: string[] }>('/tables/zones', {
        zones: proposed.map((list) => ({
          name: zoneName(list),
          table_ids: list.map((table) => table.id),
        })),
        close_table_ids: [...skipped],
      });
      toast.success(t('rezoneDone'));
      setEdited(false);
      if (data.busy_tables?.length) {
        toast(t('rezoneBusyKeptOpen', { tables: data.busy_tables.join(', ') }));
      }
      setConfirming(false);
      onRezoned();
    } catch {
      toast.error(t('rezoneFailed'));
    } finally {
      setSaving(false);
    }
  };

  const chip = (label: string, count: number, testId: string) => (
    <span
      key={label}
      data-testid={testId}
      className="inline-flex items-center justify-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs font-medium text-foreground"
    >
      {label}
      <span className="text-muted-foreground">{t('rezoneTableCount', { count })}</span>
    </span>
  );

  return (
    <div className="mt-4 rounded-xl border border-border p-4" data-testid="table-rezone">
      <p className="text-sm font-semibold text-foreground">{t('rezoneTitle')}</p>
      <div className="mt-3 flex flex-wrap gap-4">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t('rezoneStaff')}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={staff}
            onChange={(event) => {
              setStaff(event.target.value);
              setPerStaff('');
              setConfirming(false);
              setEdited(true);
            }}
            aria-invalid={!staffValid}
            data-testid="table-rezone-staff"
            className={field}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t('rezonePerStaff')}
          <input
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            value={perStaff}
            placeholder={suggested ? String(suggested) : undefined}
            onChange={(event) => {
              setPerStaff(event.target.value);
              setConfirming(false);
              setEdited(true);
            }}
            aria-invalid={!perValid}
            data-testid="table-rezone-per-staff"
            className={field}
          />
        </label>
      </div>

      {staffMismatch && (
        <p
          role="alert"
          data-testid="table-rezone-staff-mismatch"
          className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200"
        >
          {staffNumber < defaultStaff
            ? t('rezoneStaffTooMany', {
                typed: staffNumber,
                picked: defaultStaff,
              })
            : t('rezoneStaffTooFew', {
                typed: staffNumber,
                picked: defaultStaff,
              })}
        </p>
      )}

      <p className="mt-4 mb-2 text-xs font-semibold text-muted-foreground">{t('rezoneCurrent')}</p>
      <div className="flex flex-wrap gap-2">
        {current.map(([zone, list]) =>
          chip(zone || t('rezoneNoZone'), list.length, 'table-rezone-current'),
        )}
      </div>

      <p className="mt-4 mb-2 text-xs font-semibold text-muted-foreground">{t('rezoneProposed')}</p>
      <div className="flex flex-wrap gap-2">
        {proposed.map((list) => {
          const names = (key: 'owner_user_id' | 'backup_user_id') =>
            staffOf(list, key)
              .map((id) => staffNames?.get(id))
              .filter(Boolean)
              .join(', ');
          const owners = names('owner_user_id');
          const backups = names('backup_user_id');
          return (
            <div key={zoneName(list)} className="flex flex-col items-stretch gap-1">
              {chip(zoneName(list), list.length, 'table-rezone-proposed')}
              {owners && (
                <span
                  data-testid="table-rezone-proposed-owner"
                  className="max-w-40 truncate rounded-full border border-green-600 bg-[#EEF8F1] px-3 py-0.5 text-center text-xs font-semibold text-green-800 dark:border-green-500 dark:bg-green-950/40 dark:text-green-300"
                >
                  {owners}
                </span>
              )}
              {backups && (
                <span
                  data-testid="table-rezone-proposed-backup"
                  className="max-w-40 truncate rounded-full border border-brand/40 bg-brand-light px-3 py-0.5 text-center text-xs font-medium text-foreground"
                >
                  {backups}
                </span>
              )}
            </div>
          );
        })}
      </div>

      {confirming && (
        <p
          className="mt-3 rounded-lg bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200"
          data-testid="table-rezone-confirm"
        >
          {t('rezoneConfirm', { count: proposed.length })}
          {skipped.size > 0 && (
            <>
              <br />
              {t('rezoneConfirmClose', { tables: skippedNames })}
            </>
          )}
        </p>
      )}
      <div className="mt-3 flex gap-2">
        {confirming && (
          <Button type="button" variant="outline" onClick={() => setConfirming(false)}>
            {t('cancel')}
          </Button>
        )}
        <Button
          type="button"
          data-testid="table-rezone-apply"
          disabled={saving || proposed.length === 0 || (unchanged && skipped.size === 0 && !edited)}
          onClick={() => (confirming ? void apply() : setConfirming(true))}
        >
          {confirming ? t('rezoneConfirmButton') : t('rezoneApply')}
        </Button>
      </div>
    </div>
  );
}

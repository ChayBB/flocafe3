'use client';

import { X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { tableNamesForZone } from '@/lib/table-ranges';

export const DEFAULT_TABLE_SEATS = '4';

/** Tables "from" to "to" (e.g. 1 and 10), or just "from" when "to" is blank; null when invalid. */
export function generateTableNames(from: string, to: string): string[] | null {
  const start = from.trim();
  const end = to.trim();
  if (!start) return null;
  if (!end || end === start) return [start];
  return tableNamesForZone(`${start}-${end}`);
}

/** Adds the generated tables to the list, keeping order and skipping names already listed. */
export function addTableNames(
  names: string[],
  capacities: Record<string, string>,
  added: string[],
): { names: string[]; capacities: Record<string, string> } {
  const seen = new Set(names.map((name) => name.toLowerCase()));
  const fresh = added.filter((name) => !seen.has(name.toLowerCase()));
  return {
    names: [...names, ...fresh],
    capacities: {
      ...capacities,
      ...Object.fromEntries(fresh.map((name) => [name, DEFAULT_TABLE_SEATS])),
    },
  };
}

/** Builds the tables of a new zone: type a from/to range, add it, then set each table's seats. */
export function FloorTableBuilder({
  idPrefix,
  from,
  to,
  onFromChange,
  onToChange,
  names,
  capacities,
  onChange,
  existingZone,
}: {
  idPrefix: string;
  from: string;
  to: string;
  onFromChange: (value: string) => void;
  onToChange: (value: string) => void;
  names: string[];
  capacities: Record<string, string>;
  onChange: (next: { names: string[]; capacities: Record<string, string> }) => void;
  existingZone: (name: string) => string | undefined;
}) {
  const t = useTranslations('tables');
  const generated = generateTableNames(from, to);
  const field =
    'w-full px-3 py-2 border border-border bg-card rounded-lg outline-none focus:ring-2 focus:ring-brand';

  const add = () => {
    if (!generated) return;
    onChange(addTableNames(names, capacities, generated));
    onFromChange('');
    onToChange('');
  };

  return (
    <div className="space-y-3" data-testid={`${idPrefix}-floor-builder`}>
      <div>
        <label
          htmlFor={`${idPrefix}-floor-from`}
          className="block text-sm font-medium text-foreground mb-1"
        >
          {t('floorTablesLabel')}
        </label>
        <div className="flex items-center gap-2">
          <input
            id={`${idPrefix}-floor-from`}
            type="text"
            value={from}
            aria-label={t('floorTableFrom')}
            placeholder={t('floorTableFrom')}
            onChange={(e) => onFromChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            className={`${field} min-w-0`}
          />
          <span className="text-muted-foreground">–</span>
          <input
            id={`${idPrefix}-floor-to`}
            type="text"
            inputMode="numeric"
            value={to}
            aria-label={t('floorTableTo')}
            placeholder={t('floorTableTo')}
            onChange={(e) => onToChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                add();
              }
            }}
            className={`${field} min-w-0`}
          />
          <Button
            type="button"
            variant="outline"
            className="shrink-0"
            onClick={add}
            disabled={!generated}
            data-testid={`${idPrefix}-floor-add-tables`}
          >
            {t('createTable')}
          </Button>
        </div>
      </div>
      {names.length > 0 && (
        <div className="space-y-2" data-testid={`${idPrefix}-floor-range`}>
          <p className="text-xs text-muted-foreground">
            {t('floorRangeHint', { count: names.length })}
          </p>
          <div className="max-h-56 space-y-2 overflow-y-auto pe-1">
            <div className="grid grid-cols-[1fr_1fr_auto] gap-3 text-xs font-medium text-muted-foreground">
              <span>{t('tableName')}</span>
              <span>{t('capacity')}</span>
              <span className="w-8" />
            </div>
            {names.map((name) => {
              const zone = existingZone(name);
              return (
                <div key={name} className="grid grid-cols-[1fr_1fr_auto] items-center gap-3">
                  <div
                    data-testid={`${idPrefix}-floor-range-row-${name}`}
                    data-exists={zone ? 'true' : undefined}
                    className={`flex min-w-0 flex-col justify-center rounded-lg border px-3 py-2 text-sm font-medium ${
                      zone
                        ? 'border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-300'
                        : 'border-border bg-muted/40'
                    }`}
                  >
                    {name}
                    {zone && (
                      <span className="truncate text-[11px] font-normal">
                        {t('floorFormTableExistsShort', { zone })}
                      </span>
                    )}
                  </div>
                  <input
                    type="number"
                    min="1"
                    inputMode="numeric"
                    aria-label={`${t('capacity')} ${name}`}
                    value={capacities[name] ?? ''}
                    onChange={(e) =>
                      onChange({ names, capacities: { ...capacities, [name]: e.target.value } })
                    }
                    className={field}
                  />
                  <button
                    type="button"
                    aria-label={`${t('floorTableRemove')} ${name}`}
                    onClick={() =>
                      onChange({ names: names.filter((item) => item !== name), capacities })
                    }
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-red-600"
                  >
                    <X size={14} />
                  </button>
                </div>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('capacityBlankHint')}</p>
        </div>
      )}
    </div>
  );
}

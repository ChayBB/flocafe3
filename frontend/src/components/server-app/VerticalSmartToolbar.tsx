'use client';

import type { ReactNode } from 'react';
import { ChevronDown, ChevronUp, Search, Zap } from 'lucide-react';
import { useTranslations } from 'use-intl';

export type StaffOrderingViewMode = 'category' | 'table-selector' | 'smart-search' | 'quick-menu';

export type TableToolbarTone = 'available' | 'serving' | 'awaiting' | 'confirm' | 'cleaning';

const TONE_DOT: Record<TableToolbarTone, string> = {
  available: 'bg-green-600',
  serving: 'bg-sky-600',
  awaiting: 'bg-amber-500',
  confirm: 'bg-red-600',
  cleaning: 'bg-yellow-500',
};

const TONE_TEXT: Record<TableToolbarTone, string> = {
  available: 'text-green-700 dark:text-green-400',
  serving: 'text-sky-700 dark:text-sky-300',
  awaiting: 'text-amber-700 dark:text-amber-300',
  confirm: 'text-red-700 dark:text-red-400',
  cleaning: 'text-yellow-700 dark:text-yellow-300',
};

function ToolButton({
  testId,
  active,
  disabled,
  onClick,
  icon,
  label,
}: {
  testId: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: ReactNode;
  label: string;
}) {
  return (
    <button
      type="button"
      data-testid={testId}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`flex min-h-[52px] w-full flex-col items-center justify-center gap-0.5 rounded-xl border-2 px-1 py-1 text-center text-[0.8125rem] font-semibold leading-tight transition-colors touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 ${
        active
          ? 'border-orange-600 bg-orange-600 text-white dark:border-orange-500 dark:bg-orange-500'
          : 'border-border bg-card text-foreground hover:bg-muted/60'
      }`}
    >
      <span className={active ? 'text-white' : 'text-orange-600 dark:text-orange-400'}>{icon}</span>
      <span className="line-clamp-2 break-words">{label}</span>
    </button>
  );
}

/** The vertical menu's fixed tools: table, search and quick menu, each opening a panel beside it. */
export function VerticalSmartToolbar({
  mode,
  onMode,
  showTable,
  showSearch,
  showQuickMenu,
  tableName,
  tableStatus,
  tableTone,
  disabled,
}: {
  mode: StaffOrderingViewMode;
  onMode: (mode: StaffOrderingViewMode) => void;
  showTable: boolean;
  showSearch: boolean;
  showQuickMenu: boolean;
  tableName: string | null;
  tableStatus: string | null;
  tableTone: TableToolbarTone | null;
  disabled?: boolean;
}) {
  const t = useTranslations('serverApp');
  const toggle = (next: StaffOrderingViewMode) => onMode(mode === next ? 'category' : next);
  if (!showTable && !showSearch && !showQuickMenu) return null;
  const tableOpen = mode === 'table-selector';
  return (
    <div
      data-testid="vertical-smart-toolbar"
      className="mb-2 flex flex-col gap-1.5 border-b border-border pb-2"
    >
      {showTable && (
        <button
          type="button"
          data-testid="toolbar-table-button"
          aria-pressed={tableOpen}
          disabled={disabled}
          onClick={() => toggle('table-selector')}
          className={`flex min-h-[68px] w-full flex-col items-center justify-center gap-0.5 rounded-xl border-2 border-orange-600 px-1 py-1.5 text-center leading-tight touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand disabled:opacity-50 dark:border-orange-500 ${
            tableOpen ? 'bg-orange-100 dark:bg-orange-900/50' : 'bg-orange-50 dark:bg-orange-950/40'
          }`}
        >
          <span className="text-[0.6875rem] font-medium text-orange-800 dark:text-orange-300">
            {t('currentTable')}
          </span>
          <span
            data-testid="toolbar-table-name"
            className="line-clamp-2 break-all text-[2.34375rem] font-bold leading-none text-orange-700 dark:text-orange-300"
          >
            {tableName ?? '-'}
          </span>
          {tableStatus && tableTone && (
            <span
              data-testid="toolbar-table-status"
              data-table-tone={tableTone}
              className={`flex items-center gap-1 text-[0.6875rem] font-medium ${TONE_TEXT[tableTone]}`}
            >
              <span
                aria-hidden="true"
                className={`size-2 shrink-0 rounded-full ${TONE_DOT[tableTone]}`}
              />
              <span className="line-clamp-1">{tableStatus}</span>
            </span>
          )}
          <span className="flex items-center gap-0.5 text-[0.6875rem] font-semibold text-foreground">
            {t('selectTable')}
            {tableOpen ? (
              <ChevronUp size={12} aria-hidden="true" className="text-orange-600" />
            ) : (
              <ChevronDown size={12} aria-hidden="true" className="text-orange-600" />
            )}
          </span>
        </button>
      )}
      {showSearch && (
        <ToolButton
          testId="toolbar-search-button"
          active={mode === 'smart-search'}
          onClick={() => toggle('smart-search')}
          icon={<Search size={20} aria-hidden="true" />}
          label={t('toolbarSearch')}
        />
      )}
      {showQuickMenu && (
        <ToolButton
          testId="toolbar-quick-menu-button"
          active={mode === 'quick-menu'}
          onClick={() => toggle('quick-menu')}
          icon={<Zap size={20} aria-hidden="true" />}
          label={t('toolbarQuickMenu')}
        />
      )}
    </div>
  );
}

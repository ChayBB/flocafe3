'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { Toggle } from '@/components/settings/Toggle';
import {
  DEFAULT_STAFF_ORDERING_PREFS,
  effectiveMenuLayout,
  type StaffMenuLayout,
  type StaffOrderingFeatures,
  type StaffOrderingPrefs,
} from '@shared/staff-ordering';

function LayoutPreview({ layout }: { layout: StaffMenuLayout }) {
  const tile = 'rounded-sm bg-muted-foreground/25';
  return (
    <span
      aria-hidden="true"
      className="mb-2 flex h-16 w-full gap-1 rounded-lg border border-border bg-background p-1.5"
    >
      {layout === 'vertical' && (
        <span className="flex w-1/4 flex-col gap-1">
          <span className="h-2.5 rounded-sm bg-orange-500" />
          <span className={`h-2.5 ${tile}`} />
          <span className={`h-2.5 ${tile}`} />
          <span className={`h-2.5 ${tile}`} />
        </span>
      )}
      <span className="flex flex-1 flex-col gap-1">
        {layout === 'standard' && (
          <span className="flex gap-1">
            <span className="h-2 w-6 rounded-sm bg-orange-500" />
            <span className={`h-2 w-6 ${tile}`} />
            <span className={`h-2 w-6 ${tile}`} />
          </span>
        )}
        <span className="grid flex-1 grid-cols-2 gap-1">
          <span className={tile} />
          <span className={tile} />
          <span className={tile} />
          <span className={tile} />
        </span>
      </span>
    </span>
  );
}

/** Profile → Preferences: how this staff member's ordering screen looks on this device. */
export function OrderingLayoutSettings({
  prefs,
  features,
  onSave,
  cardClassName,
}: {
  prefs: StaffOrderingPrefs;
  features: StaffOrderingFeatures;
  onSave: (prefs: StaffOrderingPrefs) => void;
  cardClassName: string;
}) {
  const t = useTranslations('staffProfile');
  const [draft, setDraft] = useState(prefs);
  const shownLayout = effectiveMenuLayout(features, draft);
  const dirty = JSON.stringify(draft) !== JSON.stringify(prefs);
  const toggles = [
    ['showQuickMenu', t('orderingShowQuickMenu')],
    ['showPinned', t('orderingShowPinned')],
    ['showFrequent', t('orderingShowFrequent')],
    ['showRecent', t('orderingShowRecent')],
  ] as const;
  const toolbarToggles = [
    ['toolbarTable', t('orderingToolbarTable')],
    ['toolbarSearch', t('orderingToolbarSearch')],
    ['toolbarQuickMenu', t('orderingToolbarQuickMenu')],
    ['compactHeader', t('orderingCompactHeader')],
  ] as const;
  return (
    <section data-testid="ordering-layout-settings" className={`space-y-4 ${cardClassName}`}>
      <h2 className="text-lg font-bold">{t('orderingLayout')}</h2>
      {features.verticalLayout && (
        <div role="radiogroup" aria-label={t('orderingLayout')} className="grid grid-cols-2 gap-2">
          {(['standard', 'vertical'] as const).map((layout) => (
            <button
              key={layout}
              type="button"
              role="radio"
              aria-checked={shownLayout === layout}
              data-testid={`ordering-layout-${layout}`}
              onClick={() => setDraft({ ...draft, menuLayout: layout })}
              className={`rounded-xl border-2 p-2 text-start ${
                shownLayout === layout
                  ? 'border-orange-600 bg-orange-50 dark:border-orange-400 dark:bg-orange-950/40'
                  : 'border-border bg-background'
              }`}
            >
              <LayoutPreview layout={layout} />
              <span className="block font-semibold">
                {t(layout === 'standard' ? 'orderingLayoutStandard' : 'orderingLayoutVertical')}
              </span>
              <span className="block text-sm text-muted-foreground">
                {t(
                  layout === 'standard'
                    ? 'orderingLayoutStandardHint'
                    : 'orderingLayoutVerticalHint',
                )}
              </span>
            </button>
          ))}
        </div>
      )}
      <ul className="divide-y divide-border">
        {toggles.map(([field, label]) => (
          <li key={field} className="flex min-h-12 items-center justify-between gap-3">
            <span>{label}</span>
            <Toggle
              value={draft[field]}
              label={label}
              dataTestId={`ordering-${field}`}
              disabled={field !== 'showQuickMenu' && !draft.showQuickMenu}
              onChange={(value) => setDraft({ ...draft, [field]: value })}
            />
          </li>
        ))}
      </ul>
      {features.verticalLayout && features.verticalSmartToolbar && shownLayout === 'vertical' && (
        <div data-testid="ordering-toolbar-settings">
          <h3 className="mb-1 font-semibold">{t('orderingToolbarTitle')}</h3>
          <ul className="divide-y divide-border">
            {toolbarToggles.map(([field, label]) => (
              <li key={field} className="flex min-h-12 items-center justify-between gap-3">
                <span>{label}</span>
                <Toggle
                  value={draft[field]}
                  label={label}
                  dataTestId={`ordering-${field}`}
                  onChange={(value) => setDraft({ ...draft, [field]: value })}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        <button
          type="button"
          data-testid="ordering-layout-reset"
          onClick={() => setDraft(DEFAULT_STAFF_ORDERING_PREFS)}
          className="min-h-12 rounded-xl border border-border bg-background px-2 text-sm font-semibold"
        >
          {t('orderingReset')}
        </button>
        <button
          type="button"
          data-testid="ordering-layout-cancel"
          disabled={!dirty}
          onClick={() => setDraft(prefs)}
          className="min-h-12 rounded-xl border border-border bg-background px-2 text-sm font-semibold disabled:opacity-40"
        >
          {t('orderingCancel')}
        </button>
        <button
          type="button"
          data-testid="ordering-layout-save"
          disabled={!dirty}
          onClick={() => onSave(draft)}
          className="min-h-12 rounded-xl bg-orange-600 px-2 text-sm font-bold text-white disabled:opacity-40 dark:bg-orange-500"
        >
          {t('orderingSave')}
        </button>
      </div>
    </section>
  );
}

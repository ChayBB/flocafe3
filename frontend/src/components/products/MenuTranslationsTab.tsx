'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Download, X } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { canonicalMenuLocale } from '@shared/menu-translations';

type Entity = 'category' | 'product' | 'variant' | 'modifier_group' | 'modifier_option';
type Field = 'name' | 'description' | 'variant_group_name';
type Text = Partial<Record<Field, string | null>>;

interface Row {
  id: string;
  parent_id: string | null;
  source: Text;
  translation: (Text & { status: 'draft' | 'published'; stale: boolean }) | null;
}

interface Draft {
  name: string;
  description: string;
  variant_group_name: string;
  published: boolean;
}

const ENTITY_FIELDS: Record<Entity, Field[]> = {
  category: ['name', 'description'],
  product: ['name', 'description', 'variant_group_name'],
  variant: ['name'],
  modifier_group: ['name', 'description'],
  modifier_option: ['name'],
};
const ENTITIES = Object.keys(ENTITY_FIELDS) as Entity[];
const SECTION_LABELS = {
  category: 'translationsSection_category',
  product: 'translationsSection_product',
  variant: 'translationsSection_variant',
  modifier_group: 'translationsSection_modifier_group',
  modifier_option: 'translationsSection_modifier_option',
} as const;
const SUGGESTED_LOCALES = [
  'en',
  'zh-Hans',
  'zh-Hant',
  'ms',
  'ja',
  'ko',
  'vi',
  'my',
  'lo',
  'km',
  'ru',
  'fr',
  'de',
];
const INPUT =
  'w-full px-2 py-1.5 text-sm border border-gray-300 dark:border-border rounded-lg bg-background focus:ring-2 focus:ring-brand outline-none';

type Filter = 'all' | 'missing' | 'review';

function draftOf(row: Row): Draft {
  return {
    name: row.translation?.name ?? '',
    description: row.translation?.description ?? '',
    variant_group_name: row.translation?.variant_group_name ?? '',
    published: row.translation ? row.translation.status === 'published' : true,
  };
}

function sameDraft(left: Draft, right: Draft) {
  return (
    left.name === right.name &&
    left.description === right.description &&
    left.variant_group_name === right.variant_group_name &&
    left.published === right.published
  );
}

function TranslationRow({
  entity,
  row,
  draft,
  enabled,
  onSave,
  onEdit,
  dirty,
  state,
  hasVariants = false,
}: {
  entity: Entity;
  row: Row;
  draft: Draft;
  enabled: boolean;
  onSave: (draft: Draft) => Promise<boolean>;
  onEdit: (patch: Partial<Draft>) => void;
  dirty: boolean;
  state: { label: string; tone: string };
  hasVariants?: boolean;
}) {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  const fields = ENTITY_FIELDS[entity];
  const rowKey = `${entity}:${row.id}`;
  const [saving, setSaving] = useState(false);
  const latest = useRef(draft);
  const saved = useRef(draftOf(row));
  const persist = useRef(onSave);
  const active = useRef(false);
  const composing = useRef(false);
  const pending = useRef<Promise<void> | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushRef = useRef<(force?: boolean) => Promise<void>>(async () => {});

  const flush = (force = false): Promise<void> => {
    if (timer.current) clearTimeout(timer.current);
    if (!enabled || composing.current) return Promise.resolve();
    if (pending.current) return pending.current;
    const snapshot = latest.current;
    if (!force && sameDraft(snapshot, saved.current)) return Promise.resolve();
    if (active.current) setSaving(true);
    pending.current = (async () => {
      if (await persist.current(snapshot)) saved.current = snapshot;
    })().finally(() => {
      pending.current = null;
      if (active.current) setSaving(false);
      if (!sameDraft(latest.current, snapshot) && !sameDraft(latest.current, saved.current)) {
        void flushRef.current();
      }
    });
    return pending.current;
  };
  useLayoutEffect(() => {
    latest.current = draft;
    persist.current = onSave;
    flushRef.current = flush;
  });

  useEffect(() => {
    if (!enabled || composing.current || sameDraft(draft, saved.current)) return;
    timer.current = setTimeout(() => void flushRef.current(), 400);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [draft, enabled]);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      if (timer.current) clearTimeout(timer.current);
      void flushRef.current();
    };
  }, []);
  const composition = (value: boolean) => {
    composing.current = value;
    if (timer.current) clearTimeout(timer.current);
    if (!value) timer.current = setTimeout(() => void flushRef.current(), 400);
  };
  return (
    <li
      key={rowKey}
      data-testid={`translation-row-${rowKey}`}
      className="grid gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
    >
      <div className="min-w-0 text-sm">
        <div className="font-medium">{row.source.name}</div>
        {row.source.description && (
          <div className="truncate text-muted-foreground">{row.source.description}</div>
        )}
        {row.source.variant_group_name && (
          <div className="text-muted-foreground">
            {t('translationsVariantGroup')}: {row.source.variant_group_name}
          </div>
        )}
        <div className={`mt-1 text-xs ${state.tone}`}>{state.label}</div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        {fields.map((field) =>
          field !== 'name' &&
          !row.source[field] &&
          !draft[field] &&
          !(field === 'variant_group_name' && hasVariants) ? null : (
            <label key={field} className="flex flex-col gap-1">
              {hasVariants && (
                <span className="text-xs text-muted-foreground">
                  {t(
                    field === 'name'
                      ? 'translationsColName'
                      : field === 'description'
                        ? 'translationsColDescription'
                        : 'translationsVariantGroup',
                  )}
                </span>
              )}
              <input
                value={draft[field]}
                disabled={!enabled}
                onChange={(event) => onEdit({ [field]: event.target.value })}
                onBlur={() => void flush()}
                onCompositionStart={() => composition(true)}
                onCompositionEnd={() => composition(false)}
                placeholder={t(
                  field === 'name'
                    ? 'translationsColName'
                    : field === 'description'
                      ? 'translationsColDescription'
                      : 'translationsVariantGroup',
                )}
                aria-label={`${row.source.name} ${field}`}
                data-testid={`translation-${field}-${rowKey}`}
                className={INPUT}
              />
            </label>
          ),
        )}
      </div>
      {enabled && (
        <div className="flex items-start gap-2">
          <label className="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              checked={draft.published}
              onChange={(event) => onEdit({ published: event.target.checked })}
            />
            {t('translationsPublished')}
          </label>
          <Button
            size="sm"
            disabled={saving || (!dirty && !row.translation?.stale)}
            onClick={() => void flush(true)}
            data-testid={`translation-save-${rowKey}`}
          >
            {saving ? tCommon('saving') : tCommon('save')}
          </Button>
        </div>
      )}
    </li>
  );
}

/** Menu text per extra language: the base text beside an editable translation for every row. */
export function MenuTranslationsTab({
  search,
  canEdit,
  onExport,
  refreshKey = 0,
}: {
  search: string;
  canEdit: boolean;
  onExport: (locale: string) => Promise<void>;
  refreshKey?: number;
}) {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  const uiLocale = useLocale();
  const [baseLocale, setBaseLocale] = useState('');
  const [locales, setLocales] = useState<string[] | null>(null);
  const [locale, setLocale] = useState('');
  const activeLocale = useRef(locale);
  useLayoutEffect(() => {
    activeLocale.current = locale;
  }, [locale]);
  const [loadedLocale, setLoadedLocale] = useState('');
  const [rows, setRows] = useState<Record<Entity, Row[]> | null>(null);
  const variantsByProduct = useMemo(() => {
    const index = new Map<string, Row[]>();
    for (const option of rows?.variant ?? []) {
      if (!option.parent_id) continue;
      const list = index.get(option.parent_id) ?? [];
      list.push(option);
      index.set(option.parent_id, list);
    }
    return index;
  }, [rows?.variant]);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [newLocale, setNewLocale] = useState('');
  const [exporting, setExporting] = useState(false);

  const languageName = useMemo(() => {
    let names: Intl.DisplayNames | null = null;
    try {
      names = new Intl.DisplayNames([uiLocale], { type: 'language' });
    } catch {}
    return (code: string) => {
      try {
        return names?.of(code) ?? code;
      } catch {
        return code;
      }
    };
  }, [uiLocale]);

  useEffect(() => {
    api
      .get('/menu-translations/settings')
      .then((res) => {
        setBaseLocale(res.data.base_locale);
        setLocales(res.data.locales ?? []);
        setLocale((current) => current || res.data.locales?.[0] || '');
      })
      .catch(() => {
        setLocales([]);
        toast.error(t('failedToLoad'));
      });
  }, [t]);

  const load = useCallback(
    (target: string) => {
      if (!target) return;
      api
        .get('/menu-translations', { params: { locale: target } })
        .then((res) => {
          if (activeLocale.current !== target) return;
          setRows(res.data.entities);
          setDrafts({});
          setLoadedLocale(target);
        })
        .catch(() => toast.error(t('failedToLoad')));
    },
    [t],
  );
  useEffect(() => {
    load(locale);
  }, [locale, load, refreshKey]);

  const saveLocales = async (next: string[]) => {
    try {
      const res = await api.put('/menu-translations/settings', { locales: next });
      setLocales(res.data.locales);
      setBaseLocale(res.data.base_locale);
      if (!res.data.locales.includes(locale)) setLocale(res.data.locales[0] ?? '');
      return true;
    } catch {
      toast.error(t('translationsSaveFailed'));
      return false;
    }
  };

  const addLocale = async () => {
    const code = canonicalMenuLocale(newLocale);
    if (!code || code === baseLocale || locales?.includes(code)) {
      toast.error(t('translationsInvalidLanguage'));
      return;
    }
    if (await saveLocales([...(locales ?? []), code])) {
      setNewLocale('');
      setLocale(code);
    }
  };

  const key = (entity: Entity, row: Row) => `${entity}:${row.id}`;
  const draftFor = (entity: Entity, row: Row) => drafts[key(entity, row)] ?? draftOf(row);
  const edit = (entity: Entity, row: Row, patch: Partial<Draft>) =>
    setDrafts((current) => ({
      ...current,
      [key(entity, row)]: { ...(current[key(entity, row)] ?? draftOf(row)), ...patch },
    }));

  const save = async (entity: Entity, row: Row, draft: Draft) => {
    const rowKey = key(entity, row);
    const target = locale;
    try {
      if (!draft.name.trim()) {
        await api.delete(`/menu-translations/${entity}/${encodeURIComponent(row.id)}/${target}`);
      } else {
        const body: Record<string, unknown> = {
          status: draft.published ? 'published' : 'draft',
        };
        for (const field of ENTITY_FIELDS[entity]) body[field] = draft[field];
        await api.put(`/menu-translations/${entity}/${encodeURIComponent(row.id)}/${target}`, body);
      }
      if (activeLocale.current === target) {
        setRows(
          (current) =>
            current && {
              ...current,
              [entity]: current[entity].map((entry) =>
                entry.id === row.id
                  ? {
                      ...entry,
                      translation: draft.name.trim()
                        ? {
                            name: draft.name,
                            description: draft.description,
                            variant_group_name: draft.variant_group_name,
                            status: draft.published ? 'published' : 'draft',
                            stale: false,
                          }
                        : null,
                    }
                  : entry,
              ),
            },
        );
        setDrafts((current) => {
          if (current[rowKey] !== draft) return current;
          const next = { ...current };
          delete next[rowKey];
          return next;
        });
      }
      return true;
    } catch {
      toast.error(t('translationsSaveFailed'));
      return false;
    }
  };

  const query = search.trim().toLowerCase();
  const matchesSearch = (entity: Entity, row: Row) => {
    if (!query) return true;
    return [row.source.name, draftFor(entity, row).name].some((text) =>
      text?.toLowerCase().includes(query),
    );
  };
  const visible = (entity: Entity, row: Row, includeAllNames = false) => {
    if (filter === 'missing' && row.translation) return false;
    if (filter === 'review' && !row.translation?.stale) return false;
    return includeAllNames || matchesSearch(entity, row);
  };

  const status = (row: Row) => {
    if (!row.translation)
      return { label: t('translationsStatusMissing'), tone: 'text-muted-foreground' };
    if (row.translation.stale)
      return { label: t('translationsStatusReview'), tone: 'text-amber-600' };
    return row.translation.status === 'published'
      ? { label: t('translationsStatusPublished'), tone: 'text-green-600' }
      : { label: t('translationsStatusDraft'), tone: 'text-muted-foreground' };
  };

  const optionsFor = (product: Row) =>
    (variantsByProduct.get(product.id) ?? []).filter((option) =>
      visible('variant', option, matchesSearch('product', product)),
    );
  const renderRow = (entity: Entity, row: Row, hasVariants = false) => {
    const rowKey = key(entity, row);
    return (
      <TranslationRow
        key={`${locale}:${rowKey}`}
        entity={entity}
        row={row}
        draft={draftFor(entity, row)}
        enabled={canEdit}
        onSave={(snapshot) => save(entity, row, snapshot)}
        onEdit={(patch) => edit(entity, row, patch)}
        dirty={rowKey in drafts}
        state={status(row)}
        hasVariants={hasVariants}
      />
    );
  };

  if (locales === null) {
    return <p className="p-4 text-sm text-muted-foreground">{tCommon('loading')}</p>;
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="menu-translations">
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-3">
        <span className="text-sm text-muted-foreground">
          {t('translationsBaseLanguage', { language: languageName(baseLocale) })}
        </span>
        <span className="mx-1 h-5 w-px bg-border" />
        {locales.map((code) => (
          <span
            key={code}
            className={`inline-flex items-center gap-1 rounded-full border px-3 py-1 text-sm ${
              code === locale ? 'border-brand bg-brand/10 font-medium' : 'border-border'
            }`}
          >
            <button
              type="button"
              onClick={() => setLocale(code)}
              data-testid={`menu-locale-${code}`}
            >
              {languageName(code)}
            </button>
            {canEdit && (
              <button
                type="button"
                aria-label={t('translationsRemoveLanguage', { language: languageName(code) })}
                onClick={() => void saveLocales(locales.filter((other) => other !== code))}
                className="text-muted-foreground hover:text-foreground"
              >
                <X size={14} />
              </button>
            )}
          </span>
        ))}
        {canEdit && (
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void addLocale();
            }}
          >
            <input
              list="menu-locale-suggestions"
              value={newLocale}
              onChange={(event) => setNewLocale(event.target.value)}
              placeholder={t('translationsAddLanguage')}
              aria-label={t('translationsAddLanguage')}
              data-testid="menu-locale-input"
              className={`${INPUT} w-40`}
            />
            <datalist id="menu-locale-suggestions">
              {SUGGESTED_LOCALES.filter(
                (code) => code !== baseLocale && !locales.includes(code),
              ).map((code) => (
                <option key={code} value={code}>
                  {languageName(code)}
                </option>
              ))}
            </datalist>
            <Button type="submit" variant="outline" size="sm">
              {tCommon('add')}
            </Button>
          </form>
        )}
      </div>

      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="menu-translations-export"
          disabled={
            !locale ||
            loadedLocale !== locale ||
            !rows ||
            exporting ||
            Object.keys(drafts).length > 0
          }
          onClick={async () => {
            setExporting(true);
            try {
              await onExport(locale);
            } finally {
              setExporting(false);
            }
          }}
        >
          <Download size={14} className="me-2" />
          {t('translationsExport')}
        </Button>
      </div>

      {!locale ? (
        <p className="rounded-xl border border-border bg-card p-6 text-sm text-muted-foreground">
          {t('translationsNoLanguages')}
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {(['all', 'missing', 'review'] as Filter[]).map((option) => (
              <Button
                key={option}
                size="sm"
                variant={filter === option ? 'default' : 'outline'}
                onClick={() => setFilter(option)}
              >
                {t(
                  option === 'all'
                    ? 'translationsFilterAll'
                    : option === 'missing'
                      ? 'translationsFilterMissing'
                      : 'translationsFilterReview',
                )}
              </Button>
            ))}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto rounded-xl border border-border bg-card">
            {!rows || loadedLocale !== locale ? (
              <p className="p-4 text-sm text-muted-foreground">{tCommon('loading')}</p>
            ) : (
              ENTITIES.filter((entity) => entity !== 'variant').map((entity) => {
                const list = (rows[entity] ?? []).filter(
                  (row) =>
                    visible(entity, row) || (entity === 'product' && optionsFor(row).length > 0),
                );
                if (list.length === 0) return null;
                return (
                  <section key={entity} className="border-b border-border last:border-b-0">
                    <h3 className="sticky top-0 z-10 bg-muted px-4 py-2 text-sm font-semibold">
                      {t(SECTION_LABELS[entity])}
                    </h3>
                    <ul className="divide-y divide-border">
                      {list.map((row) => {
                        if (entity !== 'product') return renderRow(entity, row);
                        const options = optionsFor(row);
                        const hasVariants = variantsByProduct.has(row.id);
                        return (
                          <li key={row.id} data-testid={`translation-product-options-${row.id}`}>
                            <ul>{renderRow(entity, row, hasVariants)}</ul>
                            {options.length > 0 && (
                              <section className="mx-4 mb-4 rounded-xl border border-border bg-muted/20">
                                <div className="border-b border-border px-4 py-2">
                                  <h4 className="text-sm font-semibold">
                                    {t('translationsSection_variant')}
                                  </h4>
                                  <p className="text-xs text-muted-foreground">
                                    {t('translationsOptionsHint')}
                                  </p>
                                </div>
                                <ul className="divide-y divide-border">
                                  {options.map((option) => renderRow('variant', option))}
                                </ul>
                              </section>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                );
              })
            )}
          </div>
        </>
      )}
    </div>
  );
}

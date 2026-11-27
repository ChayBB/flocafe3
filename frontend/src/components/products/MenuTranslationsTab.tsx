'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { X } from 'lucide-react';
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

/** Menu text per extra language: the base text beside an editable translation for every row. */
export function MenuTranslationsTab({ search, canEdit }: { search: string; canEdit: boolean }) {
  const t = useTranslations('products');
  const tCommon = useTranslations('common');
  const uiLocale = useLocale();
  const [baseLocale, setBaseLocale] = useState('');
  const [locales, setLocales] = useState<string[] | null>(null);
  const [locale, setLocale] = useState('');
  const [rows, setRows] = useState<Record<Entity, Row[]> | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [filter, setFilter] = useState<Filter>('all');
  const [newLocale, setNewLocale] = useState('');
  const [savingKey, setSavingKey] = useState<string | null>(null);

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
          setRows(res.data.entities);
          setDrafts({});
        })
        .catch(() => toast.error(t('failedToLoad')));
    },
    [t],
  );
  useEffect(() => {
    load(locale);
  }, [locale, load]);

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

  const save = async (entity: Entity, row: Row) => {
    const draft = draftFor(entity, row);
    const rowKey = key(entity, row);
    setSavingKey(rowKey);
    try {
      if (!draft.name.trim()) {
        if (row.translation) {
          await api.delete(`/menu-translations/${entity}/${encodeURIComponent(row.id)}/${locale}`);
          toast.success(t('translationsDeleted'));
        }
      } else {
        const body: Record<string, unknown> = {
          status: draft.published ? 'published' : 'draft',
        };
        for (const field of ENTITY_FIELDS[entity]) body[field] = draft[field];
        await api.put(`/menu-translations/${entity}/${encodeURIComponent(row.id)}/${locale}`, body);
        toast.success(t('translationsSaved'));
      }
      load(locale);
    } catch {
      toast.error(t('translationsSaveFailed'));
    } finally {
      setSavingKey(null);
    }
  };

  const query = search.trim().toLowerCase();
  const visible = (entity: Entity, row: Row) => {
    if (filter === 'missing' && row.translation) return false;
    if (filter === 'review' && !row.translation?.stale) return false;
    if (!query) return true;
    const draft = draftFor(entity, row);
    return [row.source.name, draft.name].some((text) => text?.toLowerCase().includes(query));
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
            {!rows ? (
              <p className="p-4 text-sm text-muted-foreground">{tCommon('loading')}</p>
            ) : (
              ENTITIES.map((entity) => {
                const list = (rows[entity] ?? []).filter((row) => visible(entity, row));
                if (list.length === 0) return null;
                const fields = ENTITY_FIELDS[entity];
                return (
                  <section key={entity} className="border-b border-border last:border-b-0">
                    <h3 className="sticky top-0 z-10 bg-muted px-4 py-2 text-sm font-semibold">
                      {t(SECTION_LABELS[entity])}
                    </h3>
                    <ul className="divide-y divide-border">
                      {list.map((row) => {
                        const draft = draftFor(entity, row);
                        const rowKey = key(entity, row);
                        const dirty = rowKey in drafts;
                        const state = status(row);
                        return (
                          <li
                            key={rowKey}
                            data-testid={`translation-row-${rowKey}`}
                            className="grid gap-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto]"
                          >
                            <div className="min-w-0 text-sm">
                              <div className="font-medium">{row.source.name}</div>
                              {row.source.description && (
                                <div className="truncate text-muted-foreground">
                                  {row.source.description}
                                </div>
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
                                field !== 'name' && !row.source[field] && !draft[field] ? null : (
                                  <input
                                    key={field}
                                    value={draft[field]}
                                    disabled={!canEdit}
                                    onChange={(event) =>
                                      edit(entity, row, { [field]: event.target.value })
                                    }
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
                                ),
                              )}
                            </div>
                            {canEdit && (
                              <div className="flex items-start gap-2">
                                <label className="flex items-center gap-1 text-sm">
                                  <input
                                    type="checkbox"
                                    checked={draft.published}
                                    onChange={(event) =>
                                      edit(entity, row, { published: event.target.checked })
                                    }
                                  />
                                  {t('translationsPublished')}
                                </label>
                                <Button
                                  size="sm"
                                  disabled={
                                    savingKey === rowKey || (!dirty && !row.translation?.stale)
                                  }
                                  onClick={() => void save(entity, row)}
                                  data-testid={`translation-save-${rowKey}`}
                                >
                                  {savingKey === rowKey ? tCommon('saving') : tCommon('save')}
                                </Button>
                              </div>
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

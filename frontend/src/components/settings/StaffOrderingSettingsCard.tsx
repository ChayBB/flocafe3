'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import { CloudUpload, Pencil, Plus, Trash2 } from 'lucide-react';
import { useConfirm } from '@/hooks/use-confirm';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Toggle } from '@/components/settings/Toggle';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import type { Category, Product } from '@/lib/types';
import {
  DEFAULT_STAFF_ORDERING_FEATURES,
  type StaffOrderingFeatures,
} from '@shared/staff-ordering';
import {
  DICTIONARY_KINDS,
  buildSearchIndex,
  compactSearchText,
  searchMenu,
  variantDisplayName,
  type DictionaryEntry,
  type DictionaryKind,
} from '@shared/smart-search';
import {
  findDictionaryDuplicates,
  normalizeDictionaryInput,
  type DictionaryHistoryEntry,
  type StoreDictionaryEntry,
} from '@shared/smart-search-dictionary';

type Draft = {
  id?: string;
  term: string;
  synonyms: string;
  kind: DictionaryKind;
  enabled: boolean;
};
const EMPTY_DRAFT: Draft = {
  term: '',
  synonyms: '',
  kind: 'synonym',
  enabled: true,
};
const splitWords = (text: string) =>
  text
    .split(/[,\n]/)
    .map((word) => word.trim())
    .filter(Boolean);

/** Settings → Server App: staff smart search switches and the store's own search words. */
export function StaffOrderingSettingsCard() {
  const t = useTranslations('staffOrderingSettings');
  const tenant = useAuthStore((state) => state.currentTenant);
  const canManageSettings = tenantCan(tenant, 'settings.manage');
  const canManageCatalog = tenantCan(tenant, 'catalog.manage');
  const [features, setFeatures] = useState<StaffOrderingFeatures>(DEFAULT_STAFF_ORDERING_FEATURES);
  const [saving, setSaving] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const { confirm, ConfirmDialog } = useConfirm();
  const [store, setStore] = useState<StoreDictionaryEntry[]>([]);
  const [global, setGlobal] = useState<DictionaryEntry[]>([]);
  const [history, setHistory] = useState<DictionaryHistoryEntry[]>([]);
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menu, setMenu] = useState<{
    products: Product[];
    categories: Category[];
  } | null>(null);
  const [dictionaryVersion, setDictionaryVersion] = useState(0);
  const loadDictionary = () => setDictionaryVersion((version) => version + 1);

  useEffect(() => {
    api
      .get('/staff-ordering/settings')
      .then(({ data }) => setFeatures(data.features ?? DEFAULT_STAFF_ORDERING_FEATURES))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!canManageCatalog) return;
    let cancelled = false;
    api
      .get('/staff-ordering/dictionary')
      .then(({ data }) => {
        if (cancelled) return;
        setStore(data.store ?? []);
        setGlobal(data.global ?? []);
        setHistory(data.history ?? []);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canManageCatalog, dictionaryVersion]);

  useEffect(() => {
    if (!draft || menu) return;
    Promise.all([
      api.get<{ products: Product[] }>('/products'),
      api.get<{ categories: Category[] }>('/categories'),
    ])
      .then(([products, categories]) =>
        setMenu({
          products: products.data.products ?? [],
          categories: categories.data.categories ?? [],
        }),
      )
      .catch(() => setMenu({ products: [], categories: [] }));
  }, [draft, menu]);

  async function syncDictionary() {
    if (syncing || draft) return;
    setSyncing(true);
    try {
      const path = '/qr-cloud/search-words';
      const { data } = await api.get<{ branch: string; count: number; fingerprint: string }>(path);
      const message = data.count
        ? t('syncConfirm', { branch: data.branch, count: data.count })
        : t('syncClearConfirm', { branch: data.branch });
      if (!(await confirm(message, {
        title: t('syncCloud'),
        confirmLabel: data.count ? t('syncCloud') : t('syncClear'),
        destructive: data.count === 0,
      }))) return;
      const result = await api.post<{ count: number }>(path, {
        confirmed: true,
        fingerprint: data.fingerprint,
      });
      toast.success(t('syncDone', { branch: data.branch, count: result.data.count }));
    } catch (error) {
      const code = (error as { response?: { data?: { code?: string } } }).response?.data?.code;
      if (code === 'connector_inactive') toast.error(t('syncInactive'));
      else if (code === 'dictionary_changed') toast.error(t('syncChanged'));
      else if (code === 'dictionary_sync_unsupported') toast.error(t('syncUnsupported'));
      else toast.error(t('syncFailed'));
    } finally {
      setSyncing(false);
    }
  }

  async function saveFeatures(patch: Partial<StaffOrderingFeatures>) {
    if (!canManageSettings || saving) return;
    setSaving(true);
    try {
      const { data } = await api.put('/staff-ordering/settings', patch);
      setFeatures(data.features);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const draftEntry = useMemo(() => {
    if (!draft) return null;
    const result = normalizeDictionaryInput({
      term: draft.term,
      synonyms: splitWords(draft.synonyms),
      kind: draft.kind,
      enabled: draft.enabled,
    });
    return result.ok ? result.entry : null;
  }, [draft]);
  const duplicates = useMemo(
    () =>
      draft && draftEntry
        ? findDictionaryDuplicates({ ...draftEntry, id: draft.id }, [...global, ...store])
        : [],
    [draft, draftEntry, global, store],
  );
  const index = useMemo(
    () => (menu ? buildSearchIndex(menu.products, menu.categories) : null),
    [menu],
  );
  const preview = useMemo(() => {
    if (!index || !menu || !draft || !draftEntry) return [];
    const others = [...global, ...store.filter((entry) => entry.enabled && entry.id !== draft.id)];
    const dictionary = [...others, { id: 'preview', ...draftEntry, enabled: true }];
    const byId = new Map(menu.products.map((product) => [String(product.id), product]));
    const query = draftEntry.synonyms[0] ?? draftEntry.term;
    return searchMenu(index, query, { dictionary, limit: 6 }).flatMap((hit) => {
      const product = byId.get(hit.productId);
      if (!product) return [];
      const variant = product.variants?.find((row) => String(row.id) === hit.variantId);
      return [
        {
          key: `${hit.productId}:${hit.variantId ?? ''}`,
          name: variant ? variantDisplayName(product.name, variant.name) : product.name,
        },
      ];
    });
  }, [index, menu, draft, draftEntry, global, store]);

  async function saveDraft() {
    if (!draft || !draftEntry) return;
    try {
      const body = { ...draftEntry };
      const { data } = draft.id
        ? await api.put(`/staff-ordering/dictionary/${encodeURIComponent(draft.id)}`, body)
        : await api.post('/staff-ordering/dictionary', body);
      if (data.duplicates?.length) toast(t('savedWithDuplicates'));
      else toast.success(t('saved'));
      setDraft(null);
      loadDictionary();
    } catch {
      toast.error(t('saveFailed'));
    }
  }

  async function toggleEntry(entry: StoreDictionaryEntry) {
    try {
      await api.put(`/staff-ordering/dictionary/${encodeURIComponent(entry.id)}`, {
        enabled: !entry.enabled,
      });
      loadDictionary();
    } catch {
      toast.error(t('saveFailed'));
    }
  }

  async function deleteEntry(entry: StoreDictionaryEntry) {
    if (!window.confirm(t('deleteConfirm', { term: entry.term }))) return;
    try {
      await api.delete(`/staff-ordering/dictionary/${encodeURIComponent(entry.id)}`);
      loadDictionary();
    } catch {
      toast.error(t('saveFailed'));
    }
  }

  const needle = compactSearchText(filter);
  const shown = store.filter(
    (entry) =>
      !needle ||
      [entry.term, ...entry.synonyms].some((word) => compactSearchText(word).includes(needle)),
  );
  const switches = [
    ['smartSearch', t('smartSearch'), t('smartSearchHint')],
    ['posGuestSearch', t('posGuestSearch'), t('posGuestSearchHint')],
    ['verticalLayout', t('verticalLayout'), t('verticalLayoutHint')],
    ['verticalSmartToolbar', t('verticalSmartToolbar'), t('verticalSmartToolbarHint')],
    ['foodDictionary', t('foodDictionary'), t('foodDictionaryHint')],
  ] as const;

  return (
    <div
      data-setting-section="staff-ordering"
      data-testid="staff-ordering-settings"
      className="space-y-5 rounded-xl border border-border bg-card p-6"
    >
      <div>
        <p className="font-medium text-foreground">{t('title')}</p>
        <p className="text-sm text-muted-foreground">{t('hint')}</p>
      </div>
      <ul className="space-y-3">
        {switches.map(([field, label, hint]) => (
          <li key={field} className="flex items-center justify-between gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-foreground">{label}</p>
              <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
            <Toggle
              value={features[field]}
              label={label}
              dataTestId={`staff-ordering-${field}`}
              disabled={!canManageSettings || saving}
              onChange={(value) => void saveFeatures({ [field]: value })}
            />
          </li>
        ))}
        {features.verticalLayout && (
          <li className="flex items-center justify-between gap-4">
            <p className="text-sm font-medium text-foreground">{t('defaultLayout')}</p>
            <select
              data-testid="staff-ordering-default-layout"
              value={features.defaultLayout}
              disabled={!canManageSettings || saving}
              onChange={(event) =>
                void saveFeatures({
                  defaultLayout: event.target.value as StaffOrderingFeatures['defaultLayout'],
                })
              }
              className="rounded-lg border border-border bg-background px-3 py-2 text-sm"
            >
              <option value="standard">{t('layoutStandard')}</option>
              <option value="vertical">{t('layoutVertical')}</option>
            </select>
          </li>
        )}
      </ul>

      {features.foodDictionary && canManageCatalog && (
        <div data-testid="food-dictionary" className="space-y-3 border-t border-border pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="me-auto font-medium text-foreground">{t('dictionaryTitle')}</p>
            {canManageSettings && (
              <button
                type="button"
                data-testid="food-dictionary-sync"
                disabled={syncing || saving || !!draft}
                onClick={() => void syncDictionary()}
                className="inline-flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50"
              >
                <CloudUpload size={16} aria-hidden="true" />
                {syncing ? t('syncing') : t('syncCloud')}
              </button>
            )}
            {ConfirmDialog}
            <button
              type="button"
              data-testid="food-dictionary-add"
              onClick={() => setDraft(EMPTY_DRAFT)}
              className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white hover:opacity-90"
            >
              <Plus size={16} aria-hidden="true" />
              {t('add')}
            </button>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('dictionaryHint', { count: global.length })}
          </p>

          {draft && (
            <div
              data-testid="food-dictionary-form"
              className="space-y-3 rounded-lg border border-border p-4"
            >
              <label className="block text-sm">
                <span className="mb-1 block font-medium">{t('term')}</span>
                <input
                  data-testid="food-dictionary-term"
                  value={draft.term}
                  onChange={(event) => setDraft({ ...draft, term: event.target.value })}
                  placeholder={t('termPlaceholder')}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2"
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block font-medium">{t('synonyms')}</span>
                <textarea
                  data-testid="food-dictionary-synonyms"
                  value={draft.synonyms}
                  onChange={(event) => setDraft({ ...draft, synonyms: event.target.value })}
                  placeholder={t('synonymsPlaceholder')}
                  rows={2}
                  className="w-full rounded-lg border border-border bg-background px-3 py-2"
                />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block font-medium">{t('kind')}</span>
                <select
                  data-testid="food-dictionary-kind"
                  value={draft.kind}
                  onChange={(event) =>
                    setDraft({
                      ...draft,
                      kind: event.target.value as DictionaryKind,
                    })
                  }
                  className="rounded-lg border border-border bg-background px-3 py-2"
                >
                  {DICTIONARY_KINDS.map((kind) => (
                    <option key={kind} value={kind}>
                      {t(
                        `kind_${kind}` as
                          | 'kind_synonym'
                          | 'kind_alias'
                          | 'kind_misspelling'
                          | 'kind_abbreviation'
                          | 'kind_english'
                          | 'kind_ingredient'
                          | 'kind_cooking_method',
                      )}
                    </option>
                  ))}
                </select>
              </label>
              {duplicates.length > 0 && (
                <p
                  data-testid="food-dictionary-duplicates"
                  className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                >
                  {t('duplicates', {
                    words: duplicates.map((row) => `${row.word} (${row.term})`).join(', '),
                  })}
                </p>
              )}
              {draftEntry && (
                <div data-testid="food-dictionary-preview" className="text-sm">
                  <p className="font-medium">
                    {t('preview', {
                      query: draftEntry.synonyms[0] ?? draftEntry.term,
                    })}
                  </p>
                  {preview.length === 0 ? (
                    <p className="text-muted-foreground">{t('previewEmpty')}</p>
                  ) : (
                    <ul className="list-disc ps-5 text-muted-foreground">
                      {preview.map((row) => (
                        <li key={row.key}>{row.name}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDraft(null)}
                  className="rounded-lg border border-border px-3 py-2 text-sm"
                >
                  {t('cancel')}
                </button>
                <button
                  type="button"
                  data-testid="food-dictionary-save"
                  disabled={!draftEntry}
                  onClick={() => void saveDraft()}
                  className="rounded-lg bg-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
                >
                  {t('save')}
                </button>
              </div>
            </div>
          )}

          <input
            data-testid="food-dictionary-filter"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder={t('filterPlaceholder')}
            className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm"
          />
          {shown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('empty')}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {shown.map((entry) => (
                <li
                  key={entry.id}
                  data-testid="food-dictionary-entry"
                  className="flex items-center gap-3 px-3 py-2"
                >
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm font-medium ${entry.enabled ? '' : 'text-muted-foreground line-through'}`}
                    >
                      {entry.term}
                      <span className="ms-2 text-xs font-normal text-muted-foreground">
                        {t(
                          `kind_${entry.kind}` as
                            | 'kind_synonym'
                            | 'kind_alias'
                            | 'kind_misspelling'
                            | 'kind_abbreviation'
                            | 'kind_english'
                            | 'kind_ingredient'
                            | 'kind_cooking_method',
                        )}
                      </span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {entry.synonyms.join(', ')}
                    </p>
                  </div>
                  <Toggle
                    value={entry.enabled}
                    label={entry.term}
                    onChange={() => void toggleEntry(entry)}
                  />
                  <button
                    type="button"
                    aria-label={t('edit')}
                    onClick={() =>
                      setDraft({
                        id: entry.id,
                        term: entry.term,
                        synonyms: entry.synonyms.join(', '),
                        kind: entry.kind,
                        enabled: entry.enabled,
                      })
                    }
                    className="rounded-lg p-2 hover:bg-muted"
                  >
                    <Pencil size={16} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    aria-label={t('delete')}
                    onClick={() => void deleteEntry(entry)}
                    className="rounded-lg p-2 text-red-600 hover:bg-muted"
                  >
                    <Trash2 size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {history.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">{t('history')}</summary>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {history.map((row, i) => (
                  <li key={`${row.at}:${i}`}>
                    {row.at} · {row.actor_name ?? row.actor_user_id ?? '—'} ·{' '}
                    {t(
                      `action_${row.action}` as 'action_create' | 'action_update' | 'action_delete',
                    )}{' '}
                    · {row.term}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  );
}

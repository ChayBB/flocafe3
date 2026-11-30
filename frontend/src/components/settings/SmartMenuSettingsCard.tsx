'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  Bell,
  Flame,
  Layers,
  LoaderCircle,
  Sparkles,
  Star,
  Tag,
  ThumbsUp,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Toggle } from '@/components/settings/Toggle';
import { useAuthStore } from '@/store/auth';
import { tenantCan } from '@/lib/permissions';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import type { Category, Product } from '@/lib/types';
import {
  UPSELL_RULE_TYPES,
  normalizeSmartMenuSettings,
  type SmartMenuSettings,
  type UpsellRuleType,
} from '@shared/smart-menu';

type Run = {
  basket_count: number | null;
  trending_count: number | null;
  fbt_count: number | null;
} | null;
type Rule = {
  id: string;
  name: string;
  type: UpsellRuleType;
  status: 'active' | 'paused';
  priority: number;
  sources: { productIds?: string[]; categoryIds?: string[] };
  targets: {
    productIds?: string[];
    variantIds?: string[];
    addonIds?: string[];
    categoryIds?: string[];
  };
  channels?: ('pos' | 'qr')[] | null;
};
type Report = {
  funnel: Record<string, number>;
  attributed: { revenue: number };
  experiment: { incrementalPerOrder: number | null };
};

type Path = string;
type FieldKey =
  | 'growth'
  | 'previousMinimum'
  | 'currentMinimum'
  | 'newMenuDays'
  | 'limitedMaximum'
  | 'maximumRecommendations'
  | 'maximumPopups'
  | 'cooldown'
  | 'lookbackDays'
  | 'minimumPairCount'
  | 'minimumSupport'
  | 'minimumConfidence'
  | 'minimumLift'
  | 'treatmentPercent';
type SwitchKey =
  | 'enabled'
  | 'trending'
  | 'newMenu'
  | 'signature'
  | 'limited'
  | 'soldOutBadge'
  | 'upselling'
  | 'tableAware'
  | 'showOnStaff'
  | 'showOnQr'
  | 'fbt'
  | 'experiment';
type SectionKey = 'badgesSection' | 'upsellSection' | 'fbtSection' | 'experimentSection';

const MENU_TABS = [
  { title: 'badgesSection', icon: Tag, sections: ['badgesSection'] },
  { title: 'upsellSection', icon: ThumbsUp, sections: ['upsellSection', 'experimentSection'] },
  { title: 'fbtSection', icon: Layers, sections: ['fbtSection'] },
] as const;

const BADGE_ICONS = {
  trending: Flame,
  signature: Star,
  newMenu: Sparkles,
  limited: Bell,
  soldOutBadge: Tag,
};

const SECTIONS: {
  title: SectionKey;
  switches: [SwitchKey, Path][];
  fields: [FieldKey, Path, number?][];
}[] = [
  {
    title: 'badgesSection',
    switches: [
      ['enabled', 'enabled'],
      ['trending', 'trending.enabled'],
      ['signature', 'signature.enabled'],
      ['newMenu', 'newMenu.enabled'],
      ['limited', 'limited.enabled'],
      ['soldOutBadge', 'soldOut.enabled'],
    ],
    fields: [
      ['growth', 'trending.minimumGrowthPercent'],
      ['previousMinimum', 'trending.minimumPreviousQuantity'],
      ['currentMinimum', 'trending.minimumCurrentQuantity'],
      ['newMenuDays', 'newMenu.days'],
      ['limitedMaximum', 'limited.maximumQuantity'],
    ],
  },
  {
    title: 'upsellSection',
    switches: [
      ['upselling', 'upselling.enabled'],
      ['tableAware', 'upselling.tableAware'],
      ['showOnStaff', 'upselling.showOnStaffMenu'],
      ['showOnQr', 'upselling.showOnQrOrdering'],
    ],
    fields: [
      ['maximumRecommendations', 'upselling.maximumRecommendations'],
      ['maximumPopups', 'upselling.maximumPopupsPerSession'],
      ['cooldown', 'upselling.cooldownMinutes'],
    ],
  },
  {
    title: 'fbtSection',
    switches: [['fbt', 'frequentlyBoughtTogether.enabled']],
    fields: [
      ['lookbackDays', 'frequentlyBoughtTogether.lookbackDays'],
      ['minimumPairCount', 'frequentlyBoughtTogether.minimumPairCount'],
      ['minimumSupport', 'frequentlyBoughtTogether.minimumSupport'],
      ['minimumConfidence', 'frequentlyBoughtTogether.minimumConfidence', 0.01],
      ['minimumLift', 'frequentlyBoughtTogether.minimumLift', 0.1],
    ],
  },
  {
    title: 'experimentSection',
    switches: [['experiment', 'experiment.enabled']],
    fields: [['treatmentPercent', 'experiment.treatmentPercent']],
  },
];

const TYPE_LABEL: Record<
  UpsellRuleType,
  'typeAddon' | 'typeCrossSell' | 'typeUpgrade' | 'typeComplementary' | 'typeBasketCompletion'
> = {
  addon: 'typeAddon',
  cross_sell: 'typeCrossSell',
  upgrade: 'typeUpgrade',
  complementary: 'typeComplementary',
  basket_completion: 'typeBasketCompletion',
};

function read(settings: SmartMenuSettings, path: Path): unknown {
  return path
    .split('.')
    .reduce<unknown>((node, key) => (node as Record<string, unknown>)?.[key], settings);
}

function write(settings: SmartMenuSettings, path: Path, value: unknown): SmartMenuSettings {
  const next = JSON.parse(JSON.stringify(settings)) as Record<string, unknown>;
  const keys = path.split('.');
  let node = next;
  for (const key of keys.slice(0, -1)) node = node[key] as Record<string, unknown>;
  node[keys[keys.length - 1]] = value;
  return next as unknown as SmartMenuSettings;
}

function MultiSelect({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: string; name: string }[];
  value: string[];
  onChange: (ids: string[]) => void;
}) {
  return (
    <label className="grid gap-1 text-xs text-muted-foreground">
      {label}
      <select
        multiple
        value={value}
        onChange={(event) =>
          onChange(Array.from(event.target.selectedOptions, (option) => option.value))
        }
        className="h-24 rounded-md border border-input bg-transparent p-1 text-sm text-foreground"
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
}

const EMPTY_RULE: Omit<Rule, 'id'> = {
  name: '',
  type: 'cross_sell',
  status: 'active',
  priority: 50,
  sources: {},
  targets: {},
  channels: null,
};

function shiftDecimal(value: number | string, places: number): number {
  const [digits, exponent = '0'] = String(value).toLowerCase().split('e');
  return Number(`${digits}e${Number(exponent) + places}`);
}

export function SmartMenuSettingsCard() {
  const t = useTranslations('smartMenu');
  const tenant = useAuthStore((state) => state.currentTenant);
  const canManage = tenantCan(tenant, 'settings.manage');
  const canEditMenu = tenantCan(tenant, 'catalog.manage');
  const canSeeSales = tenantCan(tenant, 'reports.view');
  const money = useFormatCurrency();
  const [saved, setSaved] = useState<SmartMenuSettings | null>(null);
  const [draft, setDraft] = useState<SmartMenuSettings | null>(null);
  const [run, setRun] = useState<Run>(null);
  const [busy, setBusy] = useState(false);
  const [products, setProducts] = useState<Product[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [ruleDraft, setRuleDraft] = useState<(Omit<Rule, 'id'> & { id?: string }) | null>(null);
  const [search, setSearch] = useState('');
  const [report, setReport] = useState<Report | null>(null);

  const loadRules = useCallback(() => {
    api
      .get('/smart-menu/upsell-rules')
      .then(({ data }) => setRules(data.rules ?? []))
      .catch(() => setRules([]));
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/smart-menu/settings')
      .then(({ data }) => {
        if (cancelled) return;
        setSaved(data.settings);
        setDraft(data.settings);
        setRun(data.last_run);
      })
      .catch(() => undefined);
    api
      .get('/products')
      .then(({ data }) => !cancelled && setProducts(data.products ?? []))
      .catch(() => undefined);
    api
      .get('/categories')
      .then(({ data }) => !cancelled && setCategories(data.categories ?? []))
      .catch(() => undefined);
    loadRules();
    if (canSeeSales) {
      api
        .get('/smart-menu/report', { params: { days: 30 } })
        .then(({ data }) => !cancelled && setReport(data))
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [canSeeSales, loadRules]);

  const shownProducts = useMemo(() => {
    const query = search.trim().toLowerCase();
    return products
      .filter((product) => !query || product.name.toLowerCase().includes(query))
      .slice(0, 40);
  }, [products, search]);
  const productOptions = useMemo(
    () => products.map((product) => ({ id: product.id, name: product.name })),
    [products],
  );
  const categoryOptions = useMemo(
    () => categories.map((category) => ({ id: category.id, name: category.name })),
    [categories],
  );
  const variantOptions = useMemo(
    () =>
      products.flatMap((product) =>
        (product.variants ?? []).map((variant) => ({
          id: variant.id,
          name: `${product.name} – ${variant.name}`,
        })),
      ),
    [products],
  );
  const addonOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const product of products) {
      for (const group of product.addon_groups ?? []) {
        for (const addon of group.addons ?? []) seen.set(addon.id, `${group.name}: ${addon.name}`);
      }
    }
    return [...seen].map(([id, name]) => ({ id, name }));
  }, [products]);

  if (!saved || !draft) {
    return (
      <section className="flex justify-center bg-card p-4">
        <LoaderCircle className="animate-spin" />
      </section>
    );
  }

  const checked = normalizeSmartMenuSettings(draft, saved);
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);

  async function save() {
    if (!checked.ok) return;
    setBusy(true);
    try {
      const { data } = await api.put('/smart-menu/settings', checked.settings);
      setSaved(data.settings);
      setDraft(data.settings);
      setRun(data.last_run);
      toast.success(t('saved'));
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function updateItem(
    product: Product,
    body: { managerBadge?: string | null; soldOut?: boolean },
  ) {
    try {
      const { data } = await api.put(`/smart-menu/products/${product.id}`, body);
      setProducts((list) =>
        list.map((item) =>
          item.id === product.id
            ? { ...item, manager_badge: data.manager_badge, sold_out_at: data.sold_out_at }
            : item,
        ),
      );
      toast.success(t('itemUpdated'));
    } catch {
      toast.error(t('itemUpdateFailed'));
    }
  }

  async function saveRule() {
    if (!ruleDraft) return;
    const { id, ...body } = ruleDraft;
    try {
      if (id) await api.put(`/smart-menu/upsell-rules/${id}`, body);
      else await api.post('/smart-menu/upsell-rules', body);
      toast.success(t('ruleSaved'));
      setRuleDraft(null);
      loadRules();
    } catch (failure) {
      const field = (failure as { response?: { data?: { field?: string } } })?.response?.data
        ?.field;
      toast.error(field ? t('invalidField', { field }) : t('ruleFailed'));
    }
  }

  async function deleteRule(rule: Rule) {
    try {
      await api.delete(`/smart-menu/upsell-rules/${rule.id}`);
      toast.success(t('ruleDeleted'));
      loadRules();
    } catch {
      toast.error(t('ruleFailed'));
    }
  }

  const fieldClass = 'grid gap-1 text-xs text-muted-foreground';
  const targetKey = (type: UpsellRuleType) =>
    type === 'addon' ? 'addonIds' : type === 'upgrade' ? 'variantIds' : 'productIds';
  const targetOptions = (type: UpsellRuleType) =>
    type === 'addon' ? addonOptions : type === 'upgrade' ? variantOptions : productOptions;
  const targetLabel = (type: UpsellRuleType) =>
    type === 'addon' ? t('ruleAddons') : type === 'upgrade' ? t('ruleVariants') : t('ruleProducts');

  return (
    <section
      className="grid gap-3 bg-card p-4 [&_[data-slot=input]]:h-11 [&_[data-slot=input]]:shadow-none dark:[&_[data-slot=input]]:bg-transparent [&_[data-slot=button]]:shadow-none"
      data-testid="smart-menu-settings"
    >
      <header className="flex items-start gap-3">
        <TrendingUp size={20} aria-hidden="true" className="mt-1 shrink-0 text-brand" />
        <div className="min-w-0 space-y-1">
          <h2 className="text-xl font-bold">{t('settingsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('settingsDescription')}</p>
          <p className="text-xs text-muted-foreground">
            {run
              ? t('lastRun', {
                  baskets: run.basket_count ?? 0,
                  trending: run.trending_count ?? 0,
                  pairs: run.fbt_count ?? 0,
                })
              : t('noRun')}
          </p>
        </div>
      </header>

      <Tabs defaultValue="badgesSection" className="gap-0">
        <TabsList
          variant="line"
          aria-label={t('settingsTitle')}
          className="grid w-full grid-cols-3 gap-0 border-b border-border p-0 group-data-[orientation=horizontal]/tabs:h-auto"
        >
          {MENU_TABS.map(({ title, icon: Icon }) => (
            <TabsTrigger
              key={title}
              value={title}
              className="group/sales-tab min-h-12 justify-center! whitespace-normal rounded-none border-0 px-1 text-xs after:hidden focus-visible:outline-none focus-visible:underline focus-visible:underline-offset-4 data-[state=active]:text-brand dark:data-[state=active]:text-brand sm:gap-3 sm:px-3 sm:text-sm"
              style={{ boxShadow: 'none' }}
            >
              <Icon aria-hidden="true" className="size-[18px] sm:size-5" />
              {t(title)}
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 hidden h-0.5 bg-brand group-data-[state=active]/sales-tab:block"
              />
            </TabsTrigger>
          ))}
        </TabsList>
        {MENU_TABS.map(({ title, sections }) => (
          <TabsContent key={title} value={title} className="divide-y divide-border">
            {SECTIONS.filter((section) => sections.some((key) => key === section.title)).map(
              (section) => {
                const [[mainLabel, mainPath], ...switches] = section.switches;
                return (
                  <div key={section.title} className="grid gap-3 py-3">
                    <div className="flex min-h-11 items-center justify-between gap-3">
                      <div>
                        <h3 className="text-base font-semibold">{t(mainLabel)}</h3>
                        {section.title === 'badgesSection' && (
                          <p className="mt-1 text-sm text-muted-foreground">{t('enabledHint')}</p>
                        )}
                      </div>
                      <Toggle
                        label={t(mainLabel)}
                        value={Boolean(read(draft, mainPath))}
                        disabled={!canManage}
                        onChange={(value) => setDraft(write(draft, mainPath, value))}
                      />
                    </div>
                    {switches.length > 0 && (
                      <div className="divide-y divide-border border-t border-border">
                        {switches.map(([label, path]) => {
                          const Icon = BADGE_ICONS[label as keyof typeof BADGE_ICONS];
                          return (
                            <div
                              key={path}
                              className="flex min-h-11 items-center gap-3 py-1.5 text-sm"
                            >
                              {Icon && (
                                <Icon
                                  aria-hidden="true"
                                  className="size-[18px] shrink-0 text-brand"
                                />
                              )}
                              <span className="min-w-0 flex-1 font-medium">{t(label)}</span>
                              <Toggle
                                label={t(label)}
                                value={Boolean(read(draft, path))}
                                disabled={!canManage}
                                onChange={(value) => setDraft(write(draft, path, value))}
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                    <div className="grid grid-cols-2 items-start gap-3 border-t border-border pt-3 sm:grid-cols-6">
                      {section.fields.map(([label, path, step]) => {
                        const supportPercent = label === 'minimumSupport';
                        const storedValue = read(draft, path) ?? '';
                        const value =
                          supportPercent && storedValue !== ''
                            ? shiftDecimal(Number(storedValue), 2)
                            : storedValue;
                        return (
                          <label
                            key={path}
                            className={`${fieldClass} min-w-0 ${label === 'newMenuDays' || label === 'limitedMaximum' ? 'sm:col-span-3' : 'sm:col-span-2'}`}
                          >
                            {t(label)}
                            <div className="relative">
                              <Input
                                type="number"
                                step={supportPercent ? 'any' : (step ?? 1)}
                                min={supportPercent ? 0 : undefined}
                                max={supportPercent ? 100 : undefined}
                                value={String(value)}
                                className={supportPercent ? 'pe-9' : undefined}
                                aria-label={supportPercent ? t(label) : undefined}
                                aria-describedby={
                                  supportPercent ? 'smart-menu-support-hint' : undefined
                                }
                                disabled={!canManage}
                                aria-invalid={!checked.ok && checked.field === path}
                                onChange={(event) =>
                                  setDraft(
                                    write(
                                      draft,
                                      path,
                                      event.target.value === ''
                                        ? ''
                                        : supportPercent
                                          ? shiftDecimal(event.target.value, -2)
                                          : Number(event.target.value),
                                    ),
                                  )
                                }
                              />
                              {supportPercent && (
                                <span
                                  aria-hidden="true"
                                  className="pointer-events-none absolute inset-y-0 end-3 flex items-center"
                                >
                                  %
                                </span>
                              )}
                            </div>
                            {supportPercent && (
                              <span id="smart-menu-support-hint">{t('minimumSupportHint')}</span>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              },
            )}
          </TabsContent>
        ))}
      </Tabs>
      {!checked.ok && (
        <p className="text-sm text-destructive">{t('invalidField', { field: checked.field })}</p>
      )}
      {canManage && (
        <div>
          <Button onClick={save} disabled={!dirty || !checked.ok || busy}>
            {busy && <LoaderCircle className="me-2 h-4 w-4 animate-spin" />}
            {t('save')}
          </Button>
        </div>
      )}

      {report && (
        <div className="grid gap-3 border-t border-border pt-3">
          <h3 className="text-sm font-semibold">{t('reportSection')}</h3>
          <dl className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-sm">
            <div>
              <dt className="text-xs text-muted-foreground">{t('reportImpressions')}</dt>
              <dd>{report.funnel.impression ?? 0}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('reportAccepted')}</dt>
              <dd>{report.funnel.accepted ?? 0}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('reportDismissed')}</dt>
              <dd>{report.funnel.dismissed ?? 0}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('reportRevenue')}</dt>
              <dd>{money(report.attributed.revenue)}</dd>
            </div>
            <div>
              <dt className="text-xs text-muted-foreground">{t('reportIncremental')}</dt>
              <dd>
                {report.experiment.incrementalPerOrder === null
                  ? t('reportNoData')
                  : money(report.experiment.incrementalPerOrder)}
              </dd>
            </div>
          </dl>
        </div>
      )}

      <div className="grid gap-3 border-t border-border pt-3">
        <h3 className="text-sm font-semibold">{t('itemsSection')}</h3>
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder={t('searchItems')}
        />
        <ul className="max-h-72 divide-y divide-border overflow-y-auto">
          {shownProducts.map((product) => (
            <li key={product.id} className="flex min-h-11 items-center gap-3 py-1.5 text-sm">
              <span className="min-w-0 flex-1 truncate">{product.name}</span>
              <select
                aria-label={t('managerBadge')}
                value={product.manager_badge ?? ''}
                disabled={!canEditMenu}
                onChange={(event) =>
                  void updateItem(product, { managerBadge: event.target.value || null })
                }
                className="rounded-md border border-input bg-transparent px-1 py-0.5 text-xs"
              >
                <option value="">{t('managerNone')}</option>
                <option value="signature">{t('managerSignature')}</option>
                <option value="chef_choice">{t('managerChefChoice')}</option>
              </select>
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={Boolean(product.sold_out_at)}
                  disabled={!canEditMenu}
                  onChange={(event) => void updateItem(product, { soldOut: event.target.checked })}
                />
                {t('soldOutToggle')}
              </label>
            </li>
          ))}
        </ul>
      </div>

      <div className="grid gap-3 border-t border-border pt-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-semibold">{t('rulesSection')}</h3>
          {canEditMenu && !ruleDraft && (
            <Button variant="ghost" size="sm" onClick={() => setRuleDraft({ ...EMPTY_RULE })}>
              {t('newRule')}
            </Button>
          )}
        </div>
        {!rules.length && !ruleDraft && (
          <p className="text-sm text-muted-foreground">{t('rulesEmpty')}</p>
        )}
        <ul className="divide-y divide-border">
          {rules.map((rule) => (
            <li key={rule.id} className="flex min-h-11 items-center gap-3 py-1.5 text-sm">
              <button
                type="button"
                className="min-w-0 flex-1 truncate text-start"
                disabled={!canEditMenu}
                onClick={() => setRuleDraft({ ...rule })}
              >
                {rule.name} · {t(TYPE_LABEL[rule.type])}
                {rule.status === 'paused' ? ` · ${t('rulePaused')}` : ''}
              </button>
              {canEditMenu && (
                <button
                  type="button"
                  aria-label={t('ruleDelete')}
                  onClick={() => void deleteRule(rule)}
                  className="text-muted-foreground hover:text-destructive"
                >
                  <Trash2 size={18} />
                </button>
              )}
            </li>
          ))}
        </ul>
        {ruleDraft && (
          <div className="grid gap-3 border-t border-border pt-3" data-testid="upsell-rule-form">
            <div className="grid gap-3 sm:grid-cols-3 items-start">
              <label className={fieldClass}>
                {t('ruleName')}
                <Input
                  value={ruleDraft.name}
                  maxLength={80}
                  onChange={(event) => setRuleDraft({ ...ruleDraft, name: event.target.value })}
                />
              </label>
              <label className={fieldClass}>
                {t('ruleType')}
                <select
                  value={ruleDraft.type}
                  onChange={(event) =>
                    setRuleDraft({
                      ...ruleDraft,
                      type: event.target.value as UpsellRuleType,
                      targets: {},
                    })
                  }
                  className="h-11 rounded-md border border-input bg-transparent px-2 text-sm text-foreground"
                >
                  {UPSELL_RULE_TYPES.map((type) => (
                    <option key={type} value={type}>
                      {t(TYPE_LABEL[type])}
                    </option>
                  ))}
                </select>
              </label>
              <label className={fieldClass}>
                {t('rulePriority')}
                <Input
                  type="number"
                  min={0}
                  max={100}
                  value={ruleDraft.priority}
                  onChange={(event) =>
                    setRuleDraft({ ...ruleDraft, priority: Number(event.target.value) })
                  }
                />
              </label>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <MultiSelect
                label={`${t('ruleWhen')} · ${t('ruleProducts')}`}
                options={productOptions}
                value={ruleDraft.sources.productIds ?? []}
                onChange={(ids) =>
                  setRuleDraft({ ...ruleDraft, sources: { ...ruleDraft.sources, productIds: ids } })
                }
              />
              <MultiSelect
                label={`${t('ruleWhen')} · ${t('ruleCategories')}`}
                options={categoryOptions}
                value={ruleDraft.sources.categoryIds ?? []}
                onChange={(ids) =>
                  setRuleDraft({
                    ...ruleDraft,
                    sources: { ...ruleDraft.sources, categoryIds: ids },
                  })
                }
              />
              <MultiSelect
                label={`${t('ruleSuggest')} · ${targetLabel(ruleDraft.type)}`}
                options={targetOptions(ruleDraft.type)}
                value={ruleDraft.targets[targetKey(ruleDraft.type)] ?? []}
                onChange={(ids) =>
                  setRuleDraft({
                    ...ruleDraft,
                    targets: { ...ruleDraft.targets, [targetKey(ruleDraft.type)]: ids },
                  })
                }
              />
              {ruleDraft.type === 'basket_completion' && (
                <MultiSelect
                  label={t('ruleMissingCategory')}
                  options={categoryOptions}
                  value={ruleDraft.targets.categoryIds ?? []}
                  onChange={(ids) =>
                    setRuleDraft({
                      ...ruleDraft,
                      targets: { ...ruleDraft.targets, categoryIds: ids },
                    })
                  }
                />
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <span className="text-xs text-muted-foreground">{t('ruleChannels')}</span>
              {(['pos', 'qr'] as const).map((channel) => {
                const all = !ruleDraft.channels;
                const on = all || ruleDraft.channels!.includes(channel);
                return (
                  <label key={channel} className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={(event) => {
                        const current = all ? ['pos', 'qr'] : [...ruleDraft.channels!];
                        const next = event.target.checked
                          ? [...new Set([...current, channel])]
                          : current.filter((c) => c !== channel);
                        setRuleDraft({
                          ...ruleDraft,
                          channels:
                            next.length === 2 || !next.length ? null : (next as ('pos' | 'qr')[]),
                        });
                      }}
                    />
                    {channel === 'pos' ? t('channelPos') : t('channelQr')}
                  </label>
                );
              })}
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={ruleDraft.status === 'paused'}
                  onChange={(event) =>
                    setRuleDraft({
                      ...ruleDraft,
                      status: event.target.checked ? 'paused' : 'active',
                    })
                  }
                />
                {t('rulePaused')}
              </label>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => void saveRule()}>{t('ruleSave')}</Button>
              <Button variant="ghost" onClick={() => setRuleDraft(null)}>
                {t('close')}
              </Button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}

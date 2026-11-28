import { withinSchedule, type PromotionSchedule } from '../main/lib/promotion-engine';

export const SMART_MENU_SETTINGS_KEY = 'smart_menu_settings';

export const SMART_BADGE_TYPES = [
  'sold_out',
  'limited',
  'signature',
  'chef_choice',
  'new',
  'trending',
  'bestseller',
] as const;
export type SmartBadgeType = (typeof SMART_BADGE_TYPES)[number];

/** Order of precedence: a menu image shows only the first badge that applies. */
export const SMART_BADGE_PRECEDENCE: readonly SmartBadgeType[] = SMART_BADGE_TYPES;

export const MANAGER_BADGES = ['signature', 'chef_choice'] as const;
export type ManagerBadge = (typeof MANAGER_BADGES)[number];

export const SMART_BADGE_LABELS: Readonly<
  Record<Exclude<SmartBadgeType, 'bestseller'>, { th: string; en: string }>
> = Object.freeze({
  sold_out: { th: 'หมด', en: 'Sold out' },
  limited: { th: 'เหลือน้อย', en: 'Limited' },
  signature: { th: 'ซิกเนเจอร์', en: 'Signature' },
  chef_choice: { th: 'เชฟแนะนำ', en: "Chef's choice" },
  new: { th: 'เมนูใหม่', en: 'New' },
  trending: { th: 'กำลังฮิต', en: 'Trending' },
});

export const UPSELL_RULE_TYPES = [
  'addon',
  'cross_sell',
  'upgrade',
  'complementary',
  'basket_completion',
] as const;
export type UpsellRuleType = (typeof UPSELL_RULE_TYPES)[number];

export const RECOMMENDATION_EVENT_KINDS = [
  'exposure',
  'impression',
  'click',
  'accepted',
  'dismissed',
  'removed',
] as const;
export type RecommendationEventKind = (typeof RECOMMENDATION_EVENT_KINDS)[number];

export interface SmartMenuSettings {
  enabled: boolean;
  trending: {
    enabled: boolean;
    lookbackDays: number;
    minimumGrowthPercent: number;
    minimumPreviousQuantity: number;
    minimumCurrentQuantity: number;
    maximumRank: number;
  };
  newMenu: { enabled: boolean; days: number };
  signature: { enabled: boolean };
  limited: { enabled: boolean; maximumQuantity: number };
  soldOut: { enabled: boolean };
  upselling: {
    enabled: boolean;
    tableAware: boolean;
    maximumRecommendations: number;
    maximumPopupsPerSession: number;
    cooldownMinutes: number;
    showOnStaffMenu: boolean;
    showOnQrOrdering: boolean;
  };
  frequentlyBoughtTogether: {
    enabled: boolean;
    lookbackDays: number;
    minimumPairCount: number;
    minimumSupport: number;
    minimumConfidence: number;
    minimumLift: number;
    maximumRecommendations: number;
    excludedProductIds: string[];
    excludedCategoryIds: string[];
  };
  weights: { rule: number; lift: number; confidence: number; popularity: number; margin: number };
  experiment: { enabled: boolean; treatmentPercent: number };
}

export const DEFAULT_SMART_MENU_SETTINGS: Readonly<SmartMenuSettings> = Object.freeze({
  enabled: true,
  trending: {
    enabled: true,
    lookbackDays: 7,
    minimumGrowthPercent: 30,
    minimumPreviousQuantity: 20,
    minimumCurrentQuantity: 30,
    maximumRank: 5,
  },
  newMenu: { enabled: true, days: 14 },
  signature: { enabled: true },
  limited: { enabled: true, maximumQuantity: 5 },
  soldOut: { enabled: true },
  upselling: {
    enabled: true,
    tableAware: true,
    maximumRecommendations: 3,
    maximumPopupsPerSession: 2,
    cooldownMinutes: 5,
    showOnStaffMenu: true,
    showOnQrOrdering: true,
  },
  frequentlyBoughtTogether: {
    enabled: true,
    lookbackDays: 30,
    minimumPairCount: 20,
    minimumSupport: 0.005,
    minimumConfidence: 0.2,
    minimumLift: 1.2,
    maximumRecommendations: 3,
    excludedProductIds: [],
    excludedCategoryIds: [],
  },
  weights: { rule: 1, lift: 0.6, confidence: 0.4, popularity: 0.2, margin: 0 },
  experiment: { enabled: false, treatmentPercent: 50 },
});

type Field =
  | { kind: 'bool' }
  | { kind: 'int'; min: number; max: number }
  | { kind: 'num'; min: number; max: number }
  | { kind: 'ids' };

const FIELDS: Record<string, Field> = {
  enabled: { kind: 'bool' },
  'trending.enabled': { kind: 'bool' },
  'trending.lookbackDays': { kind: 'int', min: 1, max: 45 },
  'trending.minimumGrowthPercent': { kind: 'num', min: 1, max: 1000 },
  'trending.minimumPreviousQuantity': { kind: 'int', min: 1, max: 100_000 },
  'trending.minimumCurrentQuantity': { kind: 'int', min: 1, max: 100_000 },
  'trending.maximumRank': { kind: 'int', min: 1, max: 10 },
  'newMenu.enabled': { kind: 'bool' },
  'newMenu.days': { kind: 'int', min: 1, max: 90 },
  'signature.enabled': { kind: 'bool' },
  'limited.enabled': { kind: 'bool' },
  'limited.maximumQuantity': { kind: 'int', min: 1, max: 100 },
  'soldOut.enabled': { kind: 'bool' },
  'upselling.enabled': { kind: 'bool' },
  'upselling.tableAware': { kind: 'bool' },
  'upselling.maximumRecommendations': { kind: 'int', min: 1, max: 6 },
  'upselling.maximumPopupsPerSession': { kind: 'int', min: 0, max: 10 },
  'upselling.cooldownMinutes': { kind: 'int', min: 0, max: 240 },
  'upselling.showOnStaffMenu': { kind: 'bool' },
  'upselling.showOnQrOrdering': { kind: 'bool' },
  'frequentlyBoughtTogether.enabled': { kind: 'bool' },
  'frequentlyBoughtTogether.lookbackDays': { kind: 'int', min: 7, max: 180 },
  'frequentlyBoughtTogether.minimumPairCount': { kind: 'int', min: 1, max: 100_000 },
  'frequentlyBoughtTogether.minimumSupport': { kind: 'num', min: 0, max: 1 },
  'frequentlyBoughtTogether.minimumConfidence': { kind: 'num', min: 0, max: 1 },
  'frequentlyBoughtTogether.minimumLift': { kind: 'num', min: 0, max: 100 },
  'frequentlyBoughtTogether.maximumRecommendations': { kind: 'int', min: 1, max: 6 },
  'frequentlyBoughtTogether.excludedProductIds': { kind: 'ids' },
  'frequentlyBoughtTogether.excludedCategoryIds': { kind: 'ids' },
  'weights.rule': { kind: 'num', min: 0, max: 10 },
  'weights.lift': { kind: 'num', min: 0, max: 10 },
  'weights.confidence': { kind: 'num', min: 0, max: 10 },
  'weights.popularity': { kind: 'num', min: 0, max: 10 },
  'weights.margin': { kind: 'num', min: 0, max: 10 },
  'experiment.enabled': { kind: 'bool' },
  'experiment.treatmentPercent': { kind: 'int', min: 0, max: 100 },
};

function readPath(source: unknown, path: string): unknown {
  let value: unknown = source;
  for (const part of path.split('.')) {
    if (!value || typeof value !== 'object') return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function writePath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split('.');
  let node = target;
  for (const part of parts.slice(0, -1)) node = node[part] as Record<string, unknown>;
  node[parts[parts.length - 1]] = value;
}

function cleanField(field: Field, value: unknown): unknown {
  if (field.kind === 'bool') return typeof value === 'boolean' ? value : undefined;
  if (field.kind === 'ids') {
    if (!Array.isArray(value) || value.length > 500) return undefined;
    const ids = value.filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 128);
    return ids.length === value.length ? [...new Set(ids as string[])].sort() : undefined;
  }
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < field.min || n > field.max) {
    return undefined;
  }
  return field.kind === 'int' && !Number.isInteger(n) ? undefined : n;
}

export type SmartMenuSettingsResult =
  | { ok: true; settings: SmartMenuSettings }
  | { ok: false; field: string };

function cloneSettings(settings: SmartMenuSettings): SmartMenuSettings {
  return JSON.parse(JSON.stringify(settings)) as SmartMenuSettings;
}

/** Validates a full or partial (nested) update on top of `base`; the first bad field is named. */
export function normalizeSmartMenuSettings(
  input: unknown,
  base: SmartMenuSettings = DEFAULT_SMART_MENU_SETTINGS,
): SmartMenuSettingsResult {
  const next = cloneSettings(base);
  for (const [path, field] of Object.entries(FIELDS)) {
    const raw = readPath(input, path);
    if (raw === undefined) continue;
    const value = cleanField(field, raw);
    if (value === undefined) return { ok: false, field: path };
    writePath(next as unknown as Record<string, unknown>, path, value);
  }
  return { ok: true, settings: next };
}

/** Stored settings; anything unreadable or invalid falls back to its default. */
export function parseStoredSmartMenuSettings(value: string | null | undefined): SmartMenuSettings {
  let parsed: unknown = null;
  try {
    parsed = value ? JSON.parse(value) : null;
  } catch {
    parsed = null;
  }
  const next = cloneSettings(DEFAULT_SMART_MENU_SETTINGS);
  for (const [path, field] of Object.entries(FIELDS)) {
    const value = cleanField(field, readPath(parsed, path));
    if (value !== undefined) writePath(next as unknown as Record<string, unknown>, path, value);
  }
  return next;
}

/** Thai label for a Thai menu, English for every other language. */
export function smartBadgeLabel(
  type: SmartBadgeType,
  locale: string,
  bestseller?: { label_th: string; label_en: string } | null,
): string {
  const thai = locale.split('-')[0].toLowerCase() === 'th';
  if (type === 'bestseller') {
    return thai ? (bestseller?.label_th ?? 'เมนูขายดี') : (bestseller?.label_en ?? 'Bestseller');
  }
  return thai ? SMART_BADGE_LABELS[type].th : SMART_BADGE_LABELS[type].en;
}

export interface BadgeFacts {
  soldOut: boolean;
  /** Units left when stock is tracked; null when it is not. */
  available: number | null;
  managerBadge: ManagerBadge | null;
  isNew: boolean;
  trending: boolean;
  bestseller: boolean;
}

/** The one badge a menu image shows, or null. */
export function primaryBadge(
  facts: BadgeFacts,
  settings: SmartMenuSettings,
  bestsellerEnabled: boolean,
): SmartBadgeType | null {
  if (settings.soldOut.enabled && facts.soldOut) return 'sold_out';
  if (!settings.enabled) return bestsellerEnabled && facts.bestseller ? 'bestseller' : null;
  if (
    settings.limited.enabled &&
    facts.available !== null &&
    facts.available >= 1 &&
    facts.available <= settings.limited.maximumQuantity
  ) {
    return 'limited';
  }
  if (settings.signature.enabled && facts.managerBadge) return facts.managerBadge;
  if (settings.newMenu.enabled && facts.isNew) return 'new';
  if (settings.trending.enabled && facts.trending) return 'trending';
  if (bestsellerEnabled && facts.bestseller) return 'bestseller';
  return null;
}

/** Stable 0-99 bucket for A/B splits; the same session always lands in the same bucket. */
export function experimentBucket(sessionKey: string): number {
  let hash = 2166136261;
  for (let index = 0; index < sessionKey.length; index++) {
    hash ^= sessionKey.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 100;
}

export function inTreatment(sessionKey: string, settings: SmartMenuSettings): boolean {
  if (!settings.experiment.enabled) return true;
  return experimentBucket(sessionKey) < settings.experiment.treatmentPercent;
}

// ---- Recommendation resolver (pure; runs on the POS, the Server App and the Cloud page) ----

export interface UpsellRule {
  id: string;
  type: UpsellRuleType;
  priority: number;
  sources: { productIds?: string[]; categoryIds?: string[]; tags?: string[] };
  /** Products, variants or add-ons to suggest; basket completion names the missing category. */
  targets: {
    productIds?: string[];
    variantIds?: string[];
    addonIds?: string[];
    categoryIds?: string[];
  };
  channels?: ('pos' | 'qr')[];
  schedule?: PromotionSchedule;
  startsAt?: string | null;
  endsAt?: string | null;
}

export interface ResolverProduct {
  id: string;
  category_id: string | null;
  price: number;
  tags?: string[];
  soldOut?: boolean;
  bestseller?: boolean;
  /** Price minus known cost; omitted when the cost is not known. */
  margin?: number;
  variants?: { id: string; price: number }[];
  addonGroups?: { id: string; maxSelection: number | null; addonIds: string[] }[];
}

export interface ResolverLine {
  productId: string;
  variantId?: string | null;
  addonIds?: string[];
}

/** A related item and its precomputed 0-1 strength; menus never receive counts or lift. */
export interface FbtLink {
  productId: string;
  score: number;
}

export interface ResolverInput {
  products: ResolverProduct[];
  rules: UpsellRule[];
  fbt: Record<string, FbtLink[]>;
  settings: SmartMenuSettings;
  cart: ResolverLine[];
  /** Lines already sent for this table/order; used only when table-aware. */
  confirmed?: ResolverLine[];
  channel: 'pos' | 'qr';
  nowUtc: string;
  timezone: string;
  dismissed?: string[];
}

export interface Recommendation {
  key: string;
  type: UpsellRuleType | 'frequently_bought_together';
  productId: string;
  variantId?: string;
  addonId?: string;
  sourceProductId: string | null;
  ruleId: string | null;
  score: number;
}

function candidateKey(productId: string, variantId?: string, addonId?: string): string {
  return [productId, variantId ?? '', addonId ?? ''].join(':');
}

function ruleActive(rule: UpsellRule, input: ResolverInput): boolean {
  if (rule.channels?.length && !rule.channels.includes(input.channel)) return false;
  if (rule.startsAt && input.nowUtc < rule.startsAt) return false;
  if (rule.endsAt && input.nowUtc >= rule.endsAt) return false;
  if (rule.schedule && !withinSchedule(input.nowUtc, input.timezone, rule.schedule)) return false;
  return true;
}

/**
 * Filters, deduplicates and ranks suggestions for the current cart. Never adds anything to the
 * cart; any bad input yields an empty list so ordering carries on.
 */
export function resolveRecommendations(input: ResolverInput): Recommendation[] {
  try {
    const { settings } = input;
    if (!settings.upselling.enabled) return [];
    const products = new Map(input.products.map((product) => [product.id, product]));
    const context = [
      ...input.cart,
      ...(settings.upselling.tableAware ? (input.confirmed ?? []) : []),
    ].filter((line) => products.has(line.productId));
    if (!context.length) return [];
    const inContext = new Set(context.map((line) => line.productId));
    const contextCategories = new Set(
      context.map((line) => products.get(line.productId)?.category_id ?? ''),
    );
    const cartLines = input.cart.filter((line) => products.has(line.productId));
    const dismissed = new Set(input.dismissed ?? []);
    const excludedProducts = new Set(settings.frequentlyBoughtTogether.excludedProductIds);
    const excludedCategories = new Set(settings.frequentlyBoughtTogether.excludedCategoryIds);
    const best = new Map<string, Recommendation>();
    const offer = (candidate: Recommendation) => {
      if (dismissed.has(candidate.key)) return;
      const current = best.get(candidate.key);
      if (
        !current ||
        candidate.score > current.score ||
        (candidate.score === current.score && (candidate.ruleId ?? '') < (current.ruleId ?? ''))
      ) {
        best.set(candidate.key, candidate);
      }
    };
    const sellable = (product: ResolverProduct | undefined): product is ResolverProduct =>
      Boolean(product && !product.soldOut);
    const popularity = (product: ResolverProduct) =>
      product.bestseller ? settings.weights.popularity : 0;
    const margin = (product: ResolverProduct) => {
      if (product.margin === undefined || product.price <= 0) return 0;
      return settings.weights.margin * Math.max(0, Math.min(1, product.margin / product.price));
    };

    for (const rule of input.rules) {
      if (!ruleActive(rule, input)) continue;
      const sources = context.filter((line) => {
        const product = products.get(line.productId)!;
        return (
          rule.sources.productIds?.includes(product.id) ||
          (product.category_id !== null &&
            rule.sources.categoryIds?.includes(product.category_id)) ||
          rule.sources.tags?.some((tag) => product.tags?.includes(tag))
        );
      });
      if (!sources.length) continue;
      const source = sources[0];
      const base = settings.weights.rule * (Math.max(0, Math.min(100, rule.priority)) / 100);
      if (rule.type === 'addon') {
        for (const line of cartLines.filter((cartLine) => sources.includes(cartLine))) {
          const product = products.get(line.productId)!;
          if (!sellable(product)) continue;
          const chosen = new Set(line.addonIds ?? []);
          for (const addonId of rule.targets.addonIds ?? []) {
            if (chosen.has(addonId)) continue;
            const group = product.addonGroups?.find((g) => g.addonIds.includes(addonId));
            if (!group) continue;
            const used = group.addonIds.filter((id) => chosen.has(id)).length;
            if (group.maxSelection !== null && used >= group.maxSelection) continue;
            offer({
              key: candidateKey(product.id, line.variantId ?? undefined, addonId),
              type: 'addon',
              productId: product.id,
              ...(line.variantId ? { variantId: line.variantId } : {}),
              addonId,
              sourceProductId: product.id,
              ruleId: rule.id,
              score: base,
            });
          }
        }
        continue;
      }
      if (rule.type === 'upgrade') {
        for (const line of cartLines.filter((cartLine) => sources.includes(cartLine))) {
          const product = products.get(line.productId)!;
          const current = product.variants?.find((variant) => variant.id === line.variantId);
          for (const variantId of rule.targets.variantIds ?? []) {
            const variant = product.variants?.find((v) => v.id === variantId);
            if (!variant || variant.id === line.variantId || !sellable(product)) continue;
            if (current && variant.price <= current.price) continue;
            offer({
              key: candidateKey(product.id, variant.id),
              type: 'upgrade',
              productId: product.id,
              variantId: variant.id,
              sourceProductId: product.id,
              ruleId: rule.id,
              score: base,
            });
          }
        }
        continue;
      }
      if (rule.type === 'basket_completion') {
        const missing = (rule.targets.categoryIds ?? []).filter((id) => !contextCategories.has(id));
        if (!missing.length) continue;
      }
      for (const productId of rule.targets.productIds ?? []) {
        const target = products.get(productId);
        if (!sellable(target) || inContext.has(productId)) continue;
        if (
          rule.type === 'basket_completion' &&
          target.category_id !== null &&
          contextCategories.has(target.category_id)
        ) {
          continue;
        }
        offer({
          key: candidateKey(productId),
          type: rule.type,
          productId,
          sourceProductId: source.productId,
          ruleId: rule.id,
          score: base + popularity(target) + margin(target),
        });
      }
    }

    if (settings.frequentlyBoughtTogether.enabled) {
      for (const productId of inContext) {
        for (const link of input.fbt[productId] ?? []) {
          const target = products.get(link.productId);
          if (!sellable(target) || inContext.has(link.productId)) continue;
          if (excludedProducts.has(target.id)) continue;
          if (target.category_id !== null && excludedCategories.has(target.category_id)) continue;
          offer({
            key: candidateKey(link.productId),
            type: 'frequently_bought_together',
            productId: link.productId,
            sourceProductId: productId,
            ruleId: null,
            score: link.score + popularity(target) + margin(target),
          });
        }
      }
    }

    return [...best.values()]
      .sort((a, b) => b.score - a.score || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, settings.upselling.maximumRecommendations);
  } catch {
    return [];
  }
}

/** Customer popups: at most N per session and none inside the cooldown. */
export function popupAllowed(shown: number[], nowMs: number, settings: SmartMenuSettings): boolean {
  if (shown.length >= settings.upselling.maximumPopupsPerSession) return false;
  const last = shown.length ? Math.max(...shown) : null;
  return last === null || nowMs - last >= settings.upselling.cooldownMinutes * 60_000;
}

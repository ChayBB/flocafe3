import {
  DEFAULT_SMART_MENU_SETTINGS,
  inTreatment,
  popupAllowed,
  resolveRecommendations,
  smartBadgeLabel,
  type FbtLink,
  type Recommendation,
  type RecommendationEventKind,
  type ResolverLine,
  type ResolverProduct,
  type SmartBadgeType,
  type SmartMenuSettings,
  type UpsellRule,
} from '@shared/smart-menu';
import type { BestsellerBadgeConfig } from '@shared/bestseller';
import type { Product } from '@/lib/types';

/** What a menu receives from the POS or the Cloud: badges, related items, rules, public limits. */
export interface SmartMenuMeta {
  badges?: Record<string, SmartBadgeType>;
  bestseller_badge?: BestsellerBadgeConfig | null;
  settings?: {
    upselling?: Partial<SmartMenuSettings['upselling']>;
    frequentlyBoughtTogether?: { enabled?: boolean };
    experiment?: SmartMenuSettings['experiment'];
  };
  fbt?: Record<string, FbtLink[]>;
  rules?: UpsellRule[];
  timezone?: string;
}

export function readSmartMenuMeta(value: unknown): SmartMenuMeta | null {
  return value && typeof value === 'object' ? (value as SmartMenuMeta) : null;
}

export function settingsFromMeta(meta: SmartMenuMeta | null): SmartMenuSettings {
  const base: SmartMenuSettings = JSON.parse(JSON.stringify(DEFAULT_SMART_MENU_SETTINGS));
  if (!meta?.settings) return { ...base, upselling: { ...base.upselling, enabled: false } };
  return {
    ...base,
    upselling: { ...base.upselling, ...meta.settings.upselling },
    frequentlyBoughtTogether: {
      ...base.frequentlyBoughtTogether,
      enabled: meta.settings.frequentlyBoughtTogether?.enabled ?? false,
    },
    experiment: meta.settings.experiment ?? base.experiment,
  };
}

export function smartBadgesGrid(
  meta: SmartMenuMeta | null,
  locale: string,
  types?: Record<string, SmartBadgeType>,
) {
  if (!meta) return null;
  return {
    types: types ?? meta.badges,
    label: (type: SmartBadgeType) => smartBadgeLabel(type, locale, meta.bestseller_badge),
    bestsellerStyle: meta.bestseller_badge?.style ?? 'corner_ribbon',
  };
}

function resolverProducts(
  products: Product[],
  badges: Record<string, SmartBadgeType>,
): ResolverProduct[] {
  return products.map((product) => ({
    id: product.id,
    category_id: product.category_id ?? null,
    price: Number(product.price) || 0,
    tags: Array.isArray(product.tags) ? product.tags : undefined,
    soldOut: (badges[product.id] ?? product.smart_badge) === 'sold_out',
    bestseller: (badges[product.id] ?? product.smart_badge) === 'bestseller',
    variants: product.variants?.map((variant) => ({
      id: variant.id,
      price: Number(variant.price) || 0,
    })),
    addonGroups: product.addon_groups?.map((group) => ({
      id: group.id,
      maxSelection: group.max_selection ? group.max_selection : null,
      addonIds: (group.addons ?? []).map((addon) => addon.id),
    })),
  }));
}

function utcNow(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

export interface Suggestion {
  recommendation: Recommendation;
  product: Product;
}

/** Suggestions for the cart; an empty list whenever the data is missing or the session is control. */
export function suggestFor(options: {
  meta: SmartMenuMeta | null;
  products: Product[];
  cart: ResolverLine[];
  confirmed?: ResolverLine[];
  channel: 'pos' | 'qr';
  sessionKey: string;
  dismissed?: string[];
}): Suggestion[] {
  const { meta } = options;
  if (!meta) return [];
  const settings = settingsFromMeta(meta);
  if (!settings.upselling.enabled || !inTreatment(options.sessionKey, settings)) return [];
  const byId = new Map(options.products.map((product) => [product.id, product]));
  const badges = meta.badges ?? {};
  return resolveRecommendations({
    products: resolverProducts(options.products, badges),
    rules: meta.rules ?? [],
    fbt: meta.fbt ?? {},
    settings,
    cart: options.cart,
    confirmed: options.confirmed,
    channel: options.channel,
    nowUtc: utcNow(),
    timezone: meta.timezone ?? 'Asia/Bangkok',
    dismissed: options.dismissed,
  }).flatMap((recommendation) => {
    const product = byId.get(recommendation.productId);
    return product ? [{ recommendation, product }] : [];
  });
}

function randomId(prefix: string): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return `${prefix}_${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

export const newRecommendationId = () => randomId('rec');
export const newSessionKey = (prefix: string) => randomId(prefix);

const pending = new Map<string, { id: string; at: number }>();
const PENDING_MS = 10 * 60_000;

/** Remembers which suggestion opened an item, so the cart line it becomes carries its ID. */
export function markPendingRecommendation(productId: string, recommendationId: string): void {
  pending.set(productId, { id: recommendationId, at: Date.now() });
}

export function takePendingRecommendation(productId: string): string | undefined {
  const entry = pending.get(productId);
  pending.delete(productId);
  return entry && Date.now() - entry.at < PENDING_MS ? entry.id : undefined;
}

export interface SuggestionEvent {
  event_id: string;
  kind: RecommendationEventKind;
  recommendation_id?: string;
  recommendation_type?: string;
  rule_id?: string;
  source_product_id?: string;
  target_product_id?: string;
  surface?: string;
  session_key?: string;
  order_id?: string;
}

/** Batches events and sends them in the background; a failed send is retried once, then dropped. */
export function createEventQueue(send: (events: SuggestionEvent[]) => Promise<unknown>) {
  const queue: SuggestionEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  const seen = new Set<string>();
  const flush = () => {
    timer = null;
    const batch = queue.splice(0, 50);
    if (!batch.length) return;
    send(batch).catch(() => send(batch).catch(() => undefined));
    if (queue.length) timer = setTimeout(flush, 1000);
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flush);
  }
  return {
    /** `once` drops repeats of the same key, e.g. one impression per suggestion and session. */
    push(event: Omit<SuggestionEvent, 'event_id'>, once?: string) {
      if (once) {
        if (seen.has(once)) return;
        seen.add(once);
      }
      queue.push({ ...event, event_id: randomId('ev') });
      if (!timer) timer = setTimeout(flush, 4000);
    },
    flush,
  };
}

export function eventFields(suggestion: Suggestion, recommendationId: string) {
  const { recommendation } = suggestion;
  return {
    recommendation_id: recommendationId,
    recommendation_type: recommendation.type,
    ...(recommendation.ruleId ? { rule_id: recommendation.ruleId } : {}),
    ...(recommendation.sourceProductId
      ? { source_product_id: recommendation.sourceProductId }
      : {}),
    target_product_id: recommendation.productId,
  };
}

const POPUP_KEY = 'flocafe-suggestion-popups';

/** Customer popups shown this session, as timestamps; kept per browser tab. */
export function popupsShown(sessionKey: string): number[] {
  try {
    const stored = JSON.parse(sessionStorage.getItem(POPUP_KEY) ?? '{}') as Record<
      string,
      number[]
    >;
    return Array.isArray(stored[sessionKey]) ? stored[sessionKey] : [];
  } catch {
    return [];
  }
}

export function mayShowPopup(meta: SmartMenuMeta | null, sessionKey: string): boolean {
  return popupAllowed(popupsShown(sessionKey), Date.now(), settingsFromMeta(meta));
}

export function recordPopup(sessionKey: string): void {
  try {
    const stored = JSON.parse(sessionStorage.getItem(POPUP_KEY) ?? '{}') as Record<
      string,
      number[]
    >;
    stored[sessionKey] = [...(stored[sessionKey] ?? []), Date.now()];
    sessionStorage.setItem(POPUP_KEY, JSON.stringify(stored));
  } catch {
    // Storage blocked: the popup still shows; the limit only lasts for this page.
  }
}

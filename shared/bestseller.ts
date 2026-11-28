export const BESTSELLER_SETTINGS_KEY = 'bestseller_settings';

export const BESTSELLER_BADGE_STYLES = [
  'corner_ribbon',
  'flame_pill',
  'crown_badge',
  'gold_ribbon',
  'minimal_pill',
] as const;
export type BestsellerBadgeStyle = (typeof BESTSELLER_BADGE_STYLES)[number];

export const BESTSELLER_RANKING_SCOPES = ['category', 'store'] as const;
export const BESTSELLER_MAXIMUM_RANKS = [3, 5, 10] as const;
export const BESTSELLER_LOOKBACK_DAYS = { min: 1, max: 90 } as const;
export const BESTSELLER_MINIMUM_QUANTITY = { min: 1, max: 100_000 } as const;
export const BESTSELLER_LABEL_MAX_LENGTH = 24;
export const BESTSELLER_EXCLUSION_MAX = 500;

export interface BestsellerSettings {
  enabled: boolean;
  lookbackDays: number;
  minimumQuantity: number;
  maximumRank: (typeof BESTSELLER_MAXIMUM_RANKS)[number];
  rankingScope: (typeof BESTSELLER_RANKING_SCOPES)[number];
  dataSource: 'paid_bills';
  autoRefresh: boolean;
  refreshTime: string;
  badgeStyle: BestsellerBadgeStyle;
  badgePosition: 'top_left';
  badgeLabelTh: string;
  badgeLabelEn: string;
  showOnCustomerMenu: boolean;
  showOnQrOrdering: boolean;
  showOnStaffMenu: boolean;
  /** Staples such as rice, ice or towels that should never get the badge. */
  excludedProductIds: string[];
  excludedCategoryIds: string[];
}

export const DEFAULT_BESTSELLER_SETTINGS: Readonly<BestsellerSettings> = Object.freeze({
  enabled: true,
  lookbackDays: 7,
  minimumQuantity: 50,
  maximumRank: 5,
  rankingScope: 'category',
  dataSource: 'paid_bills',
  autoRefresh: true,
  refreshTime: '06:00',
  badgeStyle: 'corner_ribbon',
  badgePosition: 'top_left',
  badgeLabelTh: 'เมนูขายดี',
  badgeLabelEn: 'Bestseller',
  showOnCustomerMenu: true,
  showOnQrOrdering: true,
  showOnStaffMenu: false,
  excludedProductIds: [],
  excludedCategoryIds: [],
});

/** What a menu needs to draw the badge; never carries sales quantities. */
export interface BestsellerBadgeConfig {
  style: BestsellerBadgeStyle;
  position: 'top_left';
  label_th: string;
  label_en: string;
}

export type BestsellerSettingsResult =
  | { ok: true; settings: BestsellerSettings }
  | { ok: false; field: keyof BestsellerSettings };

const REFRESH_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function intIn(value: unknown, min: number, max: number): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function label(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && Array.from(trimmed).length <= BESTSELLER_LABEL_MAX_LENGTH ? trimmed : null;
}

function idList(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > BESTSELLER_EXCLUSION_MAX) return null;
  if (!value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128))
    return null;
  return [...new Set(value as string[])].sort();
}

/** Validates a full or partial update on top of `base`; the first invalid field is reported. */
export function normalizeBestsellerSettings(
  input: unknown,
  base: BestsellerSettings = DEFAULT_BESTSELLER_SETTINGS,
): BestsellerSettingsResult {
  const raw = input && typeof input === 'object' ? (input as Record<string, unknown>) : {};
  const next: BestsellerSettings = { ...base };
  const has = (key: keyof BestsellerSettings) =>
    Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined;

  for (const key of [
    'enabled',
    'autoRefresh',
    'showOnCustomerMenu',
    'showOnQrOrdering',
    'showOnStaffMenu',
  ] as const) {
    if (!has(key)) continue;
    if (typeof raw[key] !== 'boolean') return { ok: false, field: key };
    next[key] = raw[key] as boolean;
  }
  if (has('lookbackDays')) {
    const v = intIn(raw.lookbackDays, BESTSELLER_LOOKBACK_DAYS.min, BESTSELLER_LOOKBACK_DAYS.max);
    if (v === null) return { ok: false, field: 'lookbackDays' };
    next.lookbackDays = v;
  }
  if (has('minimumQuantity')) {
    const v = intIn(
      raw.minimumQuantity,
      BESTSELLER_MINIMUM_QUANTITY.min,
      BESTSELLER_MINIMUM_QUANTITY.max,
    );
    if (v === null) return { ok: false, field: 'minimumQuantity' };
    next.minimumQuantity = v;
  }
  if (has('maximumRank')) {
    const v = intIn(raw.maximumRank, 1, 100);
    if (v === null || !(BESTSELLER_MAXIMUM_RANKS as readonly number[]).includes(v)) {
      return { ok: false, field: 'maximumRank' };
    }
    next.maximumRank = v as BestsellerSettings['maximumRank'];
  }
  if (has('rankingScope')) {
    if (!(BESTSELLER_RANKING_SCOPES as readonly unknown[]).includes(raw.rankingScope)) {
      return { ok: false, field: 'rankingScope' };
    }
    next.rankingScope = raw.rankingScope as BestsellerSettings['rankingScope'];
  }
  if (has('dataSource') && raw.dataSource !== 'paid_bills')
    return { ok: false, field: 'dataSource' };
  if (has('refreshTime')) {
    if (typeof raw.refreshTime !== 'string' || !REFRESH_TIME.test(raw.refreshTime)) {
      return { ok: false, field: 'refreshTime' };
    }
    next.refreshTime = raw.refreshTime;
  }
  if (has('badgeStyle')) {
    if (!(BESTSELLER_BADGE_STYLES as readonly unknown[]).includes(raw.badgeStyle)) {
      return { ok: false, field: 'badgeStyle' };
    }
    next.badgeStyle = raw.badgeStyle as BestsellerBadgeStyle;
  }
  if (has('badgePosition') && raw.badgePosition !== 'top_left') {
    return { ok: false, field: 'badgePosition' };
  }
  for (const key of ['badgeLabelTh', 'badgeLabelEn'] as const) {
    if (!has(key)) continue;
    const v = label(raw[key]);
    if (v === null) return { ok: false, field: key };
    next[key] = v;
  }
  for (const key of ['excludedProductIds', 'excludedCategoryIds'] as const) {
    if (!has(key)) continue;
    const v = idList(raw[key]);
    if (v === null) return { ok: false, field: key };
    next[key] = v;
  }
  return { ok: true, settings: next };
}

/** Stored settings, with anything unreadable or invalid falling back to its default. */
export function parseStoredBestsellerSettings(
  value: string | null | undefined,
): BestsellerSettings {
  let parsed: unknown = null;
  try {
    parsed = value ? JSON.parse(value) : null;
  } catch {
    parsed = null;
  }
  const raw = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  const settings: BestsellerSettings = { ...DEFAULT_BESTSELLER_SETTINGS };
  for (const key of Object.keys(DEFAULT_BESTSELLER_SETTINGS) as (keyof BestsellerSettings)[]) {
    if (!(key in raw)) continue;
    const one = normalizeBestsellerSettings({ [key]: raw[key] }, settings);
    if (one.ok) Object.assign(settings, one.settings);
  }
  return settings;
}

export function bestsellerBadgeConfig(settings: BestsellerSettings): BestsellerBadgeConfig {
  return {
    style: settings.badgeStyle,
    position: settings.badgePosition,
    label_th: settings.badgeLabelTh,
    label_en: settings.badgeLabelEn,
  };
}

/** Thai label for a Thai menu, English for every other language. */
export function bestsellerLabel(badge: BestsellerBadgeConfig, locale: string): string {
  return locale.split('-')[0].toLowerCase() === 'th' ? badge.label_th : badge.label_en;
}

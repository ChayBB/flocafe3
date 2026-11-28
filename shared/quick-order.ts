/** Quick Order strip on the Server App menu: store settings and each staff member's own pins. */

export const QUICK_ORDER_SETTINGS_KEY = 'quick_order_settings';

export const QUICK_ORDER_PANEL_STATES = ['closed', 'open', 'pinned'] as const;
export type QuickOrderPanelState = (typeof QUICK_ORDER_PANEL_STATES)[number];

export const QUICK_ORDER_TABS = ['pinned', 'frequent', 'recent'] as const;
export type QuickOrderTab = (typeof QUICK_ORDER_TABS)[number];

export interface QuickOrderSettings {
  enabled: boolean;
  stickyEnabled: boolean;
  rememberPanelState: boolean;
  personalPinsEnabled: boolean;
  frequent: { enabled: boolean; limit: number; lookbackDays: number };
  recent: { enabled: boolean; limit: number };
  maxPinnedItems: number;
  member: { showButtonWhenPinned: boolean; enabled: boolean };
  /** The store's default pins, set by a manager; staff start from these until they pin their own. */
  storePins: string[];
}

export const DEFAULT_QUICK_ORDER_SETTINGS: QuickOrderSettings = {
  enabled: true,
  stickyEnabled: true,
  rememberPanelState: true,
  personalPinsEnabled: true,
  frequent: { enabled: true, limit: 10, lookbackDays: 7 },
  recent: { enabled: true, limit: 10 },
  maxPinnedItems: 24,
  member: { showButtonWhenPinned: true, enabled: false },
  storePins: [],
};

export interface QuickOrderPrefs {
  panelState: QuickOrderPanelState;
  lastTab: QuickOrderTab;
  /** Null until the staff member pins something; the store's pins show until then. */
  pins: string[] | null;
}

export const DEFAULT_QUICK_ORDER_PREFS: QuickOrderPrefs = {
  panelState: 'closed',
  lastTab: 'pinned',
  pins: null,
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function int(value: unknown, fallback: number, min: number, max: number): number | null {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    return null;
  }
  return value;
}

/** Product ids in order, without blanks or repeats, cut to `max`. */
export function cleanProductIds(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const ids: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string' && typeof entry !== 'number') return null;
    const id = String(entry).trim();
    if (!id || id.length > 64 || ids.includes(id)) continue;
    ids.push(id);
  }
  return ids.slice(0, max);
}

export type QuickOrderSettingsResult =
  | { ok: true; settings: QuickOrderSettings }
  | { ok: false; field: string };

/** Applies a partial update on top of `before`; any out-of-range value rejects the whole update. */
export function normalizeQuickOrderSettings(
  input: unknown,
  before: QuickOrderSettings = DEFAULT_QUICK_ORDER_SETTINGS,
): QuickOrderSettingsResult {
  const raw = isObject(input) ? input : {};
  const frequentRaw = isObject(raw.frequent) ? raw.frequent : {};
  const recentRaw = isObject(raw.recent) ? raw.recent : {};
  const memberRaw = isObject(raw.member) ? raw.member : {};
  const maxPinnedItems = int(raw.maxPinnedItems, before.maxPinnedItems, 1, 48);
  if (maxPinnedItems === null) return { ok: false, field: 'maxPinnedItems' };
  const frequentLimit = int(frequentRaw.limit, before.frequent.limit, 1, 20);
  if (frequentLimit === null) return { ok: false, field: 'frequent.limit' };
  const lookbackDays = int(frequentRaw.lookbackDays, before.frequent.lookbackDays, 1, 30);
  if (lookbackDays === null) return { ok: false, field: 'frequent.lookbackDays' };
  const recentLimit = int(recentRaw.limit, before.recent.limit, 1, 20);
  if (recentLimit === null) return { ok: false, field: 'recent.limit' };
  const storePins =
    raw.storePins === undefined
      ? before.storePins.slice(0, maxPinnedItems)
      : cleanProductIds(raw.storePins, maxPinnedItems);
  if (storePins === null) return { ok: false, field: 'storePins' };
  return {
    ok: true,
    settings: {
      enabled: bool(raw.enabled, before.enabled),
      stickyEnabled: bool(raw.stickyEnabled, before.stickyEnabled),
      rememberPanelState: bool(raw.rememberPanelState, before.rememberPanelState),
      personalPinsEnabled: bool(raw.personalPinsEnabled, before.personalPinsEnabled),
      frequent: {
        enabled: bool(frequentRaw.enabled, before.frequent.enabled),
        limit: frequentLimit,
        lookbackDays,
      },
      recent: { enabled: bool(recentRaw.enabled, before.recent.enabled), limit: recentLimit },
      maxPinnedItems,
      // The member lookup is a layout preview only; nothing turns it on yet.
      member: {
        showButtonWhenPinned: bool(
          memberRaw.showButtonWhenPinned,
          before.member.showButtonWhenPinned,
        ),
        enabled: false,
      },
      storePins,
    },
  };
}

/** Reads stored settings, falling back to defaults for anything missing or malformed. */
export function readQuickOrderSettingsValue(stored: string | null | undefined): QuickOrderSettings {
  if (!stored) return DEFAULT_QUICK_ORDER_SETTINGS;
  try {
    const result = normalizeQuickOrderSettings(JSON.parse(stored));
    return result.ok ? result.settings : DEFAULT_QUICK_ORDER_SETTINGS;
  } catch {
    return DEFAULT_QUICK_ORDER_SETTINGS;
  }
}

export type QuickOrderPrefsResult =
  | { ok: true; prefs: QuickOrderPrefs }
  | { ok: false; field: string };

/** Applies a partial update of one staff member's prefs; `pins: null` returns them to the store's pins. */
export function normalizeQuickOrderPrefs(
  input: unknown,
  before: QuickOrderPrefs,
  maxPinnedItems: number,
): QuickOrderPrefsResult {
  const raw = isObject(input) ? input : {};
  let panelState = before.panelState;
  if (raw.panelState !== undefined) {
    if (!QUICK_ORDER_PANEL_STATES.includes(raw.panelState as QuickOrderPanelState)) {
      return { ok: false, field: 'panelState' };
    }
    panelState = raw.panelState as QuickOrderPanelState;
  }
  let lastTab = before.lastTab;
  if (raw.lastTab !== undefined) {
    if (!QUICK_ORDER_TABS.includes(raw.lastTab as QuickOrderTab)) {
      return { ok: false, field: 'lastTab' };
    }
    lastTab = raw.lastTab as QuickOrderTab;
  }
  let pins = before.pins;
  if (raw.pins === null) pins = null;
  else if (raw.pins !== undefined) {
    if (Array.isArray(raw.pins) && raw.pins.length > maxPinnedItems) {
      return { ok: false, field: 'pins' };
    }
    const cleaned = cleanProductIds(raw.pins, maxPinnedItems);
    if (cleaned === null) return { ok: false, field: 'pins' };
    pins = cleaned;
  }
  return { ok: true, prefs: { panelState, lastTab, pins } };
}

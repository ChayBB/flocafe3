/** Staff ordering (Server App) feature switches and each staff member's menu layout preference. */

export const STAFF_ORDERING_FEATURES_KEY = 'staff_ordering_features';

export interface StaffOrderingFeatures {
  /** Thai-aware search with variants and the food dictionary; off keeps the plain name filter. */
  smartSearch: boolean;
  posGuestSearch: boolean;
  /** Lets staff choose the left category sidebar layout. */
  verticalLayout: boolean;
  /** The store's own dictionary words, managed in Settings. */
  foodDictionary: boolean;
  /** The vertical layout's left toolbar (table, search, quick menu) and compact header; on by default, off keeps the plain sidebar. */
  verticalSmartToolbar: boolean;
  /** The layout staff get until they choose their own. */
  defaultLayout: StaffMenuLayout;
}

export const STAFF_MENU_LAYOUTS = ['standard', 'vertical'] as const;
export type StaffMenuLayout = (typeof STAFF_MENU_LAYOUTS)[number];

export const DEFAULT_STAFF_ORDERING_FEATURES: StaffOrderingFeatures = {
  smartSearch: false,
  posGuestSearch: false,
  verticalLayout: false,
  foodDictionary: false,
  verticalSmartToolbar: true,
  defaultLayout: 'standard',
};

const FLAG_FIELDS = [
  'smartSearch',
  'posGuestSearch',
  'verticalLayout',
  'foodDictionary',
  'verticalSmartToolbar',
] as const;

export type StaffOrderingFeaturesResult =
  | { ok: true; features: StaffOrderingFeatures }
  | { ok: false; field: string };

export function normalizeStaffOrderingFeatures(
  input: unknown,
  before: StaffOrderingFeatures = DEFAULT_STAFF_ORDERING_FEATURES,
): StaffOrderingFeaturesResult {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const features = { ...before };
  for (const field of FLAG_FIELDS) {
    if (raw[field] === undefined) continue;
    if (typeof raw[field] !== 'boolean') return { ok: false, field };
    features[field] = raw[field] as boolean;
  }
  if (raw.defaultLayout !== undefined) {
    if (!STAFF_MENU_LAYOUTS.includes(raw.defaultLayout as StaffMenuLayout)) {
      return { ok: false, field: 'defaultLayout' };
    }
    features.defaultLayout = raw.defaultLayout as StaffMenuLayout;
  }
  return { ok: true, features };
}

export function readStaffOrderingFeaturesValue(
  stored: string | null | undefined,
): StaffOrderingFeatures {
  if (!stored) return DEFAULT_STAFF_ORDERING_FEATURES;
  try {
    const result = normalizeStaffOrderingFeatures(JSON.parse(stored));
    return result.ok ? result.features : DEFAULT_STAFF_ORDERING_FEATURES;
  } catch {
    return DEFAULT_STAFF_ORDERING_FEATURES;
  }
}

/** One staff member's choices on this device; switches the store turned off are ignored. */
export interface StaffOrderingPrefs {
  menuLayout: StaffMenuLayout | null;
  showQuickMenu: boolean;
  showPinned: boolean;
  showFrequent: boolean;
  showRecent: boolean;
  /** Vertical smart toolbar buttons; one turned off goes back to its standard place. */
  toolbarTable: boolean;
  toolbarSearch: boolean;
  toolbarQuickMenu: boolean;
  compactHeader: boolean;
}

export const DEFAULT_STAFF_ORDERING_PREFS: StaffOrderingPrefs = {
  menuLayout: null,
  showQuickMenu: true,
  showPinned: true,
  showFrequent: true,
  showRecent: true,
  toolbarTable: true,
  toolbarSearch: true,
  toolbarQuickMenu: true,
  compactHeader: true,
};

export function readStaffOrderingPrefs(stored: unknown): StaffOrderingPrefs {
  const raw = (typeof stored === 'object' && stored !== null ? stored : {}) as Record<
    string,
    unknown
  >;
  const flag = (field: keyof StaffOrderingPrefs) =>
    typeof raw[field] === 'boolean'
      ? (raw[field] as boolean)
      : (DEFAULT_STAFF_ORDERING_PREFS[field] as boolean);
  return {
    menuLayout: STAFF_MENU_LAYOUTS.includes(raw.menuLayout as StaffMenuLayout)
      ? (raw.menuLayout as StaffMenuLayout)
      : null,
    showQuickMenu: flag('showQuickMenu'),
    showPinned: flag('showPinned'),
    showFrequent: flag('showFrequent'),
    showRecent: flag('showRecent'),
    toolbarTable: flag('toolbarTable'),
    toolbarSearch: flag('toolbarSearch'),
    toolbarQuickMenu: flag('toolbarQuickMenu'),
    compactHeader: flag('compactHeader'),
  };
}

/** The layout actually shown: the staff member's own choice, else the store default when it is turned on. */
export function effectiveMenuLayout(
  features: StaffOrderingFeatures,
  prefs: StaffOrderingPrefs,
): StaffMenuLayout {
  if (prefs.menuLayout) return prefs.menuLayout;
  return features.verticalLayout ? features.defaultLayout : 'standard';
}

/** Local storage key for one staff member's prefs, so staff sharing a phone keep their own. */
export function staffOrderingPrefsStorageKey(userId: string): string {
  return `flo.staffOrdering.prefs.${userId}`;
}

'use client';

import axios, { AxiosInstance, type AxiosResponse } from 'axios';
import dynamic from 'next/dynamic';
import toast from 'react-hot-toast';
import {
  ArrowRightLeft,
  LayoutGrid,
  Minus,
  Plus,
  QrCode,
  Send,
  ShoppingCart,
  Smartphone,
  SquarePen,
  Trash2,
  UserRound,
  UtensilsCrossed,
  MoreVertical,
  ArrowLeftRight,
  Merge,
  Clock,
  X,
} from 'lucide-react';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from '@/components/ui/drawer';
import {
  FormEvent,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { readLanguageOverride, writeLanguageOverride } from '@/lib/i18n';
import {
  guestOrderAccessMessage,
  isGuestOrderAccessCode,
  readGuestOrderAccess,
  type GuestOrderAccess,
} from '@/lib/cloud-guest-order';
import { isTableBackup, isTableMain } from '@/lib/table-staff';
import type { Language } from '@/lib/i18n/languages';
import { usePosSettingsStore } from '@/store/pos-settings';
import { HEADER_WHITE_ACTION, ServerAppHeader } from '@/components/server-app/ServerAppHeader';
import { StaffProfile } from '@/components/server-app/StaffProfile';
import {
  clampFontScale,
  readStoredFontScale,
  storeFontScale,
  useRootFontScale,
} from '@/lib/font-scale';
import { GuestOrderHistory, type GuestOrder } from '@/components/server-app/GuestOrderHistory';
import type { GuestBillRequestFailure } from '@/components/server-app/GuestBill';
import { useReloadOnNewBuild } from '@/hooks/useReloadOnNewBuild';
import { holdDarkClass } from '@/lib/kds-screen-mode';
import { packTableTabs, tableRuns, tableTabLabel } from '@/lib/table-ranges';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { StoreClock } from '@/components/layout/StoreClock';
import GuestAlerts from '@/components/tables/GuestAlerts';
import {
  OrderedItemList,
  OrderedItemsScreen,
  drinksLast,
  TableKitchenSummary,
  type OrderedItem,
} from '@/components/server-app/OrderedItems';
import { buildMenuQuickFilters } from '@/lib/menu-quick-filters';
import { isCancelledItem } from '@/components/server-app/ItemStatus';
import {
  TableTransferDialog,
  type TransferMode,
  type TransferTable,
} from '@/components/server-app/TableTransferDialog';
import { toastApiError } from '@/lib/api-error';
import { parseDbTimestamp } from '@/lib/utils';
import { formatCurrencyForTenant, formatDateForTenant } from '@/lib/countries';
import { GUEST_USER_ID } from '@shared/guest-user';
import { createPaymentIdempotencyKey } from '@/lib/payment-idempotency';
import { generateCartItemId } from '@/lib/cart-identity';
import { productNeedsCustomizer, scannedVariantNeedsCustomizer } from '@/lib/product-variants';
import AddonModal from '@/components/pos/AddonModal';
import ProductGrid, {
  type BestsellerGridBadge,
  type QuickFilter,
} from '@/components/pos/ProductGrid';
import { hasTag } from '@/components/pos/DietaryBadge';
import type { PosCategorySort, PosItemSort } from '@/lib/pos-sort';
import { readStaffOrderingFont } from '@shared/staff-ordering-font';
import { DEFAULT_FONT_SCALE, isFontScale } from '@shared/font-scale';
import { tenantCan } from '@/lib/permissions';
import type {
  Table as FullTable,
  Tenant,
  Product,
  Addon,
  CartItem,
  Category,
  ProductVariant,
} from '@/lib/types';
import { cartItemToOrderItem } from '@/lib/cart-order-item';
import { playSoundFile, unlockKdsAlertSound } from '@/lib/kds-alert-sound';
import { kdsItemLine } from '@/lib/item-options-note';
import { blockLongPressMenu } from '@/lib/block-long-press-menu';
import { lockPageZoom } from '@/lib/lock-page-zoom';
import { pickMenuLocale } from '@shared/menu-translations';
import { bestsellerLabel, type BestsellerBadgeConfig } from '@shared/bestseller';
import { SuggestionStrip } from '@/components/smart-menu/SuggestionStrip';
import {
  QuickOrderPanel,
  QuickOrderToolbar,
  type QuickOrderCardInfo,
} from '@/components/server-app/QuickOrder';
import { QuickOrderPinsDrawer } from '@/components/server-app/QuickOrderPinsDrawer';
import { useSmartMenuSearch } from '@/hooks/useSmartMenuSearch';
import {
  VerticalSmartToolbar,
  type StaffOrderingViewMode,
} from '@/components/server-app/VerticalSmartToolbar';
import type { DictionaryEntry } from '@shared/smart-search';
import {
  DEFAULT_STAFF_ORDERING_FEATURES,
  DEFAULT_STAFF_ORDERING_PREFS,
  effectiveMenuLayout,
  normalizeStaffOrderingFeatures,
  readStaffOrderingPrefs,
  staffOrderingPrefsStorageKey,
  type StaffOrderingFeatures,
  type StaffOrderingPrefs,
} from '@shared/staff-ordering';
import { MemberPlaceholderDialog } from '@/components/server-app/MemberPlaceholderDialog';
import {
  DEFAULT_QUICK_ORDER_PREFS,
  DEFAULT_QUICK_ORDER_SETTINGS,
  cleanProductIds,
  normalizeQuickOrderPrefs,
  normalizeQuickOrderSettings,
  type QuickOrderPanelState,
  type QuickOrderPrefs,
  type QuickOrderSettings,
} from '@shared/quick-order';
import {
  createEventQueue,
  eventFields,
  markPendingRecommendation,
  mayShowPopup,
  newRecommendationId,
  newSessionKey,
  readSmartMenuMeta,
  recordPopup,
  smartBadgesGrid,
  suggestFor,
  takePendingRecommendation,
  type SmartMenuMeta,
  type Suggestion,
  type SuggestionEvent,
} from '@/lib/smart-menu-client';
import {
  guestMenuLocaleOptions,
  localizeMenu,
  uiLanguageForMenuLocale,
  type MenuLanguages,
} from '@/lib/menu-locale';

const SERVE_CONFIRM_BELL = '/sounds/serve-confirm-bell.wav';

type User = { id: string; name: string; email: string; role: string; permission_ids?: string[] };
type Table = {
  id: string;
  name?: string;
  number?: string;
  status?: string;
  owner_user_id?: string | null;
  backup_user_id?: string | null;
  owner_user_ids?: string[];
  backup_user_ids?: string[];
  table_price_items?: {
    id: number;
    product_name: string;
    pending_price_mode: 'weight' | 'kitchen_price' | null;
    weight: number | null;
    unit_price: number;
    price_entry_id: number | null;
  }[];
  activeOrder?: Order | null;
  current_order?: Order | null;
};
type OrderItem = {
  id: number;
  product_id?: string | number;
  created_at?: string;
  product_name: string;
  quantity: number;
  status: string;
  special_instructions?: string | null;
  variant_selection?: unknown;
  service_change?: string | null;
  served_confirmed_at?: string | null;
};
type Order = {
  id: number;
  order_number: string;
  table_id?: string | null;
  status: string;
  total?: number;
  items?: OrderItem[];
  customer?: { id: string; name: string; phone?: string } | null;
  /** Menu lines still waiting or cooking, ready to serve, and served. */
  kitchen_counts?: { waiting: number; ready: number; served: number };
  bill_requested_at?: string | null;
  bill_print_locked?: boolean;
  bill_requested_by?: string | null;
  bill_payment_received_at?: string | null;
  /** The cashier tried to print the bill before every item was confirmed served. */
  serve_confirm_requested_at?: string | null;
  /** Dishes the kitchen flagged out of stock that still wait to be cancelled with the guest. */
  out_of_stock_items?: {
    id: number;
    product_name: string;
    quantity: number;
    out_of_stock_at: string;
  }[];
};
type DraftLine = CartItem;
type ServerAppInfo = {
  country: string;
  currency: string;
  currency_symbol: string;
  currency_position: 'prefix' | 'suffix';
  currency_fraction_digits: number;
  timezone?: string;
  server_time?: string;
  business_name?: string;
  store_logo_version?: string | null;
  store_cover_version?: string | null;
  category_sort?: PosCategorySort;
  item_sort?: PosItemSort;
  menu_languages?: MenuLanguages;
  staff_ordering_font?: string;
  staff_ordering_font_scale?: number;
};

// Staff-only dialogs load on first use so a guest phone does not download their printing code.
const GuestTableQrDialog = dynamic(() => import('@/components/tables/GuestTableQrDialog'), {
  ssr: false,
});
const MoveTableModal = dynamic(() => import('@/components/tables/MoveTableModal'), { ssr: false });

const TOKEN_KEY = 'flocafe:server-app-token';
const LANGUAGE_KEY = 'flocafe:server-app-language';
const LIVE_REFRESH_MS = 5000;
const GUEST_MENU_PREFETCH_MAX_AGE_MS = 30_000;

type Settled<T> = { response: T; error: null } | { response: null; error: unknown };
type StaffOrderingConfig = { features: StaffOrderingFeatures; dictionary: DictionaryEntry[] };
const EMPTY_STAFF_ORDERING: StaffOrderingConfig = {
  features: DEFAULT_STAFF_ORDERING_FEATURES,
  dictionary: [],
};

function readStaffOrderingConfig(data: unknown): StaffOrderingConfig {
  const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const result = normalizeStaffOrderingFeatures(raw.features);
  return {
    features: result.ok ? result.features : DEFAULT_STAFF_ORDERING_FEATURES,
    dictionary: Array.isArray(raw.dictionary) ? (raw.dictionary as DictionaryEntry[]) : [],
  };
}

function loadStaffOrderingPrefs(userId: string | undefined): StaffOrderingPrefs {
  if (!userId || typeof window === 'undefined') return DEFAULT_STAFF_ORDERING_PREFS;
  try {
    const stored = window.localStorage.getItem(staffOrderingPrefsStorageKey(userId));
    return readStaffOrderingPrefs(stored ? JSON.parse(stored) : null);
  } catch {
    return DEFAULT_STAFF_ORDERING_PREFS;
  }
}

type QuickOrderData = {
  settings: QuickOrderSettings;
  prefs: QuickOrderPrefs;
  frequent: string[];
  recent: string[];
};
const EMPTY_QUICK_ORDER: QuickOrderData = {
  settings: DEFAULT_QUICK_ORDER_SETTINGS,
  prefs: DEFAULT_QUICK_ORDER_PREFS,
  frequent: [],
  recent: [],
};
/** Reads /api/quick-order defensively; an older or offline backend leaves the defaults in place. */
function readQuickOrderData(data: unknown): QuickOrderData {
  const raw = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const settingsResult = normalizeQuickOrderSettings(raw.settings);
  const settings = settingsResult.ok ? settingsResult.settings : DEFAULT_QUICK_ORDER_SETTINGS;
  const prefsResult = normalizeQuickOrderPrefs(
    raw.prefs,
    DEFAULT_QUICK_ORDER_PREFS,
    settings.maxPinnedItems,
  );
  const prefs = prefsResult.ok ? prefsResult.prefs : DEFAULT_QUICK_ORDER_PREFS;
  return {
    settings,
    prefs: settings.rememberPanelState ? prefs : { ...prefs, panelState: 'closed' },
    frequent: cleanProductIds(raw.frequent, 50) ?? [],
    recent: cleanProductIds(raw.recent, 50) ?? [],
  };
}
const QUICK_ORDER_PREFS_SAVE_MS = 400;
// Two events from one touch arrive within a few milliseconds; a deliberate second tap takes longer.
const QUICK_ADD_REPEAT_MS = 120;

const settle = <T,>(request: Promise<T>): Promise<Settled<T>> =>
  request.then(
    (response) => ({ response, error: null }),
    (error: unknown) => ({ response: null, error }),
  );

type GuestJoinBody = {
  table_id: string;
  device_token?: string;
  table_token?: string;
  sticker?: string;
  unlock_key?: string;
};

const guestJoinBody = (
  tableId: string,
  storedDevice: string | null,
  tableToken: string | null,
  sticker: string | null,
  unlockKey: string | null,
): GuestJoinBody => ({
  table_id: tableId,
  device_token: storedDevice ?? undefined,
  table_token: tableToken ?? undefined,
  sticker: sticker ?? undefined,
  unlock_key: unlockKey ?? undefined,
});

const STAFF_DARK_KEY = 'flocafe:server-app-dark';
const GUEST_DARK_KEY = 'flocafe-guest-dark';

/** Staff and guests start in daylight unless they chose dark mode on this device. */
function readStoredDark(key: string): boolean {
  try {
    const stored = typeof window === 'undefined' ? null : window.localStorage.getItem(key);
    return stored === '1';
  } catch {
    return false;
  }
}

function writeStoredDark(key: string, dark: boolean) {
  try {
    window.localStorage.setItem(key, dark ? '1' : '0');
  } catch {}
}

const subscribeToNothing = () => () => {};

/** The Cloud QR table page that sent a guest device to the staff area, if the link names one. */
function cloudReturnUrl(): string | null {
  const raw = new URLSearchParams(window.location.search).get('return');
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return ['http:', 'https:'].includes(url.protocol) &&
      !url.username &&
      !url.password &&
      url.pathname === '/'
      ? url.href
      : null;
  } catch {
    return null;
  }
}

const TABLE_ENTRY_KEY = 'flocafe:server-app-table-entry';

/** The table QR link this device last scanned on this Server App, so staff sign-in can lead back to it. */
function rememberedTableEntry(): string | null {
  try {
    const raw = window.localStorage.getItem(TABLE_ENTRY_KEY);
    if (!raw) return null;
    const url = new URL(raw);
    return url.origin === window.location.origin && url.searchParams.get('table') ? url.href : null;
  } catch {
    return null;
  }
}

// Tablets and computers: the current ticket sits beside the menu.
const WIDE_QUERY = '(min-width: 768px)';
function subscribeToWide(onChange: () => void) {
  const media = window.matchMedia(WIDE_QUERY);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

function createApi(): AxiosInstance {
  const api = axios.create({ baseURL: window.location.origin, timeout: 10000 });
  api.interceptors.request.use((config) => {
    const token = localStorage.getItem(TOKEN_KEY);
    if (token && !config.headers.Authorization) config.headers.Authorization = `Bearer ${token}`;
    return config;
  });
  api.interceptors.response.use(
    (response) => response,
    (error) => {
      const sentAuth = error.config?.headers?.Authorization;
      const currentToken = localStorage.getItem(TOKEN_KEY);
      if (error.response?.status === 401 && currentToken && sentAuth === `Bearer ${currentToken}`) {
        localStorage.removeItem(TOKEN_KEY);
      }
      return Promise.reject(error);
    },
  );
  return api;
}

function money(value: number | string, regional: ServerAppInfo | null) {
  return formatCurrencyForTenant(
    Number(value || 0),
    regional?.country || '',
    regional?.currency || '',
  );
}

type SendSnapshot = {
  tableId: string;
  requestTableId?: string;
  tableName: string | undefined;
  orderId: number | null;
  orderCustomer: Order['customer'] | null;
  existingItemIds: Set<number>;
  draftLines: DraftLine[];
  customerName: string;
  customerPhone: string;
  orderNotes: string;
};

function sendAttemptSignature(
  tableId: string,
  draft: DraftLine[],
  customerName: string,
  customerPhone: string,
  orderNotes: string,
): string {
  const items = draft.map((line) => `${line.id}:${line.quantity}`).join('|');
  return `${tableId}|${items}|${customerName.trim()}|${customerPhone.trim()}|${orderNotes.trim()}`;
}

/** Staff who own tables see only those; everyone else sees every table. Ownership never restricts ordering. */
/** A table whose bill is printed waits for the cashier and takes no more orders. */
/** A table-QR guest asked for the bill and no staff member has brought it yet. */
function guestAskedForBill(order: Order | null | undefined): boolean {
  return awaitingPayment(order) && order?.bill_requested_by === GUEST_USER_ID;
}

function awaitingPayment(order: Order | null | undefined): boolean {
  return Boolean(order?.bill_requested_at && !order.bill_payment_received_at);
}

const SERVER_APP_FONT_SCALE_KEY = 'flocafe:server-app-font-scale';
const LEGACY_FONT_SIZE_KEY = 'flocafe:server-app-font-size';
const LEGACY_FONT_SCALES: Record<string, number> = { small: 90, normal: 100, large: 120 };

/** Staff text size in percent; the old small/normal/large choice carries over once. */
function readServerAppFontScale(): number | null {
  const stored = readStoredFontScale(SERVER_APP_FONT_SCALE_KEY);
  if (stored !== null || typeof window === 'undefined') return stored;
  try {
    const legacy = LEGACY_FONT_SCALES[localStorage.getItem(LEGACY_FONT_SIZE_KEY) ?? ''];
    localStorage.removeItem(LEGACY_FONT_SIZE_KEY);
    if (legacy) {
      storeFontScale(SERVER_APP_FONT_SCALE_KEY, legacy);
      return legacy;
    }
  } catch {}
  return null;
}

/** A guest keeps one suggestion session per table for the browser tab's lifetime. */
function guestSuggestionSession(tableId: string): string {
  const key = `flocafe-suggestion-session:${tableId}`;
  try {
    const stored = sessionStorage.getItem(key);
    if (stored) return stored;
    const fresh = newSessionKey('guest');
    sessionStorage.setItem(key, fresh);
    return fresh;
  } catch {
    return newSessionKey('guest');
  }
}

function ownedOrAllTables<T extends { owner_user_id?: string | null; owner_user_ids?: string[] }>(
  tables: T[],
  userId: string | undefined,
  areaOnly: boolean,
): T[] {
  const owned = userId ? tables.filter((table) => isTableMain(table, userId)) : [];
  return areaOnly || owned.length > 0 ? owned : tables;
}

/** A table QR opens this app with `?table=<id>`; otherwise the first table the staff member sees is selected. */
/** A table named in the link (`?table=`); staff otherwise pick the table for every order. */
function pickLinkedTable<T extends { id: string }>(tables: T[]): T | undefined {
  if (typeof window === 'undefined') return undefined;
  const wanted = new URLSearchParams(window.location.search).get('table');
  return wanted ? tables.find((table) => table.id === wanted) : undefined;
}

const guestDeviceStorageKey = (tableId: string) => `flocafe:guest-device:${tableId}`;
const guestOrderStorageKey = (tableId: string) => `flocafe:guest-order:${tableId}`;
const guestOrderJson = { headers: { 'Content-Type': 'application/json' } };
const guestOrderStatusPath = '/api/guest/order/status';
const GUEST_MENU_LOCALE_KEY = 'flocafe:guest-menu-locale';

function readGuestDevice(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeGuestDevice(key: string, token: string): void {
  try {
    localStorage.setItem(key, token);
  } catch {}
}

function removeGuestDevice(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {}
}

export default function ServerStandalonePage() {
  const language = usePosSettingsStore((s) => s.language);
  const setLanguage = usePosSettingsStore((s) => s.setLanguage);
  useEffect(() => {
    setLanguage(readLanguageOverride(LANGUAGE_KEY) ?? 'th');
  }, [setLanguage]);
  const chooseLanguage = (next: Language) => {
    writeLanguageOverride(LANGUAGE_KEY, next);
    setLanguage(next);
  };
  const t = useTranslations('serverApp');
  const tAuth = useTranslations('auth');
  const tTables = useTranslations('tables');
  const tCommon = useTranslations('common');
  const tNav = useTranslations('nav');
  const tPos = useTranslations('pos');

  // Fall back to caller-supplied localized message for server-app errors without dotted error codes.
  const apiErrorT = (key: string): string => key;
  const api = useMemo(() => (typeof window !== 'undefined' ? createApi() : null), []);
  const [loading, setLoading] = useState(true);
  const [loginLoading, setLoginLoading] = useState(false);
  const [password, setPassword] = useState('');
  const [user, setUser] = useState<User | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [tablePickerOpen, setTablePickerOpen] = useState(true);
  const [sidebarTablesExpanded, setSidebarTablesExpanded] = useState(false);
  const [tableTab, setTableTab] = useState(0);
  const [backupEnabled, setBackupEnabled] = useState(true);
  const [rotationPlanActive, setRotationPlanActive] = useState(false);
  const [orderedItemsOpen, setOrderedItemsOpen] = useState(false);
  const [summaryHiddenTable, setSummaryHiddenTable] = useState<string | null>(null);
  const [ticketMenuOpen, setTicketMenuOpen] = useState(false);
  const [transferMode, setTransferMode] = useState<TransferMode | null>(null);
  const [transferring, setTransferring] = useState(false);
  const isWide = useSyncExternalStore(
    subscribeToWide,
    () => window.matchMedia(WIDE_QUERY).matches,
    () => false,
  );
  // A tablet always shows its tables beside the menu; a phone opens on them and toggles them with Select Table.
  const showTablePicker = Boolean(user) && (tablePickerOpen || isWide);
  const staffAreaOnly = useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.search).get('staff') === 'area',
    () => false,
  );
  const cloudStaffReturnUrl = useSyncExternalStore(subscribeToNothing, cloudReturnUrl, () => null);
  const tableEntryUrl = useSyncExternalStore(subscribeToNothing, rememberedTableEntry, () => null);
  const staffReturnUrl = cloudStaffReturnUrl ?? tableEntryUrl;
  useEffect(() => {
    const root = document.documentElement;
    root.classList.add('theme-server-app');
    return () => root.classList.remove('theme-server-app');
  }, []);
  const usesStaffFont = Boolean(user);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('staff-ordering-font', usesStaffFont);
    return () => root.classList.remove('staff-ordering-font');
  }, [usesStaffFont]);
  useEffect(() => blockLongPressMenu(), []);
  useEffect(() => lockPageZoom(), []);
  // undefined while rendering on the server; null when the address carries no QR table.
  const guestTableId = useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.search).get('table'),
    () => undefined,
  );
  const guestTableToken = useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.search).get('t'),
    () => null,
  );
  // A permanent table sticker: a tap joins the table's open session, or asks staff to open it.
  const guestSticker = useSyncExternalStore(
    subscribeToNothing,
    () => new URLSearchParams(window.location.search).get('s'),
    () => null,
  );
  useEffect(() => {
    if (!guestTableId) return;
    try {
      window.localStorage.setItem(TABLE_ENTRY_KEY, window.location.href);
    } catch {}
  }, [guestTableId]);
  const guestMenuPrefetchRef = useRef<{
    startedAt: number;
    request: Promise<Settled<AxiosResponse>>;
    join: { key: string; request: Promise<Settled<AxiosResponse>> };
  } | null>(null);
  const [guestTable, setGuestTable] = useState<{ id: string; name: string } | null>(null);
  const customerFacingRef = useRef(true);
  useEffect(() => {
    customerFacingRef.current = !user;
  }, [user]);
  // Customers never see error messages; the staff app still does.
  const showError = useCallback((message: string) => {
    const customer = customerFacingRef.current;
    if (customer) console.warn('[ServerApp]', message);
    else toast.error(message);
    void fetch('/api/client-errors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message,
        audience: customer ? 'customer' : 'staff',
        page: window.location.pathname,
      }),
      keepalive: true,
    }).catch(() => undefined);
  }, []);
  const [guestDeviceToken, setGuestDeviceToken] = useState<string | null>(null);
  const [guestOrder, setGuestOrder] = useState<GuestOrder | null>(null);
  const [guestOrderAccess, setGuestOrderAccess] = useState<GuestOrderAccess | null>(null);
  const [guestOrderLoaded, setGuestOrderLoaded] = useState(false);
  const [guestOrderAsOf, setGuestOrderAsOf] = useState<string | null>(null);
  const [guestHistoryOpen, setGuestHistoryOpen] = useState(false);
  const [guestGate, setGuestGate] = useState<{
    kind: 'tap' | 'waiting' | 'declined';
    table: { id: string; name: string };
  } | null>(null);
  const [guestTapped, setGuestTapped] = useState(false);
  const [guestJoinRound, setGuestJoinRound] = useState(0);
  const guestUnlockKeyRef = useRef<string | null>(null);
  const [guestChecked, setGuestChecked] = useState(false);
  const [guestClosed, setGuestClosed] = useState(false);
  const [guestExpired, setGuestExpired] = useState(false);
  const [tableQrOpen, setTableQrOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [localFontScale, setFontScale] = useState(readServerAppFontScale);
  const [showLogin, setShowLogin] = useState(false);
  const guestAttemptRef = useRef<{ signature: string; key: string } | null>(null);
  const [guestDeliveryStatus, setGuestDeliveryStatus] = useState<
    { kind: 'queued' | 'review' | 'failed' } | { kind: 'received'; orderNumber: string } | null
  >(null);
  const [regional, setRegional] = useState<ServerAppInfo | null>(null);
  const storeDefaultFontScale = regional?.staff_ordering_font_scale;
  const fontScale =
    localFontScale ??
    (isFontScale(storeDefaultFontScale) ? storeDefaultFontScale : DEFAULT_FONT_SCALE);
  const staffFont = readStaffOrderingFont(regional?.staff_ordering_font);
  useEffect(() => {
    if (!usesStaffFont) return;
    const root = document.documentElement;
    root.dataset.uiFont = staffFont;
    return () => {
      delete root.dataset.uiFont;
    };
  }, [staffFont, usesStaffFont]);
  const guestPriceAlerts = user
    ? []
    : (guestOrder?.items ?? []).flatMap((item) => {
        const saved = item.saved_price;
        if (!saved) return [];
        const price = money(saved.unit_price, regional);
        const message =
          saved.weight === null
            ? t('guestKitchenPriceSaved', { item: item.product_name, price })
            : t('guestWeightPriceSaved', { item: item.product_name, weight: saved.weight, price });
        return [{ id: saved.entry_id, message }];
      });
  const guestPriceKeys = guestPriceAlerts.map(({ id }) => id).join(',');
  const seenGuestPrices = useRef(new Set<number>());
  const showGuestPriceAlerts = useEffectEvent(() => {
    for (const alert of guestPriceAlerts) {
      if (seenGuestPrices.current.has(alert.id)) continue;
      seenGuestPrices.current.add(alert.id);
      toast.success(alert.message, { id: `guest-price-${alert.id}`, duration: 6000 });
    }
  });
  useEffect(() => {
    if (guestPriceKeys) showGuestPriceAlerts();
  }, [guestPriceKeys]);

  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  // Guests choose a menu locale independently; staff follow their chosen interface language.
  const menuLocaleOptions = user ? [] : guestMenuLocaleOptions(regional?.menu_languages);
  const menuBaseLocale = regional?.menu_languages?.base_locale ?? language;
  const [chosenMenuLocale, setChosenMenuLocale] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : readGuestDevice(GUEST_MENU_LOCALE_KEY),
  );
  const menuLocale = user
    ? language
    : menuLocaleOptions.length === 0
      ? null
      : chosenMenuLocale && menuLocaleOptions.includes(chosenMenuLocale)
        ? chosenMenuLocale
        : menuLocaleOptions.includes(language)
          ? language
          : menuBaseLocale;
  const autoMenuLocaleRef = useRef(false);
  useEffect(() => {
    if (autoMenuLocaleRef.current || menuLocaleOptions.length === 0 || chosenMenuLocale) return;
    autoMenuLocaleRef.current = true;
    // A language this phone already picked by hand wins over the phone's own settings.
    const preferred = [
      readLanguageOverride(LANGUAGE_KEY),
      ...(navigator.languages ?? []),
      navigator.language,
    ].filter((tag): tag is string => Boolean(tag));
    const auto = pickMenuLocale(preferred, menuLocaleOptions, menuBaseLocale);
    setChosenMenuLocale(auto);
    if (uiLanguageForMenuLocale(auto) !== language) chooseLanguage(uiLanguageForMenuLocale(auto));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once, when the menu languages arrive
  }, [menuLocaleOptions.join(','), chosenMenuLocale]);
  const cycleMenuLocale = () => {
    if (!menuLocale) return;
    const next =
      menuLocaleOptions[(menuLocaleOptions.indexOf(menuLocale) + 1) % menuLocaleOptions.length];
    writeGuestDevice(GUEST_MENU_LOCALE_KEY, next);
    setChosenMenuLocale(next);
    chooseLanguage(uiLanguageForMenuLocale(next));
  };
  const shownMenu = useMemo(
    () =>
      menuLocale
        ? localizeMenu(categories, products, menuLocale, menuBaseLocale)
        : { categories, products },
    [categories, products, menuLocale, menuBaseLocale],
  );
  const isDrinkItem = useMemo(() => {
    const drinkName = /เครื่องดื่ม|drink|beverage/i;
    const categoryById = new Map(categories.map((category) => [String(category.id), category]));
    const drinkCategory = (id: unknown): boolean => {
      const category = categoryById.get(String(id ?? ''));
      if (!category) return false;
      if (drinkName.test(category.name)) return true;
      const parent = categoryById.get(String(category.parent_id ?? ''));
      return Boolean(parent && drinkName.test(parent.name));
    };
    const productById = new Map(products.map((product) => [String(product.id), product]));
    return (item: OrderedItem): boolean =>
      drinkCategory(productById.get(String(item.product_id ?? ''))?.category_id);
  }, [categories, products]);
  const productImageOf = useMemo(() => {
    const byId = new Map(products.map((product) => [String(product.id), product]));
    return (item: OrderedItem): string | null => {
      const product = byId.get(String(item.product_id ?? ''));
      if (!product?.has_image) return null;
      const version = product.updated_at ? parseDbTimestamp(product.updated_at).getTime() : 0;
      return `${window.location.origin}/api/products/${product.id}/image?t=${version}`;
    };
  }, [products]);
  // Best sellers of the last 30 days; staff only, so a guest at a QR table sees no popular filter.
  const [popularIds, setPopularIds] = useState<string[] | null>(null);
  const [guestBestsellerBadge, setGuestBestsellerBadge] = useState<BestsellerBadgeConfig | null>(
    null,
  );
  const [staffBestsellers, setStaffBestsellers] = useState<{
    badge: BestsellerBadgeConfig;
    ranks: Record<string, number>;
  } | null>(null);
  const [guestSmartMeta, setGuestSmartMeta] = useState<SmartMenuMeta | null>(null);
  const [staffSmartMeta, setStaffSmartMeta] = useState<SmartMenuMeta | null>(null);
  const [quickOrder, setQuickOrder] = useState<QuickOrderData>(EMPTY_QUICK_ORDER);
  const [quickOrderPinsOpen, setQuickOrderPinsOpen] = useState(false);
  const [memberPreviewOpen, setMemberPreviewOpen] = useState(false);
  const [savingStorePins, setSavingStorePins] = useState(false);
  const quickAddRef = useRef<{ id: string; at: number } | null>(null);
  const quickOrderPrefsPatchRef = useRef<{
    userId: string;
    patch: Partial<QuickOrderPrefs>;
  } | null>(null);
  const quickOrderPrefsTimerRef = useRef<number | undefined>(undefined);
  const [tables, setTables] = useState<Table[]>([]);
  const [tablesLoaded, setTablesLoaded] = useState(false);
  const staffTables = ownedOrAllTables(tables, user?.id, staffAreaOnly);
  // Tables this staff member backs up also raise their alerts, marked as backup; orders stay open to all.
  const backupTables = user
    ? tables.filter((table) => isTableBackup(table, user.id) && !staffTables.includes(table))
    : [];
  const backupTableIds = new Set(backupTables.map((table) => table.id));
  const alertTables = backupTables.length > 0 ? [...staffTables, ...backupTables] : staffTables;
  // The picker files the main tables first, then each unbroken run of backup tables.
  const asRangeTable = (table: Table) => ({
    id: table.id,
    label: String(table.name || table.number || ''),
    table,
  });
  const rangeTables = tables.map(asRangeTable);
  // With a rotation plan, first-backup tables come before second-backup ones.
  const firstBackup = (table: Table) =>
    (table.backup_user_ids?.[0] ?? table.backup_user_id) === user?.id;
  const backupTiers = rotationPlanActive
    ? [backupTables.filter(firstBackup), backupTables.filter((table) => !firstBackup(table))].filter(
        (tier) => tier.length > 0,
      )
    : [backupTables];
  const tableTabs = [
    ...packTableTabs(tableRuns(staffTables.map(asRangeTable), rangeTables)).map((runs) => ({
      backup: false,
      runs,
    })),
    ...(user && backupEnabled
      ? backupTiers.flatMap((tier) =>
          packTableTabs(tableRuns(tier.map(asRangeTable), rangeTables)).map((runs) => ({
            backup: true,
            runs,
          })),
        )
      : []),
  ];
  const activeTableTab = tableTab < tableTabs.length ? tableTab : 0;
  const backupMode = tableTabs[activeTableTab]?.backup ?? false;
  const pickerTables = tableTabs[activeTableTab]
    ? tableTabs[activeTableTab].runs.flat().map((entry) => entry.table)
    : staffTables;
  // Tables whose bill the cashier could not print yet: every item must be confirmed served first.
  const serveConfirmTables = user
    ? alertTables.filter(
        (table) => (table.activeOrder || table.current_order)?.serve_confirm_requested_at,
      )
    : [];
  // Each new serve-confirmation request rings the bell on the phones that see that table.
  const serveConfirmKeys = serveConfirmTables
    .map(
      (table) =>
        `${table.id}|${(table.activeOrder || table.current_order)?.serve_confirm_requested_at}`,
    )
    .join(',');
  // Dishes the kitchen ran out of, on this staff's tables, each waiting to be cancelled with the guest.
  const outOfStockAlerts = user
    ? alertTables.flatMap((table) =>
        ((table.activeOrder || table.current_order)?.out_of_stock_items ?? []).map((item) => ({
          table,
          item,
        })),
      )
    : [];
  const outOfStockKeys = outOfStockAlerts
    .map(({ table, item }) => `${table.id}|oos:${item.id}|${item.out_of_stock_at}`)
    .join(',');
  // Guests on this staff's tables who asked for the bill from their phone, until staff bring it.
  const guestBillTables = user
    ? alertTables.filter((table) => guestAskedForBill(table.activeOrder || table.current_order))
    : [];
  const guestBillKeys = guestBillTables
    .map(
      (table) =>
        `${table.id}|bill:${(table.activeOrder || table.current_order)?.bill_requested_at}`,
    )
    .join(',');
  const tablePriceAlerts = (user ? alertTables : []).flatMap((table) => {
    return (table.table_price_items ?? []).map((item) => {
      const tableName = table.name || table.number || '';
      const priced = item.price_entry_id !== null;
      const kitchenPrice = item.pending_price_mode === 'kitchen_price';
      const price = money(item.unit_price, regional);
      const message = priced
        ? kitchenPrice
          ? t('savedKitchenPriceAlert', { table: tableName, item: item.product_name, price })
          : t('savedWeightAlert', {
              table: tableName,
              item: item.product_name,
              weight: item.weight ?? 0,
              price,
            })
        : t(kitchenPrice ? 'pendingKitchenPriceAlert' : 'pendingWeightAlert', {
            table: tableName,
            item: item.product_name,
          });
      return {
        table,
        item,
        priced,
        message,
        key: `${table.id}|price:${item.id}:${item.price_entry_id ?? 'pending'}`,
      };
    });
  });
  const savedPriceTableIds = new Set(
    tablePriceAlerts
      .filter(({ priced, item }) => priced && item.pending_price_mode === 'kitchen_price')
      .map(({ table }) => table.id),
  );
  const savedPriceKeys = tables
    .flatMap((table) =>
      (table.table_price_items ?? []).flatMap((item) =>
        item.price_entry_id === null ? [] : [`${table.id}|price:${item.id}:${item.price_entry_id}`],
      ),
    )
    .join(',');
  const [priceFlashKeys, setPriceFlashKeys] = useState<Set<string>>(() => new Set());
  const seenPriceAlerts = useRef<{ userId: string; keys: Set<string> } | null>(null);
  useEffect(() => {
    if (!user?.id || !tablesLoaded) return;
    const keys = savedPriceKeys ? savedPriceKeys.split(',') : [];
    const previous = seenPriceAlerts.current;
    const known = previous?.userId === user.id ? previous.keys : null;
    const fresh = known ? keys.filter((key) => !known.has(key)) : [];
    seenPriceAlerts.current = { userId: user.id, keys: new Set([...(known ?? []), ...keys]) };
    setPriceFlashKeys(new Set(fresh));
    if (fresh.length === 0) return;
    const timer = window.setTimeout(() => setPriceFlashKeys(new Set()), 3000);
    return () => window.clearTimeout(timer);
  }, [savedPriceKeys, tablesLoaded, user?.id]);
  const serveConfirmRungRef = useRef<Set<string>>(new Set());
  const staffAlertKeys = [
    serveConfirmKeys,
    outOfStockKeys,
    guestBillKeys,
    tablePriceAlerts
      .filter((alert) => priceFlashKeys.has(alert.key))
      .map((alert) => alert.key)
      .join(','),
  ]
    .filter(Boolean)
    .join(',');
  useEffect(() => {
    const keys = staffAlertKeys ? staffAlertKeys.split(',') : [];
    const fresh = keys.some((key) => !serveConfirmRungRef.current.has(key));
    serveConfirmRungRef.current = new Set(keys);
    if (fresh) void playSoundFile(SERVE_CONFIRM_BELL);
  }, [staffAlertKeys]);
  useEffect(() => {
    window.addEventListener('pointerdown', unlockKdsAlertSound);
    window.addEventListener('keydown', unlockKdsAlertSound);
    return () => {
      window.removeEventListener('pointerdown', unlockKdsAlertSound);
      window.removeEventListener('keydown', unlockKdsAlertSound);
    };
  }, []);
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const currentTablePrices = tables.find(
    (table) => table.id === selectedTableId,
  )?.table_price_items;
  const kitchenPricesToApprove = new Map(
    (currentTablePrices ?? []).flatMap((item) =>
      item.pending_price_mode === 'kitchen_price' && item.price_entry_id !== null
        ? [[item.id, item.price_entry_id] as const]
        : [],
    ),
  );
  const [orderLoadedTableId, setOrderLoadedTableId] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<StaffOrderingViewMode>('category');
  const [lastSearch, setLastSearch] = useState('');
  const [tablePanelReturn, setTablePanelReturn] = useState<StaffOrderingViewMode>('category');
  const [pendingTableSwitch, setPendingTableSwitch] = useState<string | null>(null);
  const [draft, setDraft] = useState<DraftLine[]>([]);
  const [staffSessionKey, setStaffSessionKey] = useState(() => newSessionKey('staff'));
  const smartSession = useRef(staffSessionKey);
  const suggestionIdMap = useRef(new Map<string, string>());
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);
  const [suggestionSheet, setSuggestionSheet] = useState(false);
  const [suggestionOffer, setSuggestionOffer] = useState(0);
  const offerSuggestions = () => setSuggestionOffer((count) => count + 1);
  const [{ sender: smartSender, queue: smartEvents }] = useState(() => {
    const sender: { send: (events: SuggestionEvent[]) => Promise<unknown> } = {
      send: () => Promise.resolve(),
    };
    return { sender, queue: createEventQueue((events) => sender.send(events)) };
  });
  const [orderNotes, setOrderNotes] = useState('');
  const [addonModalProduct, setAddonModalProduct] = useState<Product | null>(null);
  const [addonModalQuantity, setAddonModalQuantity] = useState(1);
  const [addonModalVariant, setAddonModalVariant] = useState<ProductVariant | null>(null);
  const [editingDraftLine, setEditingDraftLine] = useState<DraftLine | null>(null);
  const [mobileCartOpen, setMobileCartOpen] = useState(false);
  const [moveTableModalOpen, setMoveTableModalOpen] = useState(false);
  const [currentOrder, setCurrentOrder] = useState<Order | null>(null);
  const billPrintInFlight = useRef(new Set<number>());
  const [lockedBillPrints, setLockedBillPrints] = useState<Set<number>>(() => new Set());
  const billPrintLocked = Boolean(
    currentOrder &&
    (lockedBillPrints.has(currentOrder.id) ||
      tables.some((table) => {
        const order = table.activeOrder || table.current_order;
        return order?.id === currentOrder.id && order.bill_print_locked;
      })),
  );
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [, setCustomerMatch] = useState<{
    id: string;
    name: string;
  } | null>(null);
  const [, setCustomerSearched] = useState(false);
  const phoneDebounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const tablePickerRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLElement>(null);
  // Set when the cart sent the server to pick a table, so the cart comes back ready to send.
  const reopenCartAfterTableRef = useRef(false);
  const phoneAbortRef = useRef<AbortController | null>(null);
  const [sending, setSending] = useState(false);
  // Synchronous re-entry guard: `sending` state updates too late to stop a second click fired before the first render.
  const sendInFlightRef = useRef(false);
  // Nonce and frozen target snapshot for the pending send attempt, paired with a signature of what defines it.
  // Reused while retrying that exact same attempt so a lost create response cannot switch to append on retry.
  const sendAttemptRef = useRef<{
    signature: string;
    nonce: string;
    snapshot: SendSnapshot;
  } | null>(null);
  const sendSeqRef = useRef(0);
  const addonModalSendSeqRef = useRef(0);
  // The phone's ticket sheet would cover the edit dialog, so it steps aside and comes back after.
  const reopenCartAfterEditRef = useRef(false);
  const editingDraftSendSeqRef = useRef(0);
  const selectedTableIdRef = useRef('');
  // The linked table is applied once; after an order is sent the table is cleared for the next one.
  const linkedTableAppliedRef = useRef(false);
  const orderLoadedTableIdRef = useRef('');
  const [orderLookupFailed, setOrderLookupFailed] = useState(false);
  const orderLoadSeqRef = useRef(0);
  const authSessionSeqRef = useRef(0);
  const activeUserIdRef = useRef<string | null>(null);
  const [autoLockMinutes, setAutoLockMinutes] = useState(0);
  const lastActivityRef = useRef(0);
  const liveDraftRef = useRef({
    tableId: '',
    draft: [] as DraftLine[],
    customerName: '',
    customerPhone: '',
    orderNotes: '',
  });
  const suspendedDraftRef = useRef<
    | (typeof liveDraftRef.current & {
        ownerId: string;
        attempt: typeof sendAttemptRef.current;
      })
    | null
  >(null);

  useEffect(() => {
    liveDraftRef.current = {
      tableId: selectedTableId,
      draft,
      customerName,
      customerPhone,
      orderNotes,
    };
  }, [selectedTableId, draft, customerName, customerPhone, orderNotes]);

  const loadUser = useCallback(async () => {
    if (!api || sendInFlightRef.current) return;
    const requestToken = localStorage.getItem(TOKEN_KEY);
    if (!requestToken) return;
    const sessionSeq = authSessionSeqRef.current;
    const res = await api.get('/api/auth/me');
    if (
      sendInFlightRef.current ||
      sessionSeq !== authSessionSeqRef.current ||
      localStorage.getItem(TOKEN_KEY) !== requestToken ||
      !res.data?.user
    ) {
      return;
    }
    const nextUser: User = res.data.user;
    setUser((prev) => {
      if (!prev || prev.id !== nextUser.id) return prev;
      if (
        prev.role === nextUser.role &&
        prev.name === nextUser.name &&
        prev.email === nextUser.email &&
        (prev.permission_ids || []).join(',') === (nextUser.permission_ids || []).join(',')
      ) {
        return prev;
      }
      return nextUser;
    });
  }, [api]);

  async function loadAll(options?: { allowWhileSending?: boolean }) {
    if (!api) return;
    if (sendInFlightRef.current && !options?.allowWhileSending) return;
    const session = authSessionSeqRef.current;
    const token = localStorage.getItem(TOKEN_KEY);
    const [categoriesRes, productsRes, tablesRes] = await Promise.all([
      api.get('/api/categories', { params: { active: 'true', menu_translations: 'true' } }),
      api.get('/api/products', { params: { active: 'true', menu_translations: 'true' } }),
      api.get('/api/tables', { params: { active: 'true' } }),
    ]);
    if (session !== authSessionSeqRef.current || token !== localStorage.getItem(TOKEN_KEY)) return;
    if (sendInFlightRef.current && !options?.allowWhileSending) return;
    setCategories(categoriesRes.data.categories || []);
    setProducts(productsRes.data.products || []);
    const loadedTables = tablesRes.data.tables || [];
    setTables(loadedTables);
    setBackupEnabled(tablesRes.data.backup_enabled !== false);
    setRotationPlanActive(tablesRes.data.rotation_plan_active === true);
    setTablesLoaded(true);
    const linkedTable = linkedTableAppliedRef.current ? undefined : pickLinkedTable(loadedTables);
    linkedTableAppliedRef.current = true;
    if (!selectedTableIdRef.current && linkedTable) {
      selectedTableIdRef.current = linkedTable.id;
      setSelectedTableId(linkedTable.id);
    }
  }

  function cancelPendingCustomerLookup() {
    clearTimeout(phoneDebounceRef.current);
    phoneAbortRef.current?.abort();
  }

  function fetchTableOrder(tableId: string) {
    return api!.get('/api/orders', {
      params: {
        table_id: tableId,
        type: 'dine_in',
        status: 'pending,preparing,ready,served',
        per_page: 1,
      },
    });
  }

  /** Picks up changes made elsewhere (payments at the POS, other staff) without disturbing the cart. */
  async function refreshLive() {
    if (!api || sendInFlightRef.current) return;
    const tableId = selectedTableIdRef.current;
    const loadSeq = orderLoadSeqRef.current;
    const orderLoaded = Boolean(tableId) && orderLoadedTableIdRef.current === tableId;
    const [tablesRes, orderRes] = await Promise.all([
      api.get('/api/tables', { params: { active: 'true' } }),
      orderLoaded ? fetchTableOrder(tableId).catch(() => null) : Promise.resolve(null),
    ]);
    if (sendInFlightRef.current) return;
    const keepIfSame =
      <T,>(next: T) =>
      (prev: T) =>
        JSON.stringify(prev) === JSON.stringify(next) ? prev : next;
    setTables(keepIfSame<Table[]>(tablesRes.data.tables || []));
    setBackupEnabled(tablesRes.data.backup_enabled !== false);
    setRotationPlanActive(tablesRes.data.rotation_plan_active === true);
    if (orderRes && loadSeq === orderLoadSeqRef.current && selectedTableIdRef.current === tableId) {
      setCurrentOrder(keepIfSame<Order | null>(orderRes.data.orders?.[0] || null));
    }
  }

  async function loadOrder(tableId: string, options?: { allowWhileSending?: boolean }) {
    if (!api || !tableId) return;
    if (sendInFlightRef.current && !options?.allowWhileSending) return;
    const loadSeq = ++orderLoadSeqRef.current;
    setOrderLookupFailed(false);
    if (!options?.allowWhileSending) {
      orderLoadedTableIdRef.current = '';
      setOrderLoadedTableId('');
    }
    cancelPendingCustomerLookup();
    try {
      const res = await fetchTableOrder(tableId);
      if (
        (sendInFlightRef.current && !options?.allowWhileSending) ||
        loadSeq !== orderLoadSeqRef.current ||
        selectedTableIdRef.current !== tableId
      ) {
        return;
      }
      const order = res.data.orders?.[0] || null;
      setCurrentOrder(order);
      const suspended = suspendedDraftRef.current;
      const pendingAttempt =
        sendAttemptRef.current?.snapshot.tableId === tableId
          ? sendAttemptRef.current.snapshot
          : suspended?.ownerId === activeUserIdRef.current && suspended.tableId === tableId
            ? suspended
            : null;
      if (pendingAttempt) {
        setCustomerName(pendingAttempt.customerName);
        setCustomerPhone(pendingAttempt.customerPhone);
      } else if (order?.customer) {
        setCustomerName(order.customer.name || '');
        setCustomerPhone(order.customer.phone || '');
      } else {
        setCustomerName('');
        setCustomerPhone('');
      }
      if (suspended && !sendInFlightRef.current) suspendedDraftRef.current = null;
      setCustomerMatch(null);
      setCustomerSearched(false);
      orderLoadedTableIdRef.current = tableId;
      setOrderLoadedTableId(tableId);
    } catch (error) {
      if (
        !options?.allowWhileSending &&
        !sendInFlightRef.current &&
        loadSeq === orderLoadSeqRef.current &&
        selectedTableIdRef.current === tableId
      ) {
        setCurrentOrder(null);
        orderLoadedTableIdRef.current = '';
        setOrderLoadedTableId('');
        setOrderLookupFailed(true);
      }
      throw error;
    }
  }

  // A guest's table order feeds the header's customer name and the order history.
  useEffect(() => {
    if (!api || !guestTable || !guestDeviceToken) return;
    let cancelled = false;
    const load = () =>
      api
        .get<{ order: GuestOrder | null; as_of: string; order_access?: unknown }>('/api/guest/order', {
          params: { table_id: guestTable.id, d: guestDeviceToken },
        })
        .then((res) => {
          if (cancelled) return;
          setGuestOrder(res.data.order);
          setGuestOrderAsOf(res.data.as_of);
          setGuestOrderAccess(readGuestOrderAccess(res.data.order_access));
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setGuestOrderLoaded(true);
        });
    void load();
    const timer = window.setInterval(load, LIVE_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [api, guestTable, guestDeviceToken]);

  useEffect(() => {
    if (!api || user || !guestTable || !guestDeviceToken) return;
    const storageKey = guestOrderStorageKey(guestTable.id);
    const submission = readGuestDevice(storageKey);
    if (!submission) return;
    try {
      if (JSON.parse(submission).device_token !== guestDeviceToken) return;
    } catch {
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let misses = 0;
    const check = async () => {
      if (controller.signal.aborted || readGuestDevice(storageKey) !== submission) return;
      try {
        const res = await api.post(guestOrderStatusPath, submission, {
          ...guestOrderJson,
          signal: controller.signal,
          validateStatus: (status) => status < 500,
        });
        if (controller.signal.aborted || readGuestDevice(storageKey) !== submission) return;
        if (res.status === 201 && typeof res.data?.order_number === 'string') {
          setGuestDeliveryStatus({ kind: 'received', orderNumber: res.data.order_number });
          return;
        }
        if (res.data?.code === 'order_needs_review') {
          setGuestDeliveryStatus({ kind: 'review' });
          return;
        }
        if (res.data?.code === 'order_queued') {
          misses = 0;
          setGuestDeliveryStatus({ kind: 'queued' });
        } else if (res.data?.code === 'order_not_found' && ++misses < 4) {
          // The original submission may still be committing when the page reloads.
        } else {
          if (res.status !== 404 || res.data?.code === 'order_not_found') {
            setGuestDeliveryStatus({ kind: 'failed' });
          }
          return;
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      timer = setTimeout(() => void check(), 2500);
    };
    void check();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [api, user, guestTable?.id, guestDeviceToken]);

  useEffect(() => {
    if (!api) return;
    let cancelled = false;
    const hasStaffToken = Boolean(localStorage.getItem(TOKEN_KEY));
    if (guestTableId && !hasStaffToken && !guestMenuPrefetchRef.current) {
      // Without a staff token the guest join cannot depend on /info or /me, so it races the menu.
      const storedDevice = readGuestDevice(guestDeviceStorageKey(guestTableId));
      const sticker = guestTableToken ? null : guestSticker;
      const joinBody = guestJoinBody(guestTableId, storedDevice, guestTableToken, sticker, null);
      guestMenuPrefetchRef.current = {
        startedAt: Date.now(),
        request: settle(api.get('/api/guest/menu')),
        join: {
          key: JSON.stringify(joinBody),
          request: settle(api.post('/api/guest/join', joinBody)),
        },
      };
    }
    // A guest phone has no staff token, so it skips the guaranteed-401 /me round trip.
    void Promise.allSettled([
      api.get<ServerAppInfo>('/api/server-app/info'),
      hasStaffToken ? api.get('/api/auth/me') : Promise.resolve(null),
    ]).then(([info, me]) => {
      if (cancelled) return;
      if (info.status === 'fulfilled') {
        setRegional(info.value.data);
        if (me.status === 'fulfilled' && me.value) setUser(me.value.data.user);
      } else if ((info.reason as { response?: { status?: number } })?.response?.status === 404) {
        setDisabled(true);
      }
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the QR address is read once on mount.
  }, [api, guestTableId]);

  useEffect(() => {
    if (!api) return;
    const controller = new AbortController();
    let refreshing = false;
    const refreshBranding = async () => {
      if (refreshing || document.visibilityState === 'hidden') return;
      refreshing = true;
      try {
        const { data } = await api.get<ServerAppInfo>('/api/server-app/info', {
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setRegional(data);
      } catch {
        // Keep the current ordering screen usable when a refresh cannot connect.
      } finally {
        refreshing = false;
      }
    };
    window.addEventListener('focus', refreshBranding);
    document.addEventListener('visibilitychange', refreshBranding);
    return () => {
      controller.abort();
      window.removeEventListener('focus', refreshBranding);
      document.removeEventListener('visibilitychange', refreshBranding);
    };
  }, [api]);

  const userId = user?.id;

  useEffect(() => {
    activeUserIdRef.current = userId ?? null;
  }, [userId]);

  useEffect(() => {
    if (!api || !userId) return;
    let cancelled = false;
    const session = authSessionSeqRef.current;
    const token = localStorage.getItem(TOKEN_KEY);
    const refresh = () => {
      api
        .get('/api/settings/auto_lock_minutes')
        .then((response) => {
          if (
            cancelled ||
            session !== authSessionSeqRef.current ||
            token !== localStorage.getItem(TOKEN_KEY)
          )
            return;
          const minutes = Number(response.data?.setting?.value);
          if ([0, 1, 5, 15, 30].includes(minutes)) setAutoLockMinutes(minutes);
        })
        .catch(() => {});
    };
    lastActivityRef.current = Date.now();
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', refresh);
    };
  }, [api, userId]);

  useEffect(() => {
    if (!api || !userId || autoLockMinutes <= 0) return;
    const timeout = autoLockMinutes * 60_000;
    let timer: ReturnType<typeof setTimeout>;
    let locked = false;
    const lock = () => {
      if (locked) return;
      locked = true;
      const token = localStorage.getItem(TOKEN_KEY);
      suspendedDraftRef.current = {
        ...liveDraftRef.current,
        ownerId: userId,
        attempt: sendAttemptRef.current,
      };
      authSessionSeqRef.current += 1;
      orderLoadSeqRef.current += 1;
      sendSeqRef.current += 1;
      cancelPendingCustomerLookup();
      localStorage.removeItem(TOKEN_KEY);
      sendAttemptRef.current = null;
      selectedTableIdRef.current = '';
      orderLoadedTableIdRef.current = '';
      activeUserIdRef.current = null;
      setUser(null);
      setTableTab(0);
      setPassword('');
      setDraft([]);
      setOrderNotes('');
      setCustomerName('');
      setCustomerPhone('');
      setCustomerMatch(null);
      setCustomerSearched(false);
      setSelectedTableId('');
      setOrderLoadedTableId('');
      setCurrentOrder(null);
      setAddonModalProduct(null);
      setEditingDraftLine(null);
      setMoveTableModalOpen(false);
      setMobileCartOpen(false);
      setAutoLockMinutes(0);
      if (token)
        void api
          .post('/api/auth/logout', {}, { headers: { Authorization: `Bearer ${token}` } })
          .catch(() => {});
    };
    const check = () => {
      const remaining = timeout - (Date.now() - lastActivityRef.current);
      if (remaining <= 0) lock();
      else timer = setTimeout(check, remaining);
    };
    const activity = () => {
      lastActivityRef.current = Date.now();
      clearTimeout(timer);
      timer = setTimeout(check, timeout);
    };
    const visible = () => {
      if (document.visibilityState === 'visible') {
        clearTimeout(timer);
        check();
      }
    };
    const events = ['pointerdown', 'keydown', 'touchstart', 'wheel', 'mousemove'] as const;
    events.forEach((event) => window.addEventListener(event, activity, { passive: true }));
    document.addEventListener('visibilitychange', visible);
    check();
    return () => {
      clearTimeout(timer);
      events.forEach((event) => window.removeEventListener(event, activity));
      document.removeEventListener('visibilitychange', visible);
    };
  }, [api, userId, autoLockMinutes]);

  const [quickOrderUser, setQuickOrderUser] = useState(user);
  const [staffOrdering, setStaffOrdering] = useState<StaffOrderingConfig>(EMPTY_STAFF_ORDERING);
  const [orderingPrefs, setOrderingPrefs] = useState<StaffOrderingPrefs>(() =>
    loadStaffOrderingPrefs(user?.id),
  );
  if (quickOrderUser !== user) {
    setQuickOrderUser(user);
    setQuickOrder(EMPTY_QUICK_ORDER);
    setStaffOrdering(EMPTY_STAFF_ORDERING);
    setOrderingPrefs(loadStaffOrderingPrefs(user?.id));
  }
  function saveOrderingPrefs(prefs: StaffOrderingPrefs) {
    setOrderingPrefs(prefs);
    if (!user) return;
    try {
      window.localStorage.setItem(staffOrderingPrefsStorageKey(user.id), JSON.stringify(prefs));
    } catch {
      // Private browsing can refuse storage; the choice still applies until the page reloads.
    }
  }
  useEffect(() => {
    if (!userId || !api) return;
    let cancelled = false;
    api
      .get('/api/products/popular', { params: { limit: 50 } })
      .then((res) => !cancelled && setPopularIds(res.data.product_ids || []))
      .catch(() => !cancelled && setPopularIds(null));
    api
      .get('/api/bestseller/badges')
      .then((res) => !cancelled && setStaffBestsellers(res.data?.badge ? res.data : null))
      .catch(() => !cancelled && setStaffBestsellers(null));
    api
      .get('/api/smart-menu/menu-meta')
      .then((res) => !cancelled && setStaffSmartMeta(readSmartMenuMeta(res.data)))
      .catch(() => !cancelled && setStaffSmartMeta(null));
    api
      .get('/api/quick-order')
      .then((res) => !cancelled && setQuickOrder(readQuickOrderData(res.data)))
      .catch(() => {});
    api
      .get('/api/staff-ordering')
      .then((res) => !cancelled && setStaffOrdering(readStaffOrderingConfig(res.data)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, api]);

  function saveQuickOrderPrefs(patch: Partial<QuickOrderPrefs>) {
    const userId = activeUserIdRef.current;
    setQuickOrder((current) => ({ ...current, prefs: { ...current.prefs, ...patch } }));
    if (!api || !userId) return;
    const pending = quickOrderPrefsPatchRef.current;
    quickOrderPrefsPatchRef.current = {
      userId,
      patch: pending?.userId === userId ? { ...pending.patch, ...patch } : patch,
    };
    window.clearTimeout(quickOrderPrefsTimerRef.current);
    quickOrderPrefsTimerRef.current = window.setTimeout(() => {
      const queued = quickOrderPrefsPatchRef.current;
      quickOrderPrefsPatchRef.current = null;
      if (!queued || queued.userId !== activeUserIdRef.current) return;
      void api.put('/api/quick-order/prefs', queued.patch).catch(() => {});
    }, QUICK_ORDER_PREFS_SAVE_MS);
  }

  function refreshQuickOrderLists() {
    const userId = activeUserIdRef.current;
    if (!api || !userId) return;
    void api
      .get('/api/quick-order')
      .then((res) => {
        if (activeUserIdRef.current !== userId) return;
        const { frequent, recent } = readQuickOrderData(res.data);
        setQuickOrder((current) => ({ ...current, frequent, recent }));
      })
      .catch(() => {});
  }

  const quickFilters = useMemo<QuickFilter[]>(
    () =>
      buildMenuQuickFilters({
        categories,
        products,
        rankedIds: popularIds,
        hasTag: (product, tag) => hasTag(product.tags, tag),
        labels: {
          food: t('menuFood'),
          foodEmpty: t('menuFoodEmpty'),
          drinks: t('menuDrinks'),
          drinksEmpty: t('menuDrinksEmpty'),
          popular: t('menuPopular'),
          popularEmpty: t('menuPopularEmpty'),
          recommended: t('menuRecommended'),
          recommendedEmpty: t('menuRecommendedEmpty'),
          promotion: t('menuPromotion'),
          promotionEmpty: t('menuPromotionEmpty'),
        },
      }),
    [categories, products, popularIds, t],
  );
  // The shortcut lists read the base text, so a translated menu item is matched by its own row.
  const shownQuickFilters = useMemo<QuickFilter[]>(() => {
    if (!menuLocale) return quickFilters;
    const baseById = new Map(products.map((product) => [String(product.id), product]));
    const base = (product: Product) => baseById.get(String(product.id)) ?? product;
    return quickFilters.map((filter) => ({
      ...filter,
      match: (product) => filter.match(base(product)),
      rank: filter.rank ? (product) => filter.rank!(base(product)) : undefined,
    }));
  }, [quickFilters, products, menuLocale]);

  useEffect(() => {
    if (!userId || !api) return;
    const controller = new AbortController();
    const session = authSessionSeqRef.current;
    const options = {
      params: { active: 'true', menu_translations: 'true' },
      signal: controller.signal,
    };
    const isCurrent = () => !controller.signal.aborted && session === authSessionSeqRef.current;
    Promise.all([
      api.get('/api/categories', options),
      api.get('/api/products', options),
      api.get('/api/tables', options),
    ])
      .then(([categoriesRes, productsRes, tablesRes]) => {
        if (!isCurrent() || sendInFlightRef.current) return;
        setCategories(categoriesRes.data.categories || []);
        setProducts(productsRes.data.products || []);
        const loadedTables = tablesRes.data.tables || [];
        setTables(loadedTables);
        setBackupEnabled(tablesRes.data.backup_enabled !== false);
        setRotationPlanActive(tablesRes.data.rotation_plan_active === true);
        setTablesLoaded(true);
        const linkedTable = linkedTableAppliedRef.current
          ? undefined
          : pickLinkedTable(loadedTables);
        linkedTableAppliedRef.current = true;
        if (!selectedTableIdRef.current && linkedTable) {
          selectedTableIdRef.current = linkedTable.id;
          setSelectedTableId(linkedTable.id);
        }
      })
      .catch((error) => {
        if (!isCurrent()) return;
        if (error?.response?.status === 401) setUser(null);
        else showError(t('couldNotLoadData'));
      });
    return () => controller.abort();
  }, [api, userId, t, showError]);

  const refreshLiveRef = useRef(refreshLive);
  useEffect(() => {
    refreshLiveRef.current = refreshLive;
  });
  useEffect(() => {
    if (!user || !api) return;
    const refresh = () => {
      if (document.visibilityState !== 'visible') return;
      refreshLiveRef.current().catch(() => {});
    };
    const timer = setInterval(refresh, LIVE_REFRESH_MS);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [api, user]);

  // A table QR opens the app as a guest bound to that one table until someone signs in. The phone
  // joins the table's open session once and keeps the device token it gets for its orders; a
  // sticker scan joins only after a tap, and waits for staff while the table is not open.
  useEffect(() => {
    if (!api || user || !guestTableId || loading) return;
    let cancelled = false;
    let poll: ReturnType<typeof setTimeout> | undefined;
    const storageKey = guestDeviceStorageKey(guestTableId);
    const storedDevice = readGuestDevice(storageKey);
    const fail = (error: unknown) => {
      if (cancelled) return;
      const data = (
        error as {
          response?: { data?: { code?: string; table?: { id: string; name: string } } };
        }
      )?.response?.data;
      const code = data?.code;
      setGuestTable(null);
      if ((code === 'table_not_open' || code === 'unlock_declined') && data?.table) {
        setGuestGate({ kind: code === 'unlock_declined' ? 'declined' : 'tap', table: data.table });
        return;
      }
      setGuestGate(null);
      setGuestClosed(code === 'guest_ordering_disabled');
      setGuestExpired(code === 'qr_expired');
    };
    const done = () => {
      if (!cancelled) setGuestChecked(true);
    };
    // A sticker at an open table goes straight to the menu; only a closed table asks for a tap.
    const sticker = guestTableToken ? null : guestSticker;
    if (guestTapped && !guestUnlockKeyRef.current) {
      guestUnlockKeyRef.current = createPaymentIdempotencyKey();
    }
    const prefetched = guestMenuPrefetchRef.current;
    guestMenuPrefetchRef.current = null;
    const fresh = prefetched && Date.now() - prefetched.startedAt < GUEST_MENU_PREFETCH_MAX_AGE_MS;
    const menuPromise = fresh ? prefetched.request : settle(api.get('/api/guest/menu'));
    const joinBody = guestJoinBody(
      guestTableId,
      storedDevice,
      guestTableToken,
      sticker,
      sticker && guestTapped ? guestUnlockKeyRef.current : null,
    );
    const joinPromise =
      fresh && prefetched.join.key === JSON.stringify(joinBody)
        ? prefetched.join.request.then((result) => {
            if (!result.response) throw result.error;
            return result.response;
          })
        : api.post('/api/guest/join', joinBody);
    joinPromise
      .then(async (joinRes) => {
        if (cancelled) return;
        const table = joinRes.data.table as { id: string; name: string };
        if (joinRes.status === 202) {
          setGuestGate({ kind: 'waiting', table });
          poll = setTimeout(() => setGuestJoinRound((round) => round + 1), 3000);
          return;
        }
        const deviceToken = joinRes.data.device_token as string;
        writeGuestDevice(storageKey, deviceToken);
        const menuResult = await menuPromise;
        if (!menuResult.response) throw menuResult.error;
        const menuRes = menuResult.response;
        if (cancelled) return;
        setGuestDeviceToken(deviceToken);
        setGuestGate(null);
        setGuestExpired(false);
        setGuestTable(table);
        setTables([{ id: table.id, name: table.name }]);
        setTablesLoaded(true);
        setCategories(menuRes.data.categories || []);
        setProducts(menuRes.data.products || []);
        setGuestBestsellerBadge(menuRes.data.bestseller_badge ?? null);
        setGuestSmartMeta(readSmartMenuMeta(menuRes.data.smart_menu));
        selectedTableIdRef.current = table.id;
        setSelectedTableId(table.id);
        orderLoadedTableIdRef.current = table.id;
        setOrderLoadedTableId(table.id);
      })
      .catch(fail)
      .finally(done);
    return () => {
      cancelled = true;
      if (poll) clearTimeout(poll);
    };
  }, [
    api,
    user,
    guestTableId,
    guestTableToken,
    guestSticker,
    guestTapped,
    loading,
    guestJoinRound,
  ]);

  const askStaffAgain = () => {
    guestUnlockKeyRef.current = null;
    setGuestJoinRound((round) => round + 1);
  };

  const orderLookupKey = `${userId ?? ''}|${selectedTableId ?? ''}`;
  const [lookedUpKey, setLookedUpKey] = useState(orderLookupKey);
  if (lookedUpKey !== orderLookupKey) {
    setLookedUpKey(orderLookupKey);
    setOrderLookupFailed(false);
  }
  useEffect(() => {
    if (!selectedTableId || !userId || !api) return;
    let cancelled = false;
    const loadSeq = ++orderLoadSeqRef.current;
    const targetTableId = selectedTableId;
    orderLoadedTableIdRef.current = '';
    cancelPendingCustomerLookup();
    fetchTableOrder(targetTableId)
      .then((res) => {
        if (
          cancelled ||
          sendInFlightRef.current ||
          loadSeq !== orderLoadSeqRef.current ||
          selectedTableIdRef.current !== targetTableId
        ) {
          return;
        }
        const order = res.data.orders?.[0] || null;
        setCurrentOrder(order);
        const suspended = suspendedDraftRef.current;
        const pendingAttempt =
          sendAttemptRef.current?.snapshot.tableId === targetTableId
            ? sendAttemptRef.current.snapshot
            : suspended?.ownerId === activeUserIdRef.current && suspended.tableId === targetTableId
              ? suspended
              : null;
        if (pendingAttempt) {
          setCustomerName(pendingAttempt.customerName);
          setCustomerPhone(pendingAttempt.customerPhone);
        } else if (order?.customer) {
          setCustomerName(order.customer.name || '');
          setCustomerPhone(order.customer.phone || '');
        } else {
          setCustomerName('');
          setCustomerPhone('');
        }
        if (suspended && !sendInFlightRef.current) suspendedDraftRef.current = null;
        setCustomerMatch(null);
        setCustomerSearched(false);
        orderLoadedTableIdRef.current = targetTableId;
        setOrderLoadedTableId(targetTableId);
      })
      .catch(() => {
        if (
          !cancelled &&
          !sendInFlightRef.current &&
          loadSeq === orderLoadSeqRef.current &&
          selectedTableIdRef.current === targetTableId
        ) {
          setCurrentOrder(null);
          orderLoadedTableIdRef.current = '';
          setOrderLoadedTableId('');
          setOrderLookupFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, selectedTableId, userId]);

  useEffect(() => {
    if (!userId || !api) return;
    const onFocus = () => {
      loadUser().catch(() => {});
    };
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
    };
  }, [api, loadUser, userId]);

  useEffect(() => {
    return () => {
      clearTimeout(phoneDebounceRef.current);
      phoneAbortRef.current?.abort();
    };
  }, []);

  function handleOrderNotesChange(value: string) {
    if (sendInFlightRef.current) return;
    setOrderNotes(value.slice(0, 200));
  }

  function movePendingSendAttempt(
    sourceTableId: string,
    targetTableId: string,
    targetTableName?: string,
  ) {
    const attempt = sendAttemptRef.current;
    if (attempt?.snapshot.tableId !== sourceTableId) return;
    const snapshot: SendSnapshot = {
      ...attempt.snapshot,
      tableId: targetTableId,
      requestTableId: attempt.snapshot.requestTableId ?? sourceTableId,
      tableName: targetTableName ?? attempt.snapshot.tableName,
    };
    sendAttemptRef.current = {
      signature: sendAttemptSignature(
        targetTableId,
        snapshot.draftLines,
        snapshot.customerName,
        snapshot.customerPhone,
        snapshot.orderNotes,
      ),
      nonce: attempt.nonce,
      snapshot,
    };
  }

  /** Moves the open order to a free table, or merges all its items into another table's order. */
  async function transferOrderTo(mode: TransferMode, target: TransferTable) {
    if (!api || !currentOrder || !selectedTableId || sendInFlightRef.current) return;
    if (mode === 'move' && !canMoveTable) return;
    setTransferring(true);
    try {
      if (mode === 'move') {
        await api.post(`/api/tables/${selectedTableId}/move-order`, {
          target_table_id: target.id,
          order_id: currentOrder.id,
        });
        movePendingSendAttempt(selectedTableId, target.id, target.name);
      } else {
        await api.post(`/api/orders/${currentOrder.id}/merge-table`, {
          target_table_id: target.id,
        });
      }
      toast.success(
        mode === 'move'
          ? t('tableMoved', { name: target.name })
          : t('tablesMerged', { name: target.name }),
      );
      setTransferMode(null);
      const listWasOpen = orderedItemsOpen;
      await loadAll({ allowWhileSending: true }).catch(() => {});
      selectTable(target.id);
      // Started from the ordered-items list: show it again for the table the items went to.
      if (listWasOpen) setOrderedItemsOpen(true);
    } catch (error: unknown) {
      const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
      if (code === 'source_billed') showError(t('mergeBlockedBilled'));
      else if (code === 'source_discount') showError(t('mergeBlockedDiscount'));
      else if (code === 'target_paying') showError(t('mergeBlockedPaying'));
      else if (code === 'target_empty') showError(t('tableHasNoOrder', { name: target.name }));
      else
        toastApiError(
          error,
          mode === 'move' ? t('moveTableFailed') : t('mergeTableFailed'),
          apiErrorT,
        );
    } finally {
      setTransferring(false);
    }
  }

  /** A guest asks staff to bring the bill; the POS alerts and times the wait, nothing prints. */
  async function requestGuestBill(): Promise<GuestBillRequestFailure | null> {
    if (!api || !guestTable || !guestDeviceToken) return 'failed';
    try {
      const res = await api.post<{ bill_requested_at: string | null }>(
        '/api/guest/bill-request',
        { table_id: guestTable.id, device_token: guestDeviceToken },
        guestOrderJson,
      );
      setGuestOrder((order) =>
        order ? { ...order, bill_requested_at: res.data.bill_requested_at } : order,
      );
      return null;
    } catch (error) {
      const code = axios.isAxiosError<{ code?: string }>(error)
        ? error.response?.data?.code
        : undefined;
      if (code === 'no_open_order' || code === 'served_unconfirmed') return 'nothing_to_bill';
      if (code === 'weight_pending') return 'weight_pending';
      return 'failed';
    }
  }

  /** Prints the table's bill and records the request, so the POS times the wait for payment. */
  async function requestBill() {
    if (!api || !currentOrder || billPrintLocked) return;
    const orderId = currentOrder.id;
    const token = localStorage.getItem(TOKEN_KEY);
    if (!token || billPrintInFlight.current.has(orderId)) return;
    const session = authSessionSeqRef.current;
    const isCurrent = () =>
      authSessionSeqRef.current === session && localStorage.getItem(TOKEN_KEY) === token;
    billPrintInFlight.current.add(orderId);
    setLockedBillPrints((current) => new Set(current).add(orderId));
    let keepLocked = false;
    try {
      const { data } = await api.post(
        `/api/orders/${orderId}/bill-request`,
        {},
        { headers: { Authorization: `Bearer ${token}` } },
      );
      if (!isCurrent()) return;
      if (data?.order) {
        setCurrentOrder((order) =>
          order && order.id === data.order.id
            ? { ...order, ...data.order, items: order.items }
            : order,
        );
      }

      const printed = await printOrderSlip(orderId, token, isCurrent);
      if (printed === 'cancelled' || !isCurrent()) return;
      keepLocked =
        typeof printed === 'object' || printed === 'already-printed' || printed === 'failed-locked';
      if (typeof printed === 'object') {
        toast.success(
          printed.invoiceNumber
            ? t('invoicePrinted', { number: printed.invoiceNumber })
            : t('billRequested'),
        );
      } else if (printed === 'already-printed') toast(t('billAlreadyPrinted'));
      else if (printed === 'not-allowed') toast.success(t('billRequestNotified'));
      else showError(t('billRequestCashierPrintFailed'));
    } catch (error: unknown) {
      if (!isCurrent()) return;
      const code = (error as { response?: { data?: { code?: string } } })?.response?.data?.code;
      if (code === 'weight_pending') showError(t('billBlockedPricePending'));
      else if (code === 'served_unconfirmed') showError(t('billBlockedNotServed'));
      else toastApiError(error, t('billRequestFailed'), apiErrorT);
    } finally {
      billPrintInFlight.current.delete(orderId);
      if (!keepLocked) {
        setLockedBillPrints((current) => {
          const next = new Set(current);
          next.delete(orderId);
          return next;
        });
      }
    }
  }

  async function approveKitchenPrice(item: OrderedItem) {
    const entryId = kitchenPricesToApprove.get(item.id);
    if (!api || !currentOrder || entryId === undefined) return;
    const orderId = item.order_id ?? currentOrder.id;
    try {
      await api.patch(`/api/orders/${orderId}/items/${item.id}/approve-kitchen-price`, {
        price_entry_id: entryId,
      });
      setTables((current) =>
        current.map((table) => ({
          ...table,
          table_price_items: table.table_price_items?.filter(
            (price) => price.price_entry_id !== entryId,
          ),
        })),
      );
    } catch (error) {
      toastApiError(error, t('approveKitchenPriceFailed'), apiErrorT);
      await refreshLive().catch(() => {});
    }
  }

  /** Packs a sent item to go, cancels one still waiting, or confirms a served one reached the table. */
  async function changeSentItem(itemId: number, change: 'takeaway' | 'cancel' | 'confirm-served') {
    if (!api || !currentOrder || sendInFlightRef.current) return;
    const tableId = selectedTableIdRef.current;
    try {
      await api.patch(
        `/api/orders/${currentOrder.id}/items/${itemId}/${change}`,
        change === 'cancel' ? { reason: 'Cancelled from the Server App' } : {},
      );
      toast.success(
        change === 'cancel'
          ? t('itemCancelled')
          : change === 'confirm-served'
            ? t('itemServedConfirmed')
            : t('itemChangedToTakeaway'),
      );
    } catch (error: unknown) {
      toastApiError(error, t('itemChangeFailed'), apiErrorT);
    }
    if (tableId) await loadOrder(tableId).catch(() => {});
  }

  /** Confirms several dishes reached the table together; all or none are saved. */
  async function confirmServedMany(items: OrderedItem[]): Promise<boolean> {
    if (!api || !currentOrder || sendInFlightRef.current) return false;
    const tableId = selectedTableIdRef.current;
    let done = false;
    try {
      await api.post(`/api/orders/${currentOrder.id}/items/confirm-served`, {
        item_ids: items.map((item) => item.id),
      });
      toast.success(t('itemsServedConfirmed', { count: items.length }));
      done = true;
    } catch (error: unknown) {
      toastApiError(error, t('itemChangeFailed'), apiErrorT);
    }
    if (tableId) await loadOrder(tableId).catch(() => {});
    return done;
  }

  function clearSelectedTable() {
    selectedTableIdRef.current = '';
    setOrderLookupFailed(false);
    orderLoadedTableIdRef.current = '';
    orderLoadSeqRef.current += 1;
    cancelPendingCustomerLookup();
    setOrderLoadedTableId('');
    setCurrentOrder(null);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerMatch(null);
    setCustomerSearched(false);
    setOrderedItemsOpen(false);
    setSelectedTableId('');
  }

  function selectTable(tableId: string) {
    if (sendInFlightRef.current) return;
    if (tableId === selectedTableIdRef.current) {
      if (orderLookupFailed) {
        loadOrder(tableId).catch(() => showError(t('couldNotLoadData')));
      }
      return;
    }
    selectedTableIdRef.current = tableId;
    setMoveTableModalOpen(false);
    setOrderLookupFailed(false);
    orderLoadedTableIdRef.current = '';
    setOrderLoadedTableId('');
    orderLoadSeqRef.current += 1;
    cancelPendingCustomerLookup();
    setCurrentOrder(null);
    const pendingAttempt =
      sendAttemptRef.current?.snapshot.tableId === tableId ? sendAttemptRef.current.snapshot : null;
    setCustomerName(pendingAttempt?.customerName ?? '');
    setCustomerPhone(pendingAttempt?.customerPhone ?? '');
    setCustomerMatch(null);
    setCustomerSearched(false);
    setOrderedItemsOpen(false);
    setSelectedTableId(tableId);
  }

  function selectTableFromPicker(tableId: string) {
    if (
      smartToolbar &&
      draft.length > 0 &&
      selectedTableIdRef.current &&
      tableId !== selectedTableIdRef.current
    ) {
      setPendingTableSwitch(tableId);
      return;
    }
    applyTableFromPicker(tableId);
  }

  function applyTableFromPicker(tableId: string) {
    const table = alertTables.find((table) => table.id === tableId);
    if (!table || sendInFlightRef.current) return;
    if (smartToolbar)
      setViewMode(tablePanelReturn === 'table-selector' ? 'category' : tablePanelReturn);
    selectTable(table.id);
    if (!isWide) setTablePickerOpen(false);
    setSidebarTablesExpanded(false);
    const order = table.activeOrder || table.current_order;
    if (order?.serve_confirm_requested_at || savedPriceTableIds.has(table.id)) {
      setOrderedItemsOpen(true);
    }
    if (reopenCartAfterTableRef.current) {
      reopenCartAfterTableRef.current = false;
      if (!isWide) setMobileCartOpen(true);
    }
  }

  function openAddonModal(
    product: Product,
    quantity: number,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current) return;
    addonModalSendSeqRef.current = sendSeqRef.current;
    setAddonModalQuantity(quantity);
    setAddonModalVariant(variant);
    setAddonModalProduct(product);
  }

  function openEditDraftModal(line: DraftLine) {
    if (sendInFlightRef.current) return;
    editingDraftSendSeqRef.current = sendSeqRef.current;
    reopenCartAfterEditRef.current = mobileCartOpen;
    setMobileCartOpen(false);
    setEditingDraftLine(line);
  }

  const loginInFlightRef = useRef(false);
  async function handleLogin(event?: FormEvent, code = password) {
    event?.preventDefault();
    if (!api || loginInFlightRef.current || !/^\d{4}$/.test(code)) return;
    loginInFlightRef.current = true;
    setLoginLoading(true);
    try {
      const res = await api.post('/api/auth/login', {
        staff_code: code,
      });
      authSessionSeqRef.current += 1;
      localStorage.setItem(TOKEN_KEY, res.data.access_token);
      const suspended = suspendedDraftRef.current;
      if (suspended && suspended.ownerId === res.data.user.id) {
        selectedTableIdRef.current = suspended.tableId;
        setSelectedTableId(suspended.tableId);
        setDraft(suspended.draft);
        setCustomerName(suspended.customerName);
        setCustomerPhone(suspended.customerPhone);
        setOrderNotes(suspended.orderNotes);
        sendAttemptRef.current = suspended.attempt;
      } else if (suspended) {
        const hadDraft =
          suspended.draft.length > 0 ||
          Boolean(suspended.attempt) ||
          Boolean(suspended.orderNotes.trim()) ||
          Boolean(suspended.customerName.trim()) ||
          Boolean(suspended.customerPhone.trim());
        suspendedDraftRef.current = null;
        if (hadDraft) {
          toast(t('draftDiscardedOnUserChange'));
        }
      }
      activeUserIdRef.current = res.data.user.id;
      setUser(res.data.user);
      setProfileOpen(!suspended || suspended.ownerId !== res.data.user.id);
      setShowLogin(false);
    } catch (error: unknown) {
      toastApiError(error, t('signInFailed'), apiErrorT);
    } finally {
      setLoginLoading(false);
      loginInFlightRef.current = false;
    }
  }

  const loginVisible = showLogin || (!user && !guestTable);
  useEffect(() => {
    if (!user) return;
    const token = localStorage.getItem(TOKEN_KEY);
    let expiresAt = 0;
    try {
      expiresAt =
        JSON.parse(atob((token ?? '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp *
        1000;
    } catch {
      return;
    }
    if (!Number.isFinite(expiresAt)) return;
    const endSession = () => {
      localStorage.removeItem(TOKEN_KEY);
      setUser(null);
    };
    const remaining = expiresAt - Date.now();
    if (remaining <= 0) {
      endSession();
      return;
    }
    const timer = setTimeout(endSession, Math.min(remaining, 2 ** 31 - 1));
    const onVisible = () => {
      if (document.visibilityState === 'visible' && Date.now() >= expiresAt) endSession();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [user]);

  async function logout() {
    setProfileOpen(false);
    authSessionSeqRef.current += 1;
    try {
      await api?.post('/api/auth/logout');
    } catch {}
    localStorage.removeItem(TOKEN_KEY);
    setUser(null);
    setViewMode('category');
    setLastSearch('');
  }

  function addDraftLine(
    product: Product,
    quantity: number,
    addons: Addon[],
    specialInstructions: string,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current) return;
    const recommendationId = takePendingRecommendation(product.id);
    setDraft((lines) => {
      const lineId = generateCartItemId(
        product.id,
        variant?.id ?? null,
        addons,
        specialInstructions,
      );
      const existing = lines.find((line) => line.id === lineId);
      if (existing) {
        return lines.map((line) =>
          line.id === lineId ? { ...line, quantity: line.quantity + quantity } : line,
        );
      }
      return [
        ...lines,
        {
          id: lineId,
          product,
          quantity,
          addons,
          special_instructions: specialInstructions,
          variant,
          ...(recommendationId ? { recommendation_id: recommendationId } : {}),
        },
      ];
    });
    if (!recommendationId) offerSuggestions();
  }

  function updateDraftLine(
    lineId: string,
    quantity: number,
    addons: Addon[],
    specialInstructions: string,
    variant: ProductVariant | null = null,
  ) {
    if (sendInFlightRef.current) return;
    setDraft((lines) => {
      const target = lines.find((line) => line.id === lineId);
      if (!target) return lines;

      const newId = generateCartItemId(
        target.product.id,
        (variant ?? target.variant)?.id ?? null,
        addons,
        specialInstructions,
      );
      if (newId === lineId) {
        return lines.map((line) =>
          line.id === lineId
            ? {
                ...line,
                quantity,
                addons,
                special_instructions: specialInstructions,
                variant: variant ?? target.variant ?? null,
              }
            : line,
        );
      }

      // The edit produced a config that matches another existing line — merge into it.
      const collision = lines.find((line) => line.id === newId && line.id !== lineId);
      if (collision) {
        return lines
          .filter((line) => line.id !== lineId)
          .map((line) =>
            line.id === newId ? { ...line, quantity: line.quantity + quantity } : line,
          );
      }
      return lines.map((line) =>
        line.id === lineId
          ? {
              ...line,
              id: newId,
              quantity,
              addons,
              special_instructions: specialInstructions,
              variant: variant ?? target.variant ?? null,
            }
          : line,
      );
    });
  }

  function removeDraftLine(lineId: string) {
    if (sendInFlightRef.current) return;
    setDraft((lines) => lines.filter((line) => line.id !== lineId));
  }

  function changeQty(lineId: string, delta: number) {
    if (sendInFlightRef.current) return;
    setDraft((lines) =>
      lines
        .map((line) => (line.id === lineId ? { ...line, quantity: line.quantity + delta } : line))
        .filter((line) => line.quantity > 0),
    );
  }

  async function ensureCustomer(
    submittedName: string,
    submittedPhone: string,
    token: string,
    isCurrent: () => boolean,
  ): Promise<string | null> {
    if (!api) return null;
    const name = submittedName.trim();
    const rawPhone = submittedPhone.trim();
    if (!name && !rawPhone) return null;
    let normalizedPhone: string | undefined = undefined;
    if (rawPhone) {
      const parsed = regional?.country
        ? (await import('@/lib/phone')).parsePhone(rawPhone, regional.country)
        : null;
      normalizedPhone = parsed ? parsed.e164 : rawPhone;
      try {
        const lookup = await api.get('/api/crm/lookup', {
          params: { phone: normalizedPhone },
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!isCurrent()) throw new Error('Session changed');
        if (lookup.data.found && lookup.data.customer?.id) return lookup.data.customer.id;
      } catch {
        if (!isCurrent()) throw new Error('Session changed');
      }
    }
    if (!isCurrent()) throw new Error('Session changed');
    const fallbackName = name || t('guestFallbackName', { last4: rawPhone.slice(-4) });
    const res = await api.post(
      '/api/customers',
      {
        name: fallbackName,
        phone: normalizedPhone || undefined,
      },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!isCurrent()) throw new Error('Session changed');
    return res.data.customer?.id || null;
  }

  // Stays quiet on every failure: the kitchen display already flags an unprinted ticket, and these
  // devices can be in a customer's hands.
  async function printKotForOrder(
    orderId: number,
    orderForPrint: Record<string, unknown>,
    token: string,
    isCurrent: () => boolean,
  ) {
    if (!api || !isCurrent()) return;
    try {
      await api.post(
        '/api/printers/print-kot',
        {
          orderId,
          items: orderForPrint.items,
        },
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch {}
  }

  async function printOrderSlip(
    orderId: number,
    token: string,
    isCurrent: () => boolean,
  ): Promise<
    | { invoiceNumber?: string }
    | 'not-allowed'
    | 'unavailable'
    | 'failed'
    | 'cancelled'
    | 'already-printed'
    | 'failed-locked'
  > {
    if (!api || !isCurrent()) return 'cancelled';
    try {
      const { data } = await api.post<{ bill_number?: string }>(
        '/api/printers/print-bill',
        { orderId },
        { headers: { Authorization: `Bearer ${token}` } },
      );
      return isCurrent() ? { invoiceNumber: data?.bill_number } : 'cancelled';
    } catch (printError: unknown) {
      if (!isCurrent()) return 'cancelled';
      const response = axios.isAxiosError(printError) ? printError.response : undefined;
      if (response?.data?.code === 'BILL_ALREADY_PRINTED') return 'already-printed';
      if (response?.data?.staff_print_locked === true) return 'failed-locked';
      if (response?.status === 400) return 'unavailable';
      if (response?.status === 403 && response.data?.code === 'BILL_PRINTING_DISABLED') {
        return 'not-allowed';
      }
      return 'failed';
    }
  }

  async function sendGuestDraft() {
    if (!api || !guestTable || draft.length === 0 || sendInFlightRef.current) {
      return;
    }
    const lines = draft.map((line) => ({
      ...line,
      addons: line.addons.map((addon) => ({ ...addon })),
    }));
    const items = lines.map((line) => ({
      ...cartItemToOrderItem(line),
      customer_menu_locale: menuLocale || menuBaseLocale,
    }));
    const notes = orderNotes.trim();
    const signature = JSON.stringify([guestTable.id, guestDeviceToken, items, notes]);
    if (guestAttemptRef.current?.signature !== signature) {
      guestAttemptRef.current = { signature, key: createPaymentIdempotencyKey() };
    }
    const { key } = guestAttemptRef.current;
    sendInFlightRef.current = true;
    setSending(true);
    setGuestDeliveryStatus(null);
    try {
      const submission = JSON.stringify({
        table_id: guestTable.id,
        device_token: guestDeviceToken,
        items,
        special_instructions: notes || undefined,
        idempotency_key: key,
      });
      writeGuestDevice(guestOrderStorageKey(guestTable.id), submission);
      let res = await api.post('/api/guest/order', submission, guestOrderJson);
      if (res.status === 202 && res.data?.code === 'order_queued') {
        setGuestDeliveryStatus({ kind: 'queued' });
        toast(t('guestOrderQueued'));
        for (let poll = 0; poll < 175; poll++) {
          await new Promise<void>((resolve) => setTimeout(resolve, 2500));
          try {
            res = await api.post(guestOrderStatusPath, submission, guestOrderJson);
          } catch (error) {
            const status = axios.isAxiosError(error) ? error.response?.status : undefined;
            if (!status || status >= 500) continue;
            throw error;
          }
          if (res.status !== 202 || res.data?.code !== 'order_queued') break;
        }
        if (res.status === 202 && res.data?.code === 'order_queued') return;
      }
      if (res.status === 201 && typeof res.data?.order_number === 'string') {
        setGuestDeliveryStatus({ kind: 'received', orderNumber: res.data.order_number });
      }
      if (guestAttemptRef.current?.signature === signature) guestAttemptRef.current = null;
      const submittedQtyById = new Map(lines.map((line) => [line.id, line.quantity]));
      setDraft((currentLines) =>
        currentLines.flatMap((line) => {
          const ackedQty = submittedQtyById.get(line.id);
          if (ackedQty === undefined) return [line];
          const remainingQuantity = line.quantity - ackedQty;
          return remainingQuantity > 0 ? [{ ...line, quantity: remainingQuantity }] : [];
        }),
      );
      setOrderNotes((currentNotes) => (currentNotes === orderNotes ? '' : currentNotes));
      setMobileCartOpen(false);
      toast.success(t(res.status === 202 ? 'guestOrderHeld' : 'orderSent'));
    } catch (error: unknown) {
      const data = (error as { response?: { data?: { code?: string; retry_after?: number } } })
        ?.response?.data;
      const code = data?.code;
      if (code === 'bill_awaiting_payment') showError(t('tableAwaitingPaymentLocked'));
      else if (code === 'order_needs_review') {
        setGuestDeliveryStatus({ kind: 'review' });
        showError(t('guestOrderNeedsReview'));
      } else if (code === 'order_cooldown') {
        showError(t('guestOrderCooldown', { seconds: data?.retry_after ?? 2 }));
      } else if (code === 'order_rejected') {
        guestAttemptRef.current = null;
        showError(t('guestOrderRejected'));
      } else if (
        isGuestOrderAccessCode(code) &&
        guestOrderAccessMessage({ state: '', code }) !== 'orderAccessSessionExpired'
      ) {
        setGuestOrderAccess({ state: '', code });
        showError(t(guestOrderAccessMessage({ state: '', code }) ?? 'orderAccessClosed'));
      } else if (code === 'qr_expired' || isGuestOrderAccessCode(code)) {
        // The party's session ended; a sticker can join the next one after another tap.
        removeGuestDevice(guestDeviceStorageKey(guestTable.id));
        if (guestSticker) {
          guestUnlockKeyRef.current = null;
          setGuestTapped(false);
          setGuestJoinRound((round) => round + 1);
        } else setGuestExpired(true);
      } else toastApiError(error, t('couldNotSendOrder'), apiErrorT);
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  }

  async function sendDraft() {
    if (!user) {
      await sendGuestDraft();
      return;
    }
    if (
      !api ||
      !selectedTableId ||
      orderLoadedTableIdRef.current !== selectedTableId ||
      draft.length === 0 ||
      sendInFlightRef.current
    ) {
      return;
    }
    const requestToken = localStorage.getItem(TOKEN_KEY);
    const requestSession = authSessionSeqRef.current;
    const requestOwner = user?.id;
    if (!requestToken || !requestOwner) return;
    const isCurrent = () =>
      authSessionSeqRef.current === requestSession &&
      localStorage.getItem(TOKEN_KEY) === requestToken;
    const snapshotTable = tables.find((table) => table.id === selectedTableId) || null;
    const candidateSnapshot: SendSnapshot = {
      tableId: selectedTableId,
      tableName: snapshotTable ? snapshotTable.name || snapshotTable.number : undefined,
      orderId: currentOrder?.id ?? null,
      orderCustomer: currentOrder?.customer ?? null,
      existingItemIds: new Set((currentOrder?.items || []).map((item) => item.id)),
      draftLines: draft.map((line) => ({
        ...line,
        addons: line.addons.map((addon) => ({ ...addon })),
      })),
      customerName: customerName.trim(),
      customerPhone: customerPhone.trim(),
      orderNotes,
    };
    // Nonce first via the LAN-safe helper: anything thrown after the
    // sending flag is set sticks the UI on Sending... forever.
    const signature = sendAttemptSignature(
      candidateSnapshot.tableId,
      candidateSnapshot.draftLines,
      candidateSnapshot.customerName,
      candidateSnapshot.customerPhone,
      candidateSnapshot.orderNotes,
    );
    if (sendAttemptRef.current?.signature !== signature) {
      sendAttemptRef.current = {
        signature,
        nonce: createPaymentIdempotencyKey(),
        snapshot: candidateSnapshot,
      };
    }
    const { nonce, snapshot } = sendAttemptRef.current;
    const requestTableId = snapshot.requestTableId ?? snapshot.tableId;
    const idempotencyKey = `server-app-${requestTableId}-${nonce}`;
    sendSeqRef.current += 1;
    orderLoadSeqRef.current += 1;
    cancelPendingCustomerLookup();
    sendInFlightRef.current = true;
    setSending(true);
    try {
      const customerId = await ensureCustomer(
        snapshot.customerName,
        snapshot.customerPhone,
        requestToken,
        isCurrent,
      );
      if (!isCurrent()) return;
      const items = snapshot.draftLines.map((line) => cartItemToOrderItem(line));
      const specialInstructions = snapshot.orderNotes.trim() || undefined;
      let orderId: number;
      let rawOrder: Record<string, unknown>;
      let newItems: OrderItem[];
      if (snapshot.orderId) {
        const { data } = await api.post(
          `/api/orders/${snapshot.orderId}/items`,
          { items, special_instructions: specialInstructions },
          {
            headers: { 'Idempotency-Key': idempotencyKey, Authorization: `Bearer ${requestToken}` },
          },
        );
        orderId = data.order.id;
        rawOrder = data.order;
        // Print only what this call added — omitting items reprints every pending item on the order.
        newItems =
          Array.isArray(data.added_items) && data.added_items.length > 0
            ? data.added_items
            : (data.order.items || []).filter(
                (item: OrderItem) => !snapshot.existingItemIds.has(item.id),
              );
      } else {
        const { data } = await api.post(
          '/api/orders',
          {
            table_id: requestTableId,
            customer_id: customerId,
            type: 'dine_in',
            special_instructions: specialInstructions,
            items,
          },
          { headers: { 'Idempotency-Key': idempotencyKey } },
        );
        orderId = data.order.id;
        rawOrder = data.order;
        newItems = data.order.items || [];
      }
      if (!isCurrent()) {
        const suspended = suspendedDraftRef.current;
        if (suspended?.ownerId === requestOwner && suspended.attempt?.nonce === nonce) {
          const submitted = new Map(snapshot.draftLines.map((line) => [line.id, line.quantity]));
          const remaining = suspended.draft.flatMap((line) => {
            const count = submitted.get(line.id);
            if (count === undefined) return [line];
            return line.quantity > count ? [{ ...line, quantity: line.quantity - count }] : [];
          });
          suspended.draft = remaining;
          if (suspended.orderNotes === snapshot.orderNotes) suspended.orderNotes = '';
          suspended.attempt = null;
          if (activeUserIdRef.current === requestOwner) {
            setDraft(remaining);
            setOrderNotes(suspended.orderNotes);
            if (sendAttemptRef.current?.nonce === nonce) sendAttemptRef.current = null;
          }
        }
        return;
      }
      if (sendAttemptRef.current?.signature === signature) {
        sendAttemptRef.current = null;
      }
      const submittedQtyById = new Map(snapshot.draftLines.map((line) => [line.id, line.quantity]));
      setDraft((currentLines) =>
        currentLines.flatMap((line) => {
          const ackedQty = submittedQtyById.get(line.id);
          if (ackedQty === undefined) return [line];
          const remainingQuantity = line.quantity - ackedQty;
          return remainingQuantity > 0 ? [{ ...line, quantity: remainingQuantity }] : [];
        }),
      );
      setOrderNotes((currentNotes) => (currentNotes === snapshot.orderNotes ? '' : currentNotes));
      if (selectedTableIdRef.current === snapshot.tableId) {
        setCurrentOrder(rawOrder as unknown as Order);
        orderLoadedTableIdRef.current = snapshot.tableId;
        setOrderLoadedTableId(snapshot.tableId);
      }
      setMobileCartOpen(false);
      await Promise.all([
        loadAll({ allowWhileSending: true }),
        loadOrder(snapshot.tableId, { allowWhileSending: true }),
      ]).catch(() => {});
      smartEvents.push(
        { kind: 'exposure', order_id: String(orderId), session_key: smartSession.current },
        `exposure:${orderId}`,
      );
      const nextSessionKey = newSessionKey('staff');
      smartSession.current = nextSessionKey;
      setStaffSessionKey(nextSessionKey);
      if (!isCurrent()) return;
      toast.success(t('orderSent'));
      refreshQuickOrderLists();
      if (user && !guestTable) clearSelectedTable();
      // rawOrder only has table_id/customer_id; the KOT/slip renderers need the nested table/customer for display.
      const enrichedOrder = {
        ...rawOrder,
        table: snapshot.tableName ? { name: snapshot.tableName } : undefined,
        customer:
          snapshot.orderCustomer ||
          (snapshot.customerName ? { name: snapshot.customerName } : undefined),
      };
      void printKotForOrder(
        orderId,
        { ...enrichedOrder, items: newItems },
        requestToken,
        isCurrent,
      );
    } catch (error: unknown) {
      if (!isCurrent()) return;
      if (
        (error as { response?: { data?: { code?: string } } })?.response?.data?.code ===
        'bill_awaiting_payment'
      )
        showError(t('tableAwaitingPaymentLocked'));
      else toastApiError(error, t('couldNotSendOrder'), apiErrorT);
    } finally {
      sendInFlightRef.current = false;
      setSending(false);
    }
  }

  const activeTable = tables.find((table) => table.id === selectedTableId) || null;
  // When the cashier asks this table to confirm serving, its ordered items open without a tap.
  const activeServeConfirmFlag = (activeTable?.activeOrder || activeTable?.current_order)
    ?.serve_confirm_requested_at;
  // Kitchen chips only for a table that has ordered, or that the cashier asked to confirm serving.
  // Leaving the ordered-items list hides the kitchen chips until another table is chosen.
  const [summaryTable, setSummaryTable] = useState(selectedTableId);
  if (summaryTable !== selectedTableId) {
    setSummaryTable(selectedTableId);
    setSummaryHiddenTable(null);
  }
  const showKitchenSummary =
    summaryHiddenTable !== selectedTableId &&
    (Boolean(activeServeConfirmFlag) ||
      (currentOrder?.items ?? []).some((item) => !isCancelledItem(String(item.status))));
  const serveConfirmSeenRef = useRef('');
  useEffect(() => {
    const key =
      activeServeConfirmFlag && selectedTableId
        ? `${selectedTableId}|${activeServeConfirmFlag}`
        : '';
    if (!key || key === serveConfirmSeenRef.current) return;
    serveConfirmSeenRef.current = key;
    setOrderedItemsOpen(true);
  }, [activeServeConfirmFlag, selectedTableId]);
  // A guest's table stops taking orders once anyone has asked for its bill, as the server enforces.
  const guestBillLocked = !user && Boolean(guestOrder?.bill_requested_at);
  // The store, POS or table may stop guest orders; the server refuses them either way.
  const guestAccessMessage = user ? null : guestOrderAccessMessage(guestOrderAccess);
  const orderingLocked =
    guestBillLocked ||
    guestAccessMessage !== null ||
    awaitingPayment(currentOrder) ||
    awaitingPayment(activeTable?.activeOrder || activeTable?.current_order);
  const headerTableText = activeTable
    ? t('tableLabel', { name: activeTable.name ?? String(activeTable.number) })
    : t('tableLabel', { name: guestTable?.name || '—' });
  const canMoveTable = tenantCan(user as unknown as Tenant, 'tables.orders.move');
  const draftTotal = draft.reduce((sum, line) => {
    const addonTotal = line.addons.reduce(
      (addonSum, addon) => addonSum + Number(addon.price || 0) * (addon.quantity || 1),
      0,
    );
    return (
      sum + ((Number(line.variant?.price ?? line.product.price) || 0) + addonTotal) * line.quantity
    );
  }, 0);
  const draftQuantities = useMemo(() => {
    const quantities = new Map<string, number>();
    for (const line of draft) {
      quantities.set(line.product.id, (quantities.get(line.product.id) || 0) + line.quantity);
    }
    return quantities;
  }, [draft]);
  const draftItemCount = draft.reduce((sum, line) => sum + line.quantity, 0);

  /** Opens the table list to pick where the ticket goes; the cart comes back once a table is picked. */
  function chooseTableToSend(reopenCart: boolean) {
    reopenCartAfterTableRef.current = reopenCart;
    setMobileCartOpen(false);
    if (smartToolbar) {
      changeViewMode('table-selector');
      return;
    }
    setTablePickerOpen(true);
    // Below the three-column layout the table list sits above the menu, out of view from here.
    window.setTimeout(() => tablePickerRef.current?.scrollIntoView({ block: 'start' }), 350);
  }
  useReloadOnNewBuild('/api/server-app/info', draft.length === 0 && !sending);

  const guestMode = !user && !!guestTable && !showLogin;
  const smartMeta = guestMode ? guestSmartMeta : user ? staffSmartMeta : null;
  const smartGrid = smartBadgesGrid(
    smartMeta,
    guestMode ? menuLocale || language : language,
    guestMode ? undefined : smartMeta?.badges,
  );
  const joinedGuestTableId = guestTable?.id;
  const guestSessionKey = useMemo(
    () => (joinedGuestTableId ? guestSuggestionSession(joinedGuestTableId) : null),
    [joinedGuestTableId],
  );
  const smartSessionKey = guestMode && guestSessionKey ? guestSessionKey : staffSessionKey;
  useEffect(() => {
    smartSession.current = smartSessionKey;
  }, [smartSessionKey]);
  const suggestions = useMemo(
    () =>
      suggestFor({
        meta: smartMeta,
        products,
        cart: draft.map((line) => ({
          productId: line.product.id,
          variantId: line.variant?.id ?? null,
          addonIds: line.addons.map((addon) => addon.id),
        })),
        confirmed: (currentOrder?.items ?? [])
          .filter((item) => item.product_id && !isCancelledItem(String(item.status)))
          .map((item) => ({ productId: String(item.product_id) })),
        channel: guestMode ? 'qr' : 'pos',
        sessionKey: smartSessionKey,
        dismissed: dismissedSuggestions,
      }),
    [smartMeta, products, draft, currentOrder, guestMode, dismissedSuggestions, smartSessionKey],
  );
  const suggestionId = (suggestion: Suggestion) => {
    const key = suggestion.recommendation.key;
    let id = suggestionIdMap.current.get(key);
    if (!id) {
      id = newRecommendationId();
      suggestionIdMap.current.set(key, id);
    }
    return id;
  };
  function addFromMenu(product: Product, quantity: number) {
    if (sendInFlightRef.current) return;
    if (productNeedsCustomizer(product)) openAddonModal(product, quantity, null);
    else addDraftLine(product, quantity, [], '');
  }

  const quickOrderOn =
    Boolean(user) && !guestMode && quickOrder.settings.enabled && orderingPrefs.showQuickMenu;
  const quickOrderState: QuickOrderPanelState = !quickOrderOn
    ? 'closed'
    : quickOrder.prefs.panelState === 'pinned' && !quickOrder.settings.stickyEnabled
      ? 'open'
      : quickOrder.prefs.panelState;
  const quickOrderCanPin = quickOrder.settings.personalPinsEnabled;
  const menuProductById = useMemo(
    () => new Map(shownMenu.products.map((product) => [String(product.id), product])),
    [shownMenu.products],
  );
  const quickOrderPinIds = (
    (quickOrderCanPin ? quickOrder.prefs.pins : null) ?? quickOrder.settings.storePins
  ).filter((id) => menuProductById.has(id));
  const soldOutOnMenu = (product: Product) =>
    Boolean(smartGrid) &&
    (smartGrid?.types?.[product.id] ?? product.smart_badge ?? null) === 'sold_out';
  const quickOrderCards = (ids: string[]): QuickOrderCardInfo[] =>
    ids.flatMap((id) => {
      const product = menuProductById.get(id);
      if (!product) return [];
      return [
        {
          product,
          quantity: draftQuantities.get(product.id) || 0,
          soldOut: soldOutOnMenu(product),
        },
      ];
    });
  const staffMenu = Boolean(user) && !guestMode;
  const smartSearchFn = useSmartMenuSearch({
    enabled: staffMenu && staffOrdering.features.smartSearch,
    products: shownMenu.products,
    categories: shownMenu.categories,
    dictionary: staffOrdering.dictionary,
    boostKey: [quickOrderPinIds, quickOrder.frequent, quickOrder.recent]
      .map((ids) => ids.join(','))
      .join('|'),
  });
  const menuLayout = staffMenu
    ? effectiveMenuLayout(staffOrdering.features, orderingPrefs)
    : 'standard';
  const tablesInSidebar = Boolean(user) && menuLayout === 'vertical';
  const sidebarTablesOpen = sidebarTablesExpanded || !selectedTableId;
  const smartToolbar = tablesInSidebar && staffOrdering.features.verticalSmartToolbar;
  const toolbarTable = smartToolbar && orderingPrefs.toolbarTable;
  const toolbarSearch = smartToolbar && orderingPrefs.toolbarSearch;
  const toolbarQuickMenu = smartToolbar && orderingPrefs.toolbarQuickMenu && quickOrderOn;
  const compactHeader = smartToolbar && orderingPrefs.compactHeader;
  // A mode whose tool is off or unavailable falls back to the menu.
  const shownMode: StaffOrderingViewMode = !smartToolbar
    ? 'category'
    : viewMode === 'smart-search' && !toolbarSearch
      ? 'category'
      : viewMode === 'quick-menu' && !toolbarQuickMenu
        ? 'category'
        : viewMode;
  /** Every panel shares the one ticket and table; leaving search keeps its words for next time. */
  function changeViewMode(next: StaffOrderingViewMode) {
    if (shownMode === next) return;
    if (shownMode === 'smart-search') {
      setLastSearch(query);
      setQuery('');
    }
    if (next === 'smart-search') setQuery(lastSearch);
    if (next === 'table-selector') {
      // Opens on the group holding the current table, and closing goes back to where staff were.
      setTablePanelReturn(shownMode);
      const group = tableTabs.findIndex((tab) =>
        tab.runs.some((run) => run.some((entry) => entry.table.id === selectedTableId)),
      );
      if (group >= 0) setTableTab(group);
    }
    setViewMode(next);
  }
  function closeTablePanel() {
    changeViewMode(tablePanelReturn === 'table-selector' ? 'category' : tablePanelReturn);
  }
  const pendingSwitchTable = pendingTableSwitch
    ? alertTables.find((table) => table.id === pendingTableSwitch)
    : null;
  const pendingSwitchName = pendingSwitchTable
    ? pendingSwitchTable.name || pendingSwitchTable.number || ''
    : '';
  const activeTableTone = activeTable ? tableToneOf(activeTable).tone : null;
  const activeTableStatus = activeTableTone
    ? {
        confirm: t('tableNeedsAttention'),
        awaiting: t('tableAwaitingPayment'),
        serving: t('openOrder'),
        cleaning: tTables('statusCleaning'),
        available: tTables('statusAvailable'),
      }[activeTableTone]
    : null;

  function quickAdd(product: Product) {
    if (sendInFlightRef.current || sending || orderingLocked || addonModalProduct) return;
    if (soldOutOnMenu(product)) return;
    const at = performance.now();
    const last = quickAddRef.current;
    if (last && last.id === product.id && at - last.at < QUICK_ADD_REPEAT_MS) return;
    quickAddRef.current = { id: product.id, at };
    addFromMenu(product, 1);
  }
  async function saveStorePins() {
    if (!api || savingStorePins) return;
    setSavingStorePins(true);
    try {
      const res = await api.put('/api/quick-order/store-pins', { product_ids: quickOrderPinIds });
      const { settings } = readQuickOrderData({ settings: res.data?.settings });
      setQuickOrder((current) => ({ ...current, settings }));
      toast.success(t('quickOrderStorePinsSaved'));
    } catch (error: unknown) {
      toastApiError(error, t('quickOrderStorePinsFailed'), apiErrorT);
    } finally {
      setSavingStorePins(false);
    }
  }
  const renderQuickOrderPanel = (layout: 'strip' | 'grid') => (
    <QuickOrderPanel
      layout={layout}
      tab={quickOrder.prefs.lastTab}
      onTab={(lastTab) => saveQuickOrderPrefs({ lastTab })}
      groups={{
        ...(orderingPrefs.showPinned ? { pinned: quickOrderCards(quickOrderPinIds) } : {}),
        ...(quickOrder.settings.frequent.enabled && orderingPrefs.showFrequent
          ? { frequent: quickOrderCards(quickOrder.frequent) }
          : {}),
        ...(quickOrder.settings.recent.enabled && orderingPrefs.showRecent
          ? { recent: quickOrderCards(quickOrder.recent) }
          : {}),
      }}
      lookbackDays={quickOrder.settings.frequent.lookbackDays}
      disabled={sending || orderingLocked}
      canPin={quickOrderCanPin}
      formatPrice={(amount) => money(amount, regional)}
      onAdd={quickAdd}
      onEditPins={() => setQuickOrderPinsOpen(true)}
    />
  );
  const quickOrderPanel = quickOrderState === 'closed' ? null : renderQuickOrderPanel('strip');

  const pickSuggestion = (suggestion: Suggestion) => {
    const id = suggestionId(suggestion);
    smartEvents.push({ kind: 'accepted', ...eventFields(suggestion, id) });
    markPendingRecommendation(suggestion.product.id, id);
    setSuggestionSheet(false);
    addFromMenu(suggestion.product, 1);
  };
  const dismissSuggestion = (suggestion: Suggestion) => {
    smartEvents.push({ kind: 'dismissed', ...eventFields(suggestion, suggestionId(suggestion)) });
    setDismissedSuggestions((keys) => [...keys, suggestion.recommendation.key]);
  };
  useEffect(() => {
    smartSender.send = (events) => {
      if (!api) return Promise.resolve();
      const stamped = events.map((event) => ({
        session_key: smartSession.current,
        surface: guestMode ? 'server_app_guest' : 'server_app_staff',
        ...(!guestMode && currentOrder ? { order_id: String(currentOrder.id) } : {}),
        ...event,
      }));
      return guestMode
        ? api.post('/api/guest/smart-menu/events', {
            table_id: guestTable?.id,
            d: guestDeviceToken,
            events: stamped,
          })
        : api.post('/api/smart-menu/events', { events: stamped });
    };
  }, [api, guestMode, guestTable, guestDeviceToken, currentOrder]);
  useEffect(() => {
    if (!suggestionOffer || !guestMode || !suggestions.length) return;
    if (!mayShowPopup(smartMeta, smartSession.current)) return;
    recordPopup(smartSession.current);
    setSuggestionSheet(true);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [suggestionOffer]);
  const showSuggestion = (suggestion: Suggestion) =>
    smartEvents.push(
      { kind: 'impression', ...eventFields(suggestion, suggestionId(suggestion)) },
      `${smartSession.current}:${suggestion.recommendation.key}`,
    );
  const bestsellerGrid: BestsellerGridBadge | null = guestMode
    ? guestBestsellerBadge && {
        style: guestBestsellerBadge.style,
        label: bestsellerLabel(guestBestsellerBadge, menuLocale || language),
      }
    : user && staffBestsellers
      ? {
          style: staffBestsellers.badge.style,
          label: bestsellerLabel(staffBestsellers.badge, language),
          ranks: staffBestsellers.ranks,
        }
      : null;
  // Customers ordering from a table QR and staff each keep their own theme on this device.
  const customerFacing = !user;
  const [staffDark, setStaffDark] = useState(() => readStoredDark(STAFF_DARK_KEY));
  const [guestDark, setGuestDark] = useState(() => readStoredDark(GUEST_DARK_KEY));
  const seesDark = customerFacing ? guestDark : staffDark;
  const toggleDark = () => {
    writeStoredDark(customerFacing ? GUEST_DARK_KEY : STAFF_DARK_KEY, !seesDark);
    (customerFacing ? setGuestDark : setStaffDark)(!seesDark);
  };
  useEffect(() => holdDarkClass(seesDark), [seesDark]);
  useRootFontScale(fontScale, Boolean(user));
  const waitingForGuest =
    !user && (guestTableId === undefined || (!!guestTableId && !guestChecked));

  if (loading || waitingForGuest) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div className="h-10 w-10 animate-spin rounded-full border-4 border-brand border-t-transparent" />
      </div>
    );
  }

  if (disabled) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground">
        <Smartphone size={44} className="text-muted-foreground" />
        <h1 className="text-lg font-semibold">{t('disabledTitle')}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{t('disabledHint')}</p>
      </div>
    );
  }

  if (!user && guestExpired && !showLogin) {
    return (
      <div
        data-testid="server-app-guest-expired"
        className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground"
      >
        <QrCode size={44} className="text-muted-foreground" />
        <h1 className="text-lg font-semibold">{t('guestExpiredTitle')}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{t('guestExpiredHint')}</p>
      </div>
    );
  }

  if (!user && guestGate && !showLogin) {
    return (
      <div
        data-testid={`server-app-guest-${guestGate.kind}`}
        className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background px-6 text-center text-foreground"
      >
        <QrCode size={44} className="text-muted-foreground" />
        <h1 className="text-lg font-semibold">{t('tableLabel', { name: guestGate.table.name })}</h1>
        {guestGate.kind === 'tap' ? (
          <button
            type="button"
            onClick={() => setGuestTapped(true)}
            disabled={guestTapped}
            data-testid="server-app-guest-start"
            className="h-14 w-full max-w-xs rounded-xl bg-brand text-lg font-semibold text-white disabled:opacity-60"
          >
            {t('guestTapToOrder')}
          </button>
        ) : guestGate.kind === 'waiting' ? (
          <>
            <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand border-t-transparent" />
            <p className="max-w-sm text-sm text-muted-foreground">{t('guestWaitingHint')}</p>
          </>
        ) : (
          <>
            <p className="max-w-sm text-sm text-muted-foreground">{t('guestDeclinedHint')}</p>
            <button
              type="button"
              onClick={askStaffAgain}
              className="h-11 rounded-lg bg-brand px-6 font-semibold text-white"
            >
              {t('guestAskAgain')}
            </button>
          </>
        )}
      </div>
    );
  }

  if (!user && guestClosed && !showLogin) {
    return (
      <div
        data-testid="server-app-guest-closed"
        className="flex min-h-screen flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground"
      >
        <QrCode size={44} className="text-muted-foreground" />
        <h1 className="text-lg font-semibold">{t('guestClosedTitle')}</h1>
        <p className="max-w-sm text-sm text-muted-foreground">{t('guestClosedHint')}</p>
      </div>
    );
  }

  if (loginVisible) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background p-4">
        <form
          onSubmit={(event) => void handleLogin(event)}
          className="w-full max-w-sm rounded-xl border border-border bg-card p-6 shadow-sm"
        >
          {regional?.server_time && regional.timezone && (
            <div className="-mx-6 -mt-6 mb-5 rounded-t-xl border-b border-border bg-muted/40 px-6 py-4">
              <StoreClock
                key={regional.server_time}
                serverTime={regional.server_time}
                timezone={regional.timezone}
                country={regional.country}
              />
            </div>
          )}
          <div className="mb-6 text-center">
            <UserRound size={42} className="mx-auto mb-3 text-red-600" aria-hidden="true" />
            <h1 className="text-2xl font-bold text-foreground">{t('title')}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t('loginSubtitle')}</p>
          </div>
          <div className="space-y-3">
            <input
              value={password}
              onChange={(event) => {
                const code = event.target.value.replace(/\D/g, '').slice(0, 4);
                setPassword(code);
                if (code.length === 4) void handleLogin(undefined, code);
              }}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              minLength={4}
              disabled={loginLoading}
              placeholder={t('staffCodePlaceholder')}
              aria-label={t('staffCodePlaceholder')}
              required
              autoFocus
              className="h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20"
            />
            <button
              disabled={loginLoading}
              className="h-11 w-full rounded-lg bg-brand font-semibold text-white disabled:opacity-60"
            >
              {loginLoading ? tAuth('signingIn') : tAuth('signIn')}
            </button>
          </div>
          <p className="mt-4 text-center text-xs text-muted-foreground">{t('loginHint')}</p>
          {user && (
            <button
              type="button"
              onClick={() => {
                setShowLogin(false);
                logout();
              }}
              className="mt-3 w-full text-center text-sm font-medium text-muted-foreground underline"
            >
              {tNav('logout')}
            </button>
          )}
          {(guestTable || user) && (
            <button
              type="button"
              onClick={() => setShowLogin(false)}
              className="mt-3 w-full text-center text-sm font-medium text-muted-foreground underline"
            >
              {user ? tCommon('cancel') : t('continueAsGuest')}
            </button>
          )}
          {!user && !guestTable && staffReturnUrl && (
            <button
              type="button"
              data-testid="server-app-login-exit"
              onClick={() => window.location.assign(staffReturnUrl)}
              className="mt-3 h-11 w-full rounded-lg border border-border bg-card font-semibold text-foreground"
            >
              {t('serviceMenuExit')}
            </button>
          )}
        </form>
      </div>
    );
  }

  const ticketPanelBody = (
    <>
      <div className="relative flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">{t('currentTicket')}</h2>
        {currentOrder && activeTable && canMoveTable && (
          <button
            type="button"
            disabled={sending}
            onClick={() => {
              if (sendInFlightRef.current) return;
              setMobileCartOpen(false);
              setMoveTableModalOpen(true);
            }}
            className="flex items-center gap-1 text-xs font-medium text-brand hover:underline disabled:opacity-50"
          >
            <ArrowRightLeft size={13} />
            {tTables('moveTable')}
          </button>
        )}
        {user && currentOrder && selectedTableId && (
          <>
            <button
              type="button"
              data-testid="server-app-ticket-menu"
              aria-label={t('ticketActions')}
              aria-haspopup="menu"
              aria-expanded={ticketMenuOpen}
              disabled={sending}
              onClick={() => setTicketMenuOpen((open) => !open)}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-lg text-muted-foreground disabled:opacity-50"
            >
              <MoreVertical size={18} />
            </button>
            {ticketMenuOpen && (
              <div
                role="menu"
                className="absolute end-0 top-full z-20 min-w-44 overflow-hidden rounded-lg border border-border bg-card shadow-lg"
              >
                {(['move', 'merge'] as const)
                  .filter((mode) => mode === 'merge' || canMoveTable)
                  .map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTicketMenuOpen(false);
                        setMobileCartOpen(false);
                        setTransferMode(mode);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2.5 text-start text-sm hover:bg-muted"
                    >
                      {mode === 'move' ? <ArrowLeftRight size={16} /> : <Merge size={16} />}
                      {mode === 'move' ? t('moveTable') : t('mergeTable')}
                    </button>
                  ))}
              </div>
            )}
          </>
        )}
      </div>

      {isWide && user && currentOrder && selectedTableId && showKitchenSummary && (
        <div className="mt-2">
          <TableKitchenSummary
            items={(currentOrder.items ?? []) as OrderedItem[]}
            onOpenDetails={() => setOrderedItemsOpen(true)}
          />
        </div>
      )}

      <div className="mt-4 border-t border-border pt-3">
        <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
          {t('newItems')}
        </p>
        {draft.length === 0 ? (
          <button
            type="button"
            onClick={() => {
              setMobileCartOpen(false);
              menuRef.current?.scrollIntoView({ block: 'start' });
            }}
            className="w-full rounded-lg py-6 text-center text-sm text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
          >
            {t('emptyDraft')}
          </button>
        ) : (
          <div className="space-y-3">
            {draft.map((line) => (
              <div key={line.id} className="rounded-lg border border-border p-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    {(() => {
                      const shown = kdsItemLine({
                        product_name: line.product.name,
                        variant_selection: line.variant,
                        addons: line.addons,
                        special_instructions: line.special_instructions,
                      });
                      return (
                        <>
                          <span className="block truncate text-sm font-medium">{shown.name}</span>
                          {shown.instructions && (
                            <p className="mt-0.5 truncate text-xs italic text-muted-foreground">
                              {shown.instructions}
                            </p>
                          )}
                        </>
                      );
                    })()}
                  </div>
                  <button
                    disabled={sending}
                    onClick={() => removeDraftLine(line.id)}
                    aria-label={tCommon('removeItem')}
                    className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-red-500 disabled:opacity-50"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      disabled={sending}
                      onClick={() => changeQty(line.id, -1)}
                      className="rounded-md border border-border bg-card p-1 disabled:opacity-50"
                    >
                      <Minus size={14} />
                    </button>
                    <span className="w-6 text-center text-sm font-semibold">
                      <Ltr>{line.quantity}</Ltr>
                    </span>
                    <button
                      disabled={sending}
                      onClick={() => changeQty(line.id, 1)}
                      className="rounded-md border border-border bg-card p-1 disabled:opacity-50"
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                  <button
                    disabled={sending}
                    onClick={() => openEditDraftModal(line)}
                    className="flex items-center gap-1 rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-200 disabled:opacity-50 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/60"
                  >
                    <SquarePen size={12} />
                    {tCommon('edit')}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <SuggestionStrip
        suggestions={suggestions}
        formatPrice={(amount) => money(amount, regional)}
        onShown={showSuggestion}
        onPick={pickSuggestion}
        onDismiss={dismissSuggestion}
      />

      {draft.length > 0 && (
        <div className="mt-3">
          <textarea
            value={orderNotes}
            disabled={sending}
            onChange={(event) => handleOrderNotesChange(event.target.value)}
            placeholder={tPos('orderNotesPlaceholder')}
            rows={2}
            maxLength={200}
            className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
          />
          <p className="mt-0.5 text-end text-xs text-muted-foreground">
            <Ltr>{orderNotes.length}/200</Ltr>
          </p>
        </div>
      )}

      {currentOrder?.items && currentOrder.items.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <p
            data-testid="server-app-sent-heading"
            className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase text-muted-foreground"
          >
            <span>{t('sentToKitchen')}</span>
            <Ltr
              as="span"
              className="rounded bg-muted px-1.5 py-0.5 font-mono normal-case text-foreground"
            >
              #{currentOrder.order_number}
            </Ltr>
          </p>
          <OrderedItemList
            itemTestId="server-app-ticket-item"
            items={currentOrder.items as OrderedItem[]}
            onTakeaway={(item) => changeSentItem(item.id, 'takeaway')}
            onCancel={(item) => changeSentItem(item.id, 'cancel')}
            onConfirmServed={(item) => changeSentItem(item.id, 'confirm-served')}
            kitchenPricesToApprove={kitchenPricesToApprove}
            onApproveKitchenPrice={approveKitchenPrice}
          />
        </div>
      )}

      {/* The total and send button stay in view however long the sent list grows. */}
      <div className="sticky bottom-0 z-10 -mx-3 mt-4 bg-card px-3 pb-3">
        <div className="flex items-center justify-between border-t border-border pt-3">
          <span className="text-sm text-muted-foreground">{t('draftTotal')}</span>
          <span className="text-lg font-bold">
            <Ltr>{money(draftTotal, regional)}</Ltr>
          </span>
        </div>
        {!selectedTableId && user ? (
          <button
            type="button"
            data-testid="server-app-choose-table"
            onClick={() => chooseTableToSend(mobileCartOpen)}
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-lg border border-amber-400 bg-amber-50 font-semibold text-amber-700"
          >
            <UtensilsCrossed size={17} />
            {t('chooseTableFirst')}
          </button>
        ) : (
          <button
            onClick={sendDraft}
            disabled={
              !selectedTableId ||
              orderingLocked ||
              orderLoadedTableId !== selectedTableId ||
              draft.length === 0 ||
              sending
            }
            className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand font-semibold text-white disabled:opacity-50"
          >
            <Send size={17} />
            {sending ? t('sending') : currentOrder ? t('addToOrder') : t('sendToKitchen')}
          </button>
        )}
      </div>
    </>
  );

  if (user && profileOpen) {
    return (
      <StaffProfile
        key={user.id}
        api={api}
        user={user}
        tables={tables.filter(
          (table) => isTableMain(table, user.id) || isTableBackup(table, user.id),
        )}
        allTables={tables}
        onTablesChanged={() => void refreshLive()}
        language={language}
        onLanguage={chooseLanguage}
        dark={seesDark}
        onDark={toggleDark}
        fontScale={fontScale}
        onFontScale={(next) => {
          const scale = clampFontScale(next);
          storeFontScale(SERVER_APP_FONT_SCALE_KEY, scale);
          setFontScale(scale);
        }}
        formatMoney={(amount) => money(amount, regional)}
        orderingPrefs={orderingPrefs}
        orderingFeatures={staffOrdering.features}
        onOrderingPrefs={saveOrderingPrefs}
        onClose={() => setProfileOpen(false)}
        onOrders={() => {
          setProfileOpen(false);
          if (activeTable) setOrderedItemsOpen(true);
          else setTablePickerOpen(true);
        }}
        onTable={(id) => {
          setProfileOpen(false);
          if (id) selectTableFromPicker(id);
          else setTablePickerOpen(true);
        }}
        onLogout={() => void logout()}
      />
    );
  }

  /** Serving tables are light green, ones waiting to pay amber with a clock, cleaning ones light yellow, free ones white. */
  function tableToneOf(table: (typeof alertTables)[number]) {
    const order = table.activeOrder || table.current_order;
    const outOfStock = (order?.out_of_stock_items ?? []).length > 0;
    const guestBill = guestAskedForBill(order);
    const savedPrice = savedPriceTableIds.has(table.id);
    const tone = order
      ? order.serve_confirm_requested_at || outOfStock || guestBill || savedPrice
        ? 'confirm'
        : awaitingPayment(order)
          ? 'awaiting'
          : 'serving'
      : table.status === 'cleaning'
        ? 'cleaning'
        : 'available';
    return { order, outOfStock, guestBill, savedPrice, tone } as const;
  }

  /** The table list: its own column, compact in the vertical category list, or the whole menu panel. */
  function renderTablePicker(compact: boolean, panel = false) {
    return (
      <>
        {tableTabs.length > 1 ? (
          <div
            role="tablist"
            data-testid="server-app-table-tabs"
            className={`-mx-px mb-2 flex gap-1 overflow-x-auto border-b-2 ${backupMode ? 'border-orange-500' : 'border-green-600'}`}
          >
            {tableTabs.map((group, index) => {
              const active = index === activeTableTab;
              const label = tableTabLabel(group.runs);
              const tone = group.backup
                ? active
                  ? 'border-orange-500 bg-orange-500 text-white'
                  : 'border-orange-200 bg-orange-50 text-orange-800'
                : active
                  ? 'border-green-600 bg-green-600 text-white'
                  : 'border-green-200 bg-green-50 text-green-800';
              return (
                <button
                  key={index}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-table-tab={group.backup ? 'backup' : 'main'}
                  title={group.backup ? undefined : t('mainTablesTab')}
                  onClick={() => setTableTab(index)}
                  className={`${panel ? 'min-w-24 flex-1' : 'shrink-0'} rounded-t-lg border border-b-0 ${compact ? 'px-2 py-1.5 text-xs' : 'px-4 py-2 text-sm'} font-semibold ${tone}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
        ) : compact ? null : (
          <h2
            data-testid="server-app-table-picker-heading"
            className="mb-2 text-xs font-semibold uppercase text-muted-foreground"
          >
            {t('tables')}
          </h2>
        )}
        {tablePriceAlerts
          .filter((alert) => priceFlashKeys.has(alert.key))
          .map(({ table, item, message }) => (
            <button
              key={`price-${item.id}`}
              type="button"
              data-testid="saved-price-alert"
              onClick={() => {
                selectTable(table.id);
                if (!isWide) setTablePickerOpen(false);
                setSidebarTablesExpanded(false);
                setOrderedItemsOpen(true);
              }}
              className="mb-2 w-full rounded-lg bg-red-600 px-3 py-2 text-start text-sm font-semibold text-white"
            >
              {message}
              {isTableBackup(table, user?.id) && ` · ${t('backupAlertTag')}`}
            </button>
          ))}
        <div
          className={
            compact
              ? 'grid grid-cols-1 gap-1.5'
              : panel
                ? 'grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-2'
                : 'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-1'
          }
        >
          {!backupMode && staffAreaOnly && tablesLoaded && staffTables.length === 0 && (
            <p className="text-sm text-muted-foreground">{tPos('noTablesFound')}</p>
          )}
          {pickerTables.map((table) => {
            const selected = table.id === selectedTableId;
            const { order, outOfStock, guestBill, savedPrice, tone } = tableToneOf(table);
            const toneClass =
              backupMode && tone !== 'confirm' && tone !== 'awaiting'
                ? 'border-orange-300 bg-orange-100'
                : {
                    serving: 'border-green-300 bg-green-100',
                    confirm: 'animate-pulse border-2 border-red-500 bg-red-50',
                    awaiting: 'border-amber-300 bg-amber-50',
                    cleaning: 'border-yellow-300 bg-yellow-100',
                    available: 'border-gray-200 bg-white',
                  }[tone];
            return (
              <button
                key={table.id}
                disabled={sending}
                // A phone folds the list away once a table is picked, leaving the menu.
                onClick={() => selectTableFromPicker(table.id)}
                data-table-tone={tone}
                data-backup-table={backupMode ? 'true' : undefined}
                aria-pressed={panel ? selected : undefined}
                className={`flex min-h-14 items-center gap-2 ${panel ? 'rounded-xl' : 'rounded-lg'} border px-2 py-2 text-start text-gray-900 disabled:opacity-50 ${toneClass} ${selected ? 'ring-2 ring-brand' : ''}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">
                    {table.name || table.number}
                  </span>
                  <span className="text-xs text-gray-600">
                    {tone === 'confirm' ? (
                      <span className="font-semibold text-red-700">
                        {outOfStock
                          ? t('outOfStockNeeded')
                          : guestBill
                            ? t('guestBillNeeded')
                            : order?.serve_confirm_requested_at
                              ? t('serveConfirmNeeded')
                              : t('savedPriceNeeded')}
                      </span>
                    ) : tone === 'awaiting' ? (
                      t('tableAwaitingPayment')
                    ) : order ? (
                      t('openOrder')
                    ) : tone === 'cleaning' ? (
                      tTables('statusCleaning')
                    ) : (
                      tTables('statusAvailable')
                    )}
                    {savedPrice &&
                      (outOfStock || guestBill || order?.serve_confirm_requested_at) && (
                        <span className="block font-semibold text-red-700">
                          {t('savedPriceNeeded')}
                        </span>
                      )}
                    {order?.kitchen_counts && (
                      <Ltr
                        as="span"
                        data-testid="table-kitchen-counts"
                        title={t('kitchenCountsTitle', order.kitchen_counts)}
                        className="ms-1 tabular-nums text-gray-500"
                      >
                        {order.kitchen_counts.waiting}-{order.kitchen_counts.ready}-
                        {order.kitchen_counts.served}
                      </Ltr>
                    )}
                  </span>
                </span>
                {tone === 'awaiting' && (
                  <span
                    data-testid="table-awaiting-payment"
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-100 text-amber-600"
                  >
                    <Clock size={17} />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </>
    );
  }

  return (
    // On a phone the page itself never scrolls: the header, table tabs and menu filters stay put while the menu scrolls.
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-foreground md:block md:h-auto md:min-h-screen md:overflow-visible">
      <ServerAppHeader
        logoUrl={
          regional?.store_logo_version
            ? `/api/server-app/branding/logo?v=${regional.store_logo_version}`
            : null
        }
        coverUrl={
          regional?.store_cover_version
            ? `/api/server-app/branding/cover?v=${regional.store_cover_version}`
            : null
        }
        tableText={headerTableText}
        selectedTableName={
          activeTable ? (activeTable.name ?? String(activeTable.number)) : undefined
        }
        customerName={(() => {
          const name = user
            ? (currentOrder?.customer?.name ?? customerName.trim())
            : guestOrder?.customer_name;
          if (name) return t('customerHonorific', { name });
          return user ? null : <span data-testid="server-app-guest-name">{t('guestLabel')}</span>;
        })()}
        language={language}
        onLanguage={chooseLanguage}
        menuLocale={menuLocale}
        onCycleMenuLocale={user ? undefined : cycleMenuLocale}
        onStaffLogin={() => setShowLogin(true)}
        staffLoginLabel={tAuth('signIn')}
        staffName={user?.name}
        onStaffProfile={user ? () => setProfileOpen(true) : undefined}
        tablesExpanded={smartToolbar ? shownMode === 'table-selector' : showTablePicker}
        compact={compactHeader}
        onShowTables={
          toolbarTable
            ? undefined
            : smartToolbar
              ? () =>
                  shownMode === 'table-selector'
                    ? closeTablePanel()
                    : changeViewMode('table-selector')
              : user
                ? () => {
                    // Cycles: show the tables, then drop the chosen table, then fold the list away.
                    if (selectedTableId) {
                      if (sendInFlightRef.current) return;
                      clearSelectedTable();
                    } else if (showTablePicker && !isWide) {
                      setTablePickerOpen(false);
                      return;
                    }
                    setTablePickerOpen(true);
                    window.setTimeout(
                      () =>
                        tablePickerRef.current?.scrollIntoView({
                          block: 'start',
                          behavior: 'smooth',
                        }),
                      0,
                    );
                  }
                : undefined
        }
        tableSelectionDisabled={sending}
        dark={seesDark}
        onDark={toggleDark}
        onHistory={() => (user ? setOrderedItemsOpen(true) : setGuestHistoryOpen(true))}
        historyDisabled={user ? !activeTable : !guestTable}
        staffButton={
          user ? (
            <button
              type="button"
              onClick={() => setTableQrOpen(true)}
              disabled={!selectedTableId || sending}
              aria-label={t('showQr')}
              title={tTables('guestQrButton')}
              data-testid="server-app-table-qr-button"
              className={`${HEADER_WHITE_ACTION} min-w-0 max-w-[8rem] shrink! sm:max-w-[11rem]`}
            >
              <QrCode size={17} aria-hidden="true" className="shrink-0 text-brand" />
              <span
                data-testid="server-app-qr-label"
                className={compactHeader ? 'hidden truncate sm:inline' : 'truncate'}
              >
                {t('showQr')}
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setTableQrOpen(true)}
              disabled={!guestTable || !guestDeviceToken}
              aria-label={t('showQr')}
              title={tTables('guestQrButton')}
              data-testid="server-app-table-qr-button"
              className={`${HEADER_WHITE_ACTION} min-w-0 max-w-[8rem] shrink! sm:max-w-[11rem]`}
            >
              <QrCode size={17} aria-hidden="true" className="shrink-0 text-brand" />
              <span data-testid="server-app-qr-label" className="truncate">
                {t('showQr')}
              </span>
            </button>
          )
        }
      />
      {!user && (
        <GuestOrderHistory
          open={guestHistoryOpen}
          onClose={() => setGuestHistoryOpen(false)}
          order={guestOrder}
          loading={!guestOrderLoaded}
          asOf={guestOrderAsOf}
          tableName={guestTable?.name ?? null}
          onRequestBill={requestGuestBill}
          formatPrice={(amount) => money(amount, regional)}
          formatTime={(iso) =>
            formatDateForTenant(
              new Date(iso),
              regional?.country || '',
              regional?.timezone || 'UTC',
              {},
              { hour: '2-digit', minute: '2-digit' },
              language,
            )
          }
          imageOf={productImageOf}
        />
      )}

      {tablesLoaded && tables.length === 0 ? (
        <div className="flex min-h-[70vh] flex-col items-center justify-center gap-3 px-6 text-center">
          <LayoutGrid size={44} className="text-muted-foreground" />
          <h2 className="text-lg font-semibold">{t('noTablesTitle')}</h2>
          <p className="max-w-sm text-sm text-muted-foreground">{t('noTablesHint')}</p>
        </div>
      ) : (
        <main
          className={`mx-auto flex min-h-0 w-full max-w-6xl min-w-0 flex-1 flex-col gap-3 overflow-y-auto px-4 py-2 md:grid md:flex-none md:overflow-visible md:p-3 ${showTablePicker && !tablesInSidebar ? 'md:grid-cols-[180px_1fr] lg:grid-cols-[220px_1fr_340px]' : 'lg:grid-cols-[1fr_340px]'}`}
        >
          <GuestAlerts key={user?.id} api={api} apiPrefix="/api" enabled={!!user} />

          {tableQrOpen && api && user && selectedTableId && (
            <GuestTableQrDialog
              tableId={selectedTableId}
              api={api}
              apiPrefix="/api"
              onClose={() => setTableQrOpen(false)}
            />
          )}
          {tableQrOpen && api && !user && guestTable && guestDeviceToken && (
            <GuestTableQrDialog
              tableId={guestTable.id}
              api={api}
              apiPrefix="/api"
              guestDeviceToken={guestDeviceToken}
              onClose={() => setTableQrOpen(false)}
            />
          )}
          {(serveConfirmTables.length > 0 ||
            outOfStockAlerts.length > 0 ||
            guestBillTables.length > 0) && (
            <div
              data-testid="serve-confirm-alerts"
              className="flex flex-wrap gap-2 md:col-span-full"
            >
              {outOfStockAlerts.map(({ table, item }) => (
                <button
                  key={`oos-${item.id}`}
                  type="button"
                  data-testid="out-of-stock-alert"
                  onClick={() => {
                    selectTable(table.id);
                    if (!isWide) setTablePickerOpen(false);
                    setOrderedItemsOpen(true);
                  }}
                  className="animate-pulse rounded-lg border-2 border-red-600 bg-red-600 px-3 py-2 text-sm font-semibold text-white"
                >
                  {t('outOfStockAlert', {
                    table: table.name || table.number || '',
                    item: item.product_name,
                  })}
                  {backupTableIds.has(table.id) && ` · ${t('backupAlertTag')}`}
                </button>
              ))}
              {guestBillTables.map((table) => (
                <button
                  key={`bill-${table.id}`}
                  type="button"
                  data-testid="guest-bill-alert"
                  onClick={() => {
                    selectTable(table.id);
                    if (!isWide) setTablePickerOpen(false);
                    setOrderedItemsOpen(true);
                  }}
                  className="animate-pulse rounded-lg border-2 border-amber-500 bg-amber-500 px-3 py-2 text-sm font-semibold text-white"
                >
                  {t('guestBillAlert', { table: table.name || table.number || '' })}
                  {backupTableIds.has(table.id) && ` · ${t('backupAlertTag')}`}
                </button>
              ))}
              {serveConfirmTables.map((table) => (
                <button
                  key={table.id}
                  type="button"
                  data-testid="serve-confirm-alert"
                  onClick={() => {
                    selectTable(table.id);
                    if (!isWide) setTablePickerOpen(false);
                    setOrderedItemsOpen(true);
                  }}
                  className="animate-pulse rounded-lg border-2 border-red-500 bg-red-50 px-3 py-2 text-sm font-semibold text-red-700"
                >
                  {t('serveConfirmRequested', { table: table.name || table.number || '' })}
                  {backupTableIds.has(table.id) && ` · ${t('backupAlertTag')}`}
                </button>
              ))}
            </div>
          )}
          {showTablePicker && !tablesInSidebar && (
            <section
              ref={tablePickerRef}
              id="server-app-table-picker"
              data-testid="server-app-table-picker"
              className="min-w-0 shrink-0 scroll-mt-20 pb-4 md:rounded-lg md:border md:border-border md:bg-card md:p-3"
            >
              {renderTablePicker(false)}
            </section>
          )}

          {/* svh, not dvh: the menu keeps its height while a phone browser's toolbar slides in and out.
              On a phone the menu has no frame of its own, so the photos get the full width. */}
          <section
            ref={menuRef}
            className="flex min-h-[50dvh] min-w-0 flex-1 flex-col md:h-[calc(100svh-5rem)] md:min-h-96 md:flex-none md:rounded-lg md:border md:border-border md:bg-card md:p-3"
          >
            {user && !tablePickerOpen && activeTable && !isWide && showKitchenSummary && (
              <div data-testid="server-app-table-actions" className="mb-3">
                <TableKitchenSummary
                  items={(currentOrder?.items ?? []) as OrderedItem[]}
                  onOpenDetails={() => setOrderedItemsOpen(true)}
                />
              </div>
            )}
            {orderingLocked && (
              <div
                data-testid="server-app-awaiting-payment"
                className="mb-3 flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm font-medium text-amber-800"
              >
                <Clock size={17} className="shrink-0 text-amber-600" />
                {guestAccessMessage
                  ? t(guestAccessMessage)
                  : guestBillLocked
                    ? t('guestBillLockedNotice')
                    : t('tableAwaitingPaymentLocked')}
              </div>
            )}
            {guestPriceAlerts.length > 0 && (
              <ul
                role="status"
                data-testid="guest-price-alerts"
                className="mb-3 space-y-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-900"
              >
                {guestPriceAlerts.map(({ id, message }) => (
                  <li key={id}>{message}</li>
                ))}
              </ul>
            )}
            {!user && guestDeliveryStatus && (
              <p role="status" className="mb-3 rounded-lg bg-muted px-3 py-2 text-sm">
                {guestDeliveryStatus.kind === 'received'
                  ? t('guestOrderReceived', { orderNumber: guestDeliveryStatus.orderNumber })
                  : t(
                      guestDeliveryStatus.kind === 'queued'
                        ? 'guestOrderQueued'
                        : guestDeliveryStatus.kind === 'review'
                          ? 'guestOrderNeedsReview'
                          : 'couldNotSendOrder',
                    )}
              </p>
            )}
            <ProductGrid
              categories={shownMenu.categories}
              products={shownMenu.products}
              selectedCategory={selectedCategoryId}
              setSelectedCategory={setSelectedCategoryId}
              search={query}
              setSearch={setQuery}
              currency={regional?.currency || ''}
              categorySort={regional?.category_sort}
              itemSort={regional?.item_sort}
              disabled={sending || orderingLocked}
              onProductClick={addFromMenu}
              onScannedVariant={(product, variant, quantity) => {
                if (sendInFlightRef.current) return;
                if (scannedVariantNeedsCustomizer(product, variant)) {
                  openAddonModal(product, quantity, variant);
                } else addDraftLine(product, quantity, [], '', variant);
              }}
              onScaledProduct={(product, quantity) => {
                if (sendInFlightRef.current) return;
                addDraftLine(product, quantity, [], '');
              }}
              cartQuantities={draftQuantities}
              formatPrice={(amount) => money(amount, regional)}
              showImages={true}
              gridClassName={
                menuLayout === 'vertical'
                  ? 'grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 md:grid-cols-2 lg:grid-cols-3'
                  : 'grid-cols-2'
              }
              searchPlaceholder={smartSearchFn ? tPos('smartSearchPlaceholder') : t('searchMenu')}
              smartSearch={smartSearchFn}
              onSmartVariant={(product, variant) => {
                if (sendInFlightRef.current) return;
                openAddonModal(product, 1, variant);
              }}
              categoryLayout={menuLayout === 'vertical' ? 'sidebar' : 'top'}
              sidebarHeaderFixed={smartToolbar}
              hideSearch={toolbarSearch}
              searchMode={
                shownMode === 'smart-search'
                  ? { onClose: () => changeViewMode('category'), closeLabel: tCommon('close') }
                  : null
              }
              onSidebarSelect={() => changeViewMode('category')}
              contentPanel={
                shownMode === 'table-selector' ? (
                  <section
                    ref={tablePickerRef}
                    id="server-app-table-picker"
                    data-testid="server-app-table-picker"
                    data-panel="true"
                  >
                    <div className="mb-2 flex items-center gap-2">
                      <h2 className="text-base font-semibold">{t('selectTable')}</h2>
                      <button
                        type="button"
                        data-testid="table-panel-close"
                        onClick={closeTablePanel}
                        aria-label={tCommon('close')}
                        title={tCommon('close')}
                        className="ms-auto flex size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-muted"
                      >
                        <X size={20} aria-hidden="true" />
                      </button>
                    </div>
                    {renderTablePicker(false, true)}
                  </section>
                ) : shownMode === 'quick-menu' ? (
                  <div data-testid="quick-menu-panel">{renderQuickOrderPanel('grid')}</div>
                ) : undefined
              }
              sidebarHeader={
                smartToolbar ? (
                  <VerticalSmartToolbar
                    mode={shownMode}
                    onMode={(next) =>
                      shownMode === 'table-selector' && next === 'category'
                        ? closeTablePanel()
                        : changeViewMode(next)
                    }
                    showTable={toolbarTable}
                    showSearch={toolbarSearch}
                    showQuickMenu={toolbarQuickMenu}
                    tableName={activeTable ? activeTable.name || activeTable.number || null : null}
                    tableStatus={activeTableStatus}
                    tableTone={activeTableTone}
                    disabled={sending}
                  />
                ) : tablesInSidebar ? (
                  <section
                    ref={tablePickerRef}
                    id="server-app-table-picker"
                    data-testid="server-app-table-picker"
                    className="mb-2 scroll-mt-20 border-b border-border pb-2"
                  >
                    <button
                      type="button"
                      data-testid="sidebar-table-toggle"
                      aria-expanded={sidebarTablesOpen}
                      disabled={sending || !selectedTableId}
                      onClick={() => setSidebarTablesExpanded((open) => !open)}
                      className="mb-1.5 flex min-h-12 w-full flex-col items-center justify-center rounded-xl border-2 border-brand bg-card px-1.5 py-1 text-center leading-tight touch-manipulation disabled:cursor-default"
                    >
                      <span className="text-[0.6875rem] text-muted-foreground">{t('tables')}</span>
                      <span className="line-clamp-2 break-words text-[0.8125rem] font-semibold">
                        {activeTable ? activeTable.name || activeTable.number : t('selectTable')}
                      </span>
                    </button>
                    {sidebarTablesOpen && renderTablePicker(true)}
                  </section>
                ) : undefined
              }
              quickFilters={shownQuickFilters}
              bestseller={bestsellerGrid}
              smartBadges={smartGrid}
              scrollSpy
              flat
              toolbarActions={
                quickOrderOn && !toolbarQuickMenu
                  ? ({ searchActive }) => (
                      <QuickOrderToolbar
                        state={quickOrderState}
                        stickyEnabled={quickOrder.settings.stickyEnabled}
                        showMember={quickOrder.settings.member.showButtonWhenPinned}
                        compact={searchActive}
                        onToggle={() =>
                          saveQuickOrderPrefs({
                            panelState: quickOrderState === 'closed' ? 'open' : 'closed',
                          })
                        }
                        onPin={() => saveQuickOrderPrefs({ panelState: 'pinned' })}
                        onUnpin={() => saveQuickOrderPrefs({ panelState: 'open' })}
                        onMember={
                          quickOrder.settings.member.enabled ||
                          process.env.NODE_ENV !== 'production'
                            ? () => setMemberPreviewOpen(true)
                            : undefined
                        }
                      />
                    )
                  : undefined
              }
              pinnedHeader={
                quickOrderState === 'pinned' && !toolbarQuickMenu ? quickOrderPanel : undefined
              }
              catalogHeader={
                quickOrderState === 'open' && !toolbarQuickMenu ? quickOrderPanel : undefined
              }
              stickyToolbarClassName={
                quickOrderState === 'pinned' && !toolbarQuickMenu
                  ? 'bg-background md:bg-card'
                  : undefined
              }
            />
            {suggestionSheet && guestMode && suggestions.length > 0 && (
              <SuggestionStrip
                variant="sheet"
                suggestions={suggestions}
                formatPrice={(amount) => money(amount, regional)}
                onShown={showSuggestion}
                onPick={pickSuggestion}
                onDismiss={(suggestion) => {
                  dismissSuggestion(suggestion);
                  setSuggestionSheet(false);
                }}
                onClose={() => setSuggestionSheet(false)}
              />
            )}
          </section>

          <section
            data-testid="server-app-ticket-panel"
            className={`${showTablePicker && !tablesInSidebar ? 'md:col-span-2 lg:col-span-1' : ''} hidden min-w-0 rounded-lg border border-border bg-card p-3 pb-0 md:block md:sticky md:top-16 md:max-h-[calc(100dvh-5rem)] md:self-start md:overflow-y-auto`}
          >
            {ticketPanelBody}
          </section>
        </main>
      )}

      {transferMode && activeTable && (
        <TableTransferDialog
          mode={transferMode}
          fromName={activeTable.name ?? String(activeTable.number)}
          fromId={activeTable.id}
          busy={transferring}
          tables={tables.map((table) => ({
            id: table.id,
            name: table.name ?? String(table.number),
            occupied: Boolean(table.activeOrder || table.current_order),
            reserved: table.status === 'reserved',
          }))}
          onConfirm={(target) => void transferOrderTo(transferMode, target)}
          onClose={() => setTransferMode(null)}
        />
      )}

      {orderedItemsOpen && activeTable && (
        <OrderedItemsScreen
          tableName={activeTable.name ?? String(activeTable.number)}
          orderLoading={orderLoadedTableId !== selectedTableId && !orderLookupFailed}
          onRetryOrder={
            orderLookupFailed ? () => void loadOrder(activeTable.id).catch(() => {}) : undefined
          }
          orderNumber={currentOrder?.order_number}
          items={drinksLast((currentOrder?.items ?? []) as OrderedItem[], isDrinkItem)}
          onBack={() => {
            setOrderedItemsOpen(false);
            setSummaryHiddenTable(selectedTableId);
          }}
          onAddItems={() => {
            setOrderedItemsOpen(false);
            setTablePickerOpen(false);
          }}
          addItemsLocked={orderingLocked}
          onTakeaway={(item) => changeSentItem(item.id, 'takeaway')}
          onCancel={(item) => changeSentItem(item.id, 'cancel')}
          onConfirmServed={(item) => changeSentItem(item.id, 'confirm-served')}
          kitchenPricesToApprove={kitchenPricesToApprove}
          onApproveKitchenPrice={approveKitchenPrice}
          onConfirmServedMany={confirmServedMany}
          serveConfirmRequested={Boolean(currentOrder?.serve_confirm_requested_at)}
          total={currentOrder?.total}
          formatPrice={(amount) => money(amount, regional)}
          imageOf={productImageOf}
          billPrintLocked={billPrintLocked}
          onPrintBill={requestBill}
          onMoveTable={canMoveTable ? () => setTransferMode('move') : undefined}
          onMergeTable={() => setTransferMode('merge')}
        />
      )}

      <Drawer
        open={mobileCartOpen}
        onOpenChange={(open) => {
          // With food waiting and no table yet, the cart button goes straight to the tables.
          if (open && user && !selectedTableId && draftItemCount > 0) chooseTableToSend(true);
          else setMobileCartOpen(open);
        }}
      >
        <DrawerTrigger asChild>
          <button
            data-testid="server-app-cart-button"
            className={`${orderedItemsOpen ? 'hidden' : 'flex'} fixed bottom-5 end-5 z-40 h-14 w-14 items-center justify-center rounded-full bg-brand text-white shadow-lg hover:bg-brand-hover active:bg-brand-hover md:hidden`}
            aria-label={t('currentTicket')}
          >
            <ShoppingCart size={22} />
            {draftItemCount > 0 && (
              <span className="absolute -top-0.5 -end-0.5 flex h-5 w-5 items-center justify-center rounded-full bg-red-500 text-xs font-bold text-white">
                <Ltr>{draftItemCount}</Ltr>
              </span>
            )}
          </button>
        </DrawerTrigger>
        <DrawerContent className="max-h-[85vh] text-foreground">
          <div className="max-h-[80vh] overflow-y-auto px-3 pb-3">{ticketPanelBody}</div>
        </DrawerContent>
      </Drawer>

      {quickOrderOn && (
        <QuickOrderPinsDrawer
          open={quickOrderPinsOpen}
          fontScale={fontScale}
          onFontScale={(next) => {
            const scale = clampFontScale(next);
            storeFontScale(SERVER_APP_FONT_SCALE_KEY, scale);
            setFontScale(scale);
          }}
          onOpenChange={setQuickOrderPinsOpen}
          pins={quickOrderPinIds.flatMap((id) => menuProductById.get(id) ?? [])}
          products={shownMenu.products}
          maxPins={quickOrder.settings.maxPinnedItems}
          canSaveForStore={tenantCan(user as unknown as Tenant, 'catalog.manage')}
          savingForStore={savingStorePins}
          usingStorePins={quickOrder.prefs.pins === null}
          formatPrice={(amount) => money(amount, regional)}
          onChange={(pins) => saveQuickOrderPrefs({ pins })}
          onReset={() => saveQuickOrderPrefs({ pins: null })}
          onSaveForStore={() => void saveStorePins()}
        />
      )}
      {quickOrderOn && (
        <MemberPlaceholderDialog open={memberPreviewOpen} onOpenChange={setMemberPreviewOpen} />
      )}
      {pendingTableSwitch && (
        <Drawer
          open
          onOpenChange={(open) => {
            if (!open) setPendingTableSwitch(null);
          }}
        >
          <DrawerContent data-testid="table-switch-guard" className="text-foreground">
            <DrawerHeader>
              <DrawerTitle>{t('tableSwitchDraftTitle')}</DrawerTitle>
              <DrawerDescription>
                {t('tableSwitchDraftBody', {
                  count: draftItemCount,
                  from: activeTable ? activeTable.name || activeTable.number || '' : '',
                  to: pendingSwitchName,
                })}
              </DrawerDescription>
            </DrawerHeader>
            <div className="flex flex-col gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
              <button
                type="button"
                data-testid="table-switch-stay"
                onClick={() => {
                  setPendingTableSwitch(null);
                  changeViewMode('category');
                }}
                className="min-h-12 rounded-xl bg-brand px-4 font-semibold text-white"
              >
                {t('tableSwitchStay')}
              </button>
              <button
                type="button"
                data-testid="table-switch-review"
                onClick={() => {
                  setPendingTableSwitch(null);
                  changeViewMode('category');
                  if (!isWide) setMobileCartOpen(true);
                }}
                className="min-h-12 rounded-xl border border-border bg-card px-4 font-semibold"
              >
                {t('tableSwitchReview')}
              </button>
              <button
                type="button"
                data-testid="table-switch-move"
                onClick={() => {
                  const target = pendingTableSwitch;
                  setPendingTableSwitch(null);
                  applyTableFromPicker(target);
                }}
                className="min-h-12 rounded-xl border border-orange-300 bg-orange-50 px-4 font-semibold text-orange-800 dark:border-orange-700 dark:bg-orange-950/40 dark:text-orange-200"
              >
                {t('tableSwitchMove', { table: pendingSwitchName })}
              </button>
            </div>
          </DrawerContent>
        </Drawer>
      )}

      {addonModalProduct && (
        <AddonModal
          product={addonModalProduct}
          currency={regional?.currency || ''}
          country={regional?.country}
          initialQuantity={addonModalQuantity}
          initialVariant={addonModalVariant}
          onAdd={(addedProduct, quantity, addons, instructions, variant) => {
            if (sendInFlightRef.current || addonModalSendSeqRef.current !== sendSeqRef.current) {
              return;
            }
            addDraftLine(addedProduct, quantity, addons, instructions, variant);
          }}
          onClose={() => {
            setAddonModalProduct(null);
            setAddonModalQuantity(1);
            setAddonModalVariant(null);
          }}
        />
      )}

      {editingDraftLine && (
        <AddonModal
          product={editingDraftLine.product}
          currency={regional?.currency || ''}
          country={regional?.country}
          mode="edit"
          initialQuantity={editingDraftLine.quantity}
          initialAddons={editingDraftLine.addons}
          initialInstructions={editingDraftLine.special_instructions}
          initialVariant={editingDraftLine.variant}
          onAdd={(_editedProduct, quantity, addons, instructions, variant) => {
            if (sendInFlightRef.current || editingDraftSendSeqRef.current !== sendSeqRef.current) {
              return;
            }
            updateDraftLine(editingDraftLine.id, quantity, addons, instructions, variant);
          }}
          onClose={() => {
            setEditingDraftLine(null);
            if (reopenCartAfterEditRef.current) setMobileCartOpen(true);
            reopenCartAfterEditRef.current = false;
          }}
        />
      )}

      {moveTableModalOpen && activeTable && currentOrder && canMoveTable && (
        <MoveTableModal
          sourceTable={
            {
              ...activeTable,
              activeOrder: currentOrder,
            } as unknown as FullTable
          }
          apiClient={api || undefined}
          formatPrice={(amount) => money(amount, regional)}
          onClose={() => setMoveTableModalOpen(false)}
          onSuccess={async (movedData) => {
            const sourceTableId = String(
              (movedData.sourceTable as Table | undefined)?.id ?? activeTable.id,
            );
            const targetTable = movedData.targetTable as Table;
            const targetTableId = String(targetTable.id);
            const targetTableName = targetTable.name || targetTable.number;
            movePendingSendAttempt(sourceTableId, targetTableId, targetTableName);
            setMoveTableModalOpen(false);
            if (selectedTableIdRef.current === sourceTableId) {
              selectTable(targetTableId);
            }
            await loadAll().catch(() => {});
          }}
        />
      )}
    </div>
  );
}

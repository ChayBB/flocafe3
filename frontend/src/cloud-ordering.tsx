import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { IntlProvider, useTranslations } from 'use-intl';
import { Minus, Plus, QrCode, Send, ShoppingCart, SquarePen, Trash2 } from 'lucide-react';
import QRCode from 'qrcode';
import toast, { Toaster } from 'react-hot-toast';
import ProductGrid from '@/components/pos/ProductGrid';
import { blockLongPressMenu } from '@/lib/block-long-press-menu';
import { lockPageZoom } from '@/lib/lock-page-zoom';
import { reopenPage } from '@/lib/reopen-page';
import AddonModal from '@/components/pos/AddonModal';
import { Button } from '@/components/ui/button';
import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { HEADER_WHITE_ACTION, ServerAppHeader } from '@/components/server-app/ServerAppHeader';
import { holdDarkClass } from '@/lib/kds-screen-mode';
import { ItemStatusBadge } from '@/components/server-app/ItemStatus';
import { ItemThumb } from '@/components/server-app/OrderedItems';
import {
  GuestOrderHistory,
  type GuestOrder,
  type GuestOrderItem,
} from '@/components/server-app/GuestOrderHistory';
import type { GuestBillRequestFailure } from '@/components/server-app/GuestBill';
import { cloudGuestItemStatus, cloudGuestOrder, cloudSentItemLine } from '@/lib/cloud-guest-order';
import { Ltr } from '@/components/layout/Ltr';
import {
  presentCloudMenu,
  type CloudMenuItem,
  type PosMenuPresentation,
} from '@/lib/cloud-menu-presentation';
import { productNeedsCustomizer } from '@/lib/product-variants';
import { kdsItemLine } from '@/lib/item-options-note';
import { buildMenuQuickFilters } from '@/lib/menu-quick-filters';
import type { Addon, Product, ProductVariant } from '@/lib/types';
import { LANGUAGES, isLanguage, type Language } from '@/lib/i18n/languages';
import {
  BESTSELLER_BADGE_STYLES,
  bestsellerLabel,
  type BestsellerBadgeConfig,
} from '@shared/bestseller';
import { SuggestionStrip } from '@/components/smart-menu/SuggestionStrip';
import {
  createEventQueue,
  eventFields,
  mayShowPopup,
  newRecommendationId,
  newSessionKey,
  readSmartMenuMeta,
  recordPopup,
  smartBadgesGrid,
  suggestFor,
  type SmartMenuMeta,
  type Suggestion,
  type SuggestionEvent,
} from '@/lib/smart-menu-client';

/** Only the fields the Cloud accepts; session keys come from the table session there. */
function cloudEvent(event: SuggestionEvent) {
  const fields = [
    'recommendation_id',
    'recommendation_type',
    'rule_id',
    'source_product_id',
    'target_product_id',
  ] as const;
  return {
    event_id: event.event_id,
    kind: event.kind,
    ...Object.fromEntries(
      fields.filter((field) => event[field]).map((field) => [field, event[field]]),
    ),
  };
}
import messages from '@/lib/i18n/messages/th.json';

interface Line {
  menu_item_id: string;
  quantity: number;
  note?: string;
  addons?: { id: string; quantity: number }[];
  recommendation_id?: string;
}

interface Attempt {
  key: string;
  body: { menu_locale?: string; menu_revision?: string; note?: string; items: Line[] };
}

interface SentOrder {
  id: string;
  status: string;
  pos_order_number: string | null;
  items: {
    name: string;
    has_variant?: boolean;
    quantity: number;
    note: string;
    status?: string | null;
    total_satang?: number;
    addons: { name: string; quantity: number }[];
  }[];
}

interface Branding {
  logo?: string;
  cover?: string;
}

const uuid = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const DEFAULT_SCROLL_PERCENT = 87;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const money = new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB' });
const plainAmount = new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 });
const assetUrl = (file: string) => new URL(file, import.meta.url).href;
const menuImageFile = /^(?:menu-images|\/api\/v1\/menu-images)\/[a-f0-9]{64}\.(webp|png|jpeg|gif)$/;
const brandingFile = /^branding\/[a-f0-9]{64}\.(webp|png|jpeg|gif)$/;
const cloudBrandingName = /^[a-f0-9]{64}\.(webp|png|jpeg|gif)$/;
const LANGUAGE_KEY = 'flocafe-guest-language';
const DARK_KEY = 'flocafe-guest-dark';

function readStored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // The choice still applies to this visit.
  }
}

/** The table's own ordering link, so a guest can let others at the table scan it. */
function tableLink() {
  const table = new URLSearchParams(location.hash.slice(1)).get('table');
  return table && uuid.test(table) ? `${location.origin}/#table=${table}` : null;
}

function TableQrDialog({
  link,
  title,
  onClose,
}: {
  link: string;
  title: string;
  onClose: () => void;
}) {
  // The dialog mounts its content in a portal, so draw once the canvas is attached.
  const canvas = useCallback(
    (node: HTMLCanvasElement | null) => {
      if (node)
        void QRCode.toCanvas(node, link, { width: 280, margin: 2, errorCorrectionLevel: 'M' });
    },
    [link],
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="cloud-table-qr" className="max-w-sm gap-4 rounded-2xl p-6">
        <DialogTitle className="text-center text-lg font-bold">{title}</DialogTitle>
        <DialogDescription className="sr-only">{link}</DialogDescription>
        <canvas ref={canvas} className="mx-auto rounded-lg bg-white" />
      </DialogContent>
    </Dialog>
  );
}
const lineKey = (line: Line) =>
  JSON.stringify([
    line.menu_item_id,
    (line.addons ?? []).map(({ id, quantity }) => [id, quantity]).sort(),
  ]);

function request(path: string, options?: RequestInit) {
  return fetch(path, {
    ...options,
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    mode: 'same-origin',
    signal: AbortSignal.timeout(15_000),
  });
}

async function session() {
  const params = new URLSearchParams(location.hash.slice(1));
  const table = params.get('table');
  const supplied = params.get('table_token');
  if (supplied && tokenPattern.test(supplied)) return { token: supplied, cache: null };
  if (!table || !uuid.test(table)) throw new Error('กรุณาสแกน QR ประจำโต๊ะจากร้าน');
  const cache = `flocafe-table-session:${table}`;
  const cached = sessionStorage.getItem(cache);
  if (cached && tokenPattern.test(cached)) return { token: cached, cache };
  const response = await request('/api/v1/table-qr/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ table_key: table }),
  });
  if (response.status === 409) return null;
  if (response.status === 429) throw new Error('มีอุปกรณ์ใช้โต๊ะนี้ครบแล้ว กรุณาติดต่อพนักงาน');
  if (!response.ok) throw new Error('ติดต่อระบบสั่งอาหารไม่ได้ กรุณาลองอีกครั้ง');
  const { table_token } = await response.json();
  if (!tokenPattern.test(table_token)) throw new Error('เปิดรายการสั่งอาหารไม่ได้ กรุณาติดต่อพนักงาน');
  sessionStorage.setItem(cache, table_token);
  return { token: table_token as string, cache };
}

function orderingBlock(data: {
  outside_business_hours?: unknown;
  store_ordering_closed?: unknown;
  pos_unavailable?: unknown;
  order_access?: { code?: unknown } | null;
}) {
  const code = data.order_access?.code;
  if (
    code === 'STORE_ORDERING_CLOSED' ||
    code === 'OUTSIDE_BUSINESS_HOURS' ||
    code === 'POS_UNAVAILABLE'
  ) {
    return code;
  }
  if (data.store_ordering_closed === true) return 'STORE_ORDERING_CLOSED';
  if (data.outside_business_hours === true) return 'OUTSIDE_BUSINESS_HOURS';
  if (data.pos_unavailable === true) return 'POS_UNAVAILABLE';
  return null;
}

async function readMenu(response: Response): Promise<{
  items: CloudMenuItem[];
  revision?: string;
  scrollPercent: number;
  branding?: Branding;
  bestsellerBadge: BestsellerBadgeConfig | null;
  smartMeta: SmartMenuMeta | null;
  orderBlock: ReturnType<typeof orderingBlock>;
}> {
  if (!response.ok) throw new Error('โหลดเมนูไม่สำเร็จ กรุณาลองอีกครั้ง');
  const data = await response.json();
  if (
    !Array.isArray(data.items) ||
    !data.items.every(
      (item: CloudMenuItem) =>
        item &&
        typeof item.id === 'string' &&
        uuid.test(item.id) &&
        typeof item.name === 'string' &&
        Number.isSafeInteger(item.price_satang) &&
        item.price_satang >= 0 &&
        (item.price_unit == null || item.price_unit === 'kg') &&
        (item.category == null || typeof item.category === 'string'),
    )
  )
    throw new Error('โหลดเมนูไม่สำเร็จ');
  return {
    items: data.items,
    orderBlock: orderingBlock(data),
    revision: uuid.test(data.menu_revision ?? '') ? data.menu_revision : undefined,
    scrollPercent:
      Number.isInteger(data.scroll_percent) &&
      data.scroll_percent >= 50 &&
      data.scroll_percent <= 100
        ? (data.scroll_percent as number)
        : DEFAULT_SCROLL_PERCENT,
    branding: cloudBranding(data.branding),
    bestsellerBadge: cloudBestsellerBadge(data.bestseller_badge),
    smartMeta: readSmartMenuMeta(data.smart_menu),
  };
}

/** The badge look the POS pushed; anything malformed hides the badge instead of failing the menu. */
function cloudBestsellerBadge(value: unknown): BestsellerBadgeConfig | null {
  if (!value || typeof value !== 'object') return null;
  const { style, label_th, label_en } = value as Record<string, unknown>;
  if (
    !(BESTSELLER_BADGE_STYLES as readonly unknown[]).includes(style) ||
    typeof label_th !== 'string' ||
    typeof label_en !== 'string'
  )
    return null;
  return {
    style: style as BestsellerBadgeConfig['style'],
    position: 'top_left',
    label_th: label_th.slice(0, 60),
    label_en: label_en.slice(0, 60),
  };
}

/** Branding the POS pushed to the Cloud; undefined when it never has, so the baked files apply. */
function cloudBranding(value: unknown): Branding | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const pick = (name: unknown) =>
    typeof name === 'string' && cloudBrandingName.test(name)
      ? `/api/v1/menu-images/branding/${name}`
      : undefined;
  const { logo, cover } = value as { logo?: unknown; cover?: unknown };
  return { logo: pick(logo), cover: pick(cover) };
}

function readSentOrders(data: unknown): SentOrder[] | null {
  const orders = (data as { orders?: unknown })?.orders;
  if (!Array.isArray(orders)) return null;
  return orders.every(
    (order: SentOrder) =>
      order &&
      typeof order.id === 'string' &&
      typeof order.status === 'string' &&
      Array.isArray(order.items) &&
      order.items.every(
        (item) =>
          item &&
          typeof item.name === 'string' &&
          Number.isSafeInteger(item.quantity) &&
          Array.isArray(item.addons),
      ),
  )
    ? orders
    : null;
}

function staffAreaUrl(address: string) {
  const url = new URL(address);
  url.searchParams.set('staff', 'area');
  url.searchParams.set('return', tableLink() ?? `${location.origin}/`);
  return url.href;
}

function staticJson(file: string) {
  return fetch(assetUrl(file), {
    credentials: 'omit',
    cache: 'force-cache',
    mode: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  }).then((response) => (response.ok ? response.json() : null));
}

function Ordering({
  language,
  onLanguage,
}: {
  language: Language;
  onLanguage: (language: Language) => void;
}) {
  const t = useTranslations('serverApp');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const [menu, setMenu] = useState<CloudMenuItem[]>([]);
  const [scrollPercent, setScrollPercent] = useState(DEFAULT_SCROLL_PERCENT);
  const [snapshot, setSnapshot] = useState<PosMenuPresentation>();
  const [bakedBranding, setBakedBranding] = useState<Branding>({});
  const [liveBranding, setLiveBranding] = useState<Branding>();
  const [bestsellerBadge, setBestsellerBadge] = useState<BestsellerBadgeConfig | null>(null);
  const [smartMeta, setSmartMeta] = useState<SmartMenuMeta | null>(null);
  const [smartSession] = useState(() => newSessionKey('cloud'));
  const suggestionIdMap = useRef(new Map<string, string>());
  const pendingSuggestion = useRef<{ productId: string; id: string } | null>(null);
  const [dismissedSuggestions, setDismissedSuggestions] = useState<string[]>([]);
  const [suggestionSheet, setSuggestionSheet] = useState(false);
  const smartEventQueue = useRef<ReturnType<typeof createEventQueue> | null>(null);
  const smartEvents = () =>
    (smartEventQueue.current ??= createEventQueue((events) => {
      const current = context.current;
      if (!current) return Promise.resolve();
      return request('/api/v1/recommendation-events', {
        method: 'POST',
        headers: { Authorization: `Bearer ${current.token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ events: events.map(cloudEvent) }),
      });
    }));
  const branding = liveBranding ?? bakedBranding;
  const [tableName, setTableName] = useState('');
  const [qrOpen, setQrOpen] = useState(false);
  const [dark, setDark] = useState(() => readStored(DARK_KEY) === '1');
  useEffect(() => holdDarkClass(dark), [dark]);
  const [category, setCategory] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<Line[]>([]);
  const [customize, setCustomize] = useState<{
    product: Product;
    quantity: number;
    variant?: ProductVariant;
  }>();
  const [editing, setEditing] = useState<{
    key: string;
    product: Product;
    line: Line;
    variant?: ProductVariant;
    addons: Addon[];
  }>();
  const [orderNote, setOrderNote] = useState('');
  const [sent, setSent] = useState<SentOrder[]>([]);
  const [billAwaitingPayment, setBillAwaitingPayment] = useState(false);
  const [orderBlock, setOrderBlock] = useState<ReturnType<typeof orderingBlock>>(null);
  const orderBlockMessage =
    orderBlock === 'STORE_ORDERING_CLOSED'
      ? t('cloudStoreOrderingClosed')
      : orderBlock === 'OUTSIDE_BUSINESS_HOURS'
        ? t('cloudOutsideBusinessHours')
        : orderBlock === 'POS_UNAVAILABLE'
          ? t('cloudPosUnavailable')
          : '';
  const [guestOrder, setGuestOrder] = useState<GuestOrder | null>(null);
  const [guestOrderLoaded, setGuestOrderLoaded] = useState(false);
  const [asOf, setAsOf] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const billRequested = Boolean(guestOrder?.bill_requested_at);
  const announced = useRef(new Map<string, string | null>());
  const [pending, setPending] = useState<Attempt>();
  const [sentCart, setSentCart] = useState<{ cart: Line[]; orderId: string } | null>(null);
  const submittedOrder = sent.find((order) => order.id === sentCart?.orderId);
  const submittedItemStatuses = new Set(
    submittedOrder?.items.map((item) => cloudGuestItemStatus(submittedOrder.status, item.status)),
  );
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [expired, setExpired] = useState(false);
  const [status, setStatus] = useState('กำลังตรวจสอบ QR ของโต๊ะ…');
  const [canReload, setCanReload] = useState(false);
  const [ready, setReady] = useState(false);
  const flight = useRef(false);
  const context = useRef<{ token: string; storageKey: string; revision?: string } | null>(null);
  const presentation = useMemo(
    () => presentCloudMenu(menu, snapshot, language),
    [menu, snapshot, language],
  );

  const load = useCallback(
    async function loadSession(renewed = false): Promise<void> {
      try {
        const params = new URLSearchParams(location.hash.slice(1));
        const table = params.get('table');
        const stored = table && sessionStorage.getItem(`flocafe-table-session:${table}`);
        const preview =
          table && uuid.test(table) && !params.has('table_token') && !stored
            ? request('/api/v1/menu', { headers: { 'X-Flo-Table-Key': table } }).catch(() => null)
            : null;
        const current = await session();
        const browse = async () => {
          const table = new URLSearchParams(location.hash.slice(1)).get('table');
          if (!table || !uuid.test(table)) throw new Error('กรุณาสแกน QR ประจำโต๊ะจากร้าน');
          const data = await readMenu(
            (await preview) ??
              (await request('/api/v1/menu', { headers: { 'X-Flo-Table-Key': table } })),
          );
          context.current = null;
          setMenu(data.items);
          setOrderBlock(data.orderBlock);
          setScrollPercent(data.scrollPercent);
          if (data.branding) setLiveBranding(data.branding);
          setBestsellerBadge(data.bestsellerBadge);
          setSmartMeta(data.smartMeta);
          setReady(true);
          setExpired(true);
          setCanReload(true);
          setStatus('ดูเมนูได้ QR โต๊ะนี้ไม่พร้อมใช้งาน กรุณาแจ้งพนักงาน');
        };
        if (!current) {
          await browse();
          return;
        }
        const { token, cache } = current;
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
        const storageKey =
          'flocafe-order:' +
          Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
        const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') as Attempt | null;
        context.current = { token, storageKey };
        setPending(saved ?? undefined);
        if (saved) setOpen(true);
        const prefetched = await preview;
        const response = prefetched?.ok
          ? prefetched
          : await request('/api/v1/menu', {
              headers: { Authorization: `Bearer ${token}` },
            });
        if (response.status === 401) {
          if (cache && !saved) sessionStorage.removeItem(cache);
          setExpired(true);
          if (saved) throw new Error('QR หมดอายุและยังไม่ทราบผล กรุณาให้พนักงานตรวจสอบออเดอร์');
          if (cache) {
            if (!renewed) {
              await loadSession(true);
              return;
            }
            await browse();
            return;
          }
          throw new Error('QR หมดอายุ กรุณาลองใหม่หรือขอ QR จากพนักงาน');
        }
        const data = await readMenu(response);
        context.current.revision = data.revision;
        setMenu(data.items);
        setOrderBlock(data.orderBlock);
        setScrollPercent(data.scrollPercent);
        if (data.branding) setLiveBranding(data.branding);
        setBestsellerBadge(data.bestsellerBadge);
        setSmartMeta(data.smartMeta);
        setReady(true);
        setCanReload(false);
        setExpired(false);
        setStatus(saved ? 'ยังไม่ทราบผลของรายการก่อนหน้า กดส่งรายการเดิมอีกครั้งเพื่อตรวจผล' : '');
      } catch (error) {
        setStatus(error instanceof Error ? error.message : 'เปิดรายการสั่งอาหารไม่ได้ กรุณาลองใหม่');
        setCanReload(true);
      }
    },
    [setOpen],
  );

  const sentRequest = useRef(0);
  const refreshSent = useCallback(async () => {
    const current = context.current;
    if (!current) return;
    const requestId = ++sentRequest.current;
    try {
      const response = await request('/api/v1/table-session/orders', {
        headers: { Authorization: `Bearer ${current.token}` },
      });
      if (!response.ok) return;
      const body = await response.json();
      const orders = readSentOrders(body);
      if (!orders || requestId !== sentRequest.current || context.current !== current) return;
      setBillAwaitingPayment(body.bill_awaiting_payment === true);
      setOrderBlock(orderingBlock(body));
      setGuestOrder(cloudGuestOrder(body, orders));
      setAsOf(typeof body.as_of === 'string' ? body.as_of : new Date().toISOString());
      setGuestOrderLoaded(true);
      if (typeof body.table_name === 'string') setTableName(body.table_name.slice(0, 80));
      const seen = announced.current;
      for (const order of orders) {
        order.items.forEach((item, index) => {
          const key = `${order.id}:${index}`;
          const status = cloudGuestItemStatus(order.status, item.status);
          const before = seen.get(key);
          seen.set(key, status);
          if (before === undefined || before === status) return;
          if (status === 'preparing' || status === 'ready' || status === 'served') {
            const label =
              status === 'preparing'
                ? t('statusPreparing')
                : status === 'ready'
                  ? t('statusReady')
                  : t('statusServed');
            toast(`${item.name} · ${label}`, {
              icon: status === 'ready' ? '🔔' : undefined,
              duration: 6000,
            });
            if (status === 'ready') navigator.vibrate?.([200, 100, 200]);
          }
        });
      }
      setSent(orders);
    } catch {
      // Keep the last known payment lock while the Cloud is unreachable.
    }
  }, [t]);

  useEffect(() => {
    if (!ready || expired) return;
    void refreshSent();
    const timer = window.setInterval(() => void refreshSent(), 15_000);
    return () => window.clearInterval(timer);
  }, [ready, expired, refreshSent]);

  useEffect(() => {
    window.dispatchEvent(new Event('flo-menu-mounted'));
    void Promise.resolve().then(() => load());
    void staticJson('./menu-presentation.json')
      .then((data) => {
        if (
          data &&
          Array.isArray(data.categories) &&
          Array.isArray(data.products) &&
          Array.isArray(data.popular)
        )
          setSnapshot(data);
      })
      .catch(() => {});
    void staticJson('./branding.json')
      .then((data) => {
        const pick = (file: unknown) =>
          typeof file === 'string' && brandingFile.test(file) ? assetUrl(file) : undefined;
        if (data) setBakedBranding({ logo: pick(data.logo), cover: pick(data.cover) });
      })
      .catch(() => {});
    window.addEventListener('hashchange', reopenPage);
    return () => window.removeEventListener('hashchange', reopenPage);
  }, [load]);

  const lines = pending?.body.items ?? cart;
  const count = lines.reduce((total, line) => total + line.quantity, 0);
  const weighed = (line: Line) => presentation.itemById.get(line.menu_item_id)?.price_unit != null;
  const hasWeighed = lines.some(weighed);
  const awaitsKitchenPrice = (line: Line) =>
    presentation.itemById
      .get(line.menu_item_id)
      ?.addon_groups?.some((group) => group.kitchen_price) ?? false;
  const hasKitchenPrice = lines.some(awaitsKitchenPrice);
  const total = lines.reduce((sum, line) => {
    const item = presentation.itemById.get(line.menu_item_id);
    if (!item) return NaN;
    if (item.price_unit || awaitsKitchenPrice(line)) return sum;
    const options = item.addon_groups?.flatMap((group) => group.options) ?? [];
    return (
      sum +
      line.quantity *
        (item.price_satang +
          (line.addons ?? []).reduce(
            (extra, addon) =>
              extra +
              addon.quantity *
                (options.find((option) => option.id === addon.id)?.price_satang ?? 0),
            0,
          ))
    );
  }, 0);
  const sentTotal = sent
    .flatMap((order) =>
      order.status === 'cancelled' || order.status === 'rejected' ? [] : order.items,
    )
    .filter((item) => item.status !== 'cancelled' && Number.isSafeInteger(item.total_satang))
    .reduce((sum, item) => sum + (item.total_satang as number), 0);
  const hasSent = sent.some((order) => order.items.length > 0);
  const lineInfo = (line: Line) => {
    const item = presentation.itemById.get(line.menu_item_id);
    const product =
      presentation.products.find((candidate) =>
        candidate.variants?.some((variant) => variant.id === line.menu_item_id),
      ) ??
      presentation.products.find(
        (candidate) => presentation.orderItemIds.get(candidate.id) === line.menu_item_id,
      );
    const variant = product?.variants?.find((candidate) => candidate.id === line.menu_item_id);
    if (!product)
      return { product, variant, name: item?.name ?? 'รายการที่รอยืนยัน', note: line.note ?? '' };
    const all = product.addon_groups?.flatMap((group) => group.addons ?? []) ?? [];
    const addons = (line.addons ?? []).flatMap((selected) => {
      const addon = all.find((candidate) => candidate.id === selected.id);
      return addon ? [{ name: addon.name, quantity: selected.quantity }] : [];
    });
    const shown = kdsItemLine({
      product_name: product.name,
      variant_selection: variant,
      addons,
      special_instructions: line.note,
    });
    return { product, variant, name: shown.name, note: shown.instructions };
  };
  const limitError = () => toast.error('จำนวนรายการหรือตัวเลือกเกินขีดจำกัด กรุณาลดจำนวนแล้วลองใหม่');
  const weighedLimit = (items: Line[]) => {
    if (!items.some((item) => weighed(item) && item.quantity > 1)) return false;
    toast.error('เมนูตามน้ำหนักสั่งได้ครั้งละ 1 ที่ ร้านจะชั่งน้ำหนักจริงก่อนคิดราคา');
    return true;
  };
  const changeQty = (key: string, delta: number) => {
    const line = cart.find((item) => lineKey(item) === key);
    if (!line) return;
    const quantity = line.quantity + delta;
    if (quantity > 50 || count + delta > 100) return limitError();
    if (weighedLimit([{ ...line, quantity }])) return;
    setCart(
      quantity < 1
        ? cart.filter((item) => lineKey(item) !== key)
        : cart.map((item) => (lineKey(item) === key ? { ...item, quantity } : item)),
    );
  };
  const openEdit = (line: Line) => {
    const { product, variant } = lineInfo(line);
    if (!product) return;
    const all = product.addon_groups?.flatMap((group) => group.addons ?? []) ?? [];
    const addons = (line.addons ?? []).flatMap((selected) => {
      const addon = all.find((candidate) => candidate.id === selected.id);
      return addon ? [{ ...addon, quantity: selected.quantity }] : [];
    });
    setOpen(false);
    setEditing({ key: lineKey(line), product, line, variant, addons });
  };
  const toLine = (
    product: Product,
    quantity: number,
    addons: Addon[],
    note: string,
    variant?: ProductVariant | null,
  ): Line => ({
    menu_item_id: variant?.id ?? presentation.orderItemIds.get(product.id)!,
    quantity,
    ...(note && { note: Array.from(note).slice(0, 160).join('') }),
    ...(addons.length > 0 && {
      addons: addons.map((addon) => ({ id: addon.id, quantity: addon.quantity ?? 1 })),
    }),
  });
  const quantities = new Map<string, number>();
  for (const product of presentation.products) {
    const ids = new Set([product.id, ...(product.variants?.map((variant) => variant.id) ?? [])]);
    // POS presentation IDs differ from Cloud IDs for products without variants.
    const cloudId = presentation.orderItemIds.get(product.id);
    if (cloudId) ids.add(cloudId);
    quantities.set(
      product.id,
      lines
        .filter((line) => ids.has(line.menu_item_id))
        .reduce((sum, line) => sum + line.quantity, 0),
    );
  }

  function add(input: Line) {
    if (pending || flight.current || expired) return;
    const picked = pendingSuggestion.current;
    pendingSuggestion.current = null;
    const fromSuggestion = Boolean(picked && lineInfo(input).product?.id === picked.productId);
    const line = fromSuggestion && picked ? { ...input, recommendation_id: picked.id } : input;
    const key = lineKey(line);
    const index = cart.findIndex((item) => lineKey(item) === key);
    const quantity = (cart[index]?.quantity ?? 0) + line.quantity;
    if (
      !Number.isInteger(quantity) ||
      quantity > 50 ||
      count + line.quantity > 100 ||
      (index < 0 && cart.length >= 30) ||
      (line.addons?.length ?? 0) > 20 ||
      line.addons?.some(
        (addon) => !Number.isInteger(addon.quantity) || addon.quantity < 1 || addon.quantity > 10,
      )
    ) {
      limitError();
      return;
    }
    if (weighedLimit([{ ...line, quantity }])) return;
    setStatus('');
    const nextCart =
      index < 0
        ? [...cart, line]
        : cart.map((item, i) => (i === index ? { ...line, quantity } : item));
    setCart(nextCart);
    if (
      !fromSuggestion &&
      suggestionsFor(nextCart).length > 0 &&
      mayShowPopup(smartMeta, smartSession)
    ) {
      recordPopup(smartSession);
      setSuggestionSheet(true);
    }
  }

  function suggestionsFor(items: Line[]) {
    return suggestFor({
      meta: smartMeta,
      products: presentation.products,
      cart: items.flatMap((line) => {
        const info = lineInfo(line);
        return info.product
          ? [{ productId: info.product.id, addonIds: line.addons?.map((addon) => addon.id) }]
          : [];
      }),
      channel: 'qr',
      sessionKey: smartSession,
      dismissed: dismissedSuggestions,
    });
  }
  const suggestions = suggestionsFor(cart);
  const suggestionId = (suggestion: Suggestion) => {
    const key = suggestion.recommendation.key;
    let id = suggestionIdMap.current.get(key);
    if (!id) {
      id = newRecommendationId();
      suggestionIdMap.current.set(key, id);
    }
    return id;
  };
  const pickSuggestion = (suggestion: Suggestion) => {
    const id = suggestionId(suggestion);
    smartEvents().push({ kind: 'accepted', ...eventFields(suggestion, id) });
    setSuggestionSheet(false);
    pendingSuggestion.current = { productId: suggestion.product.id, id };
    if (productNeedsCustomizer(suggestion.product)) {
      setCustomize({ product: suggestion.product, quantity: 1 });
    } else {
      add({ menu_item_id: presentation.orderItemIds.get(suggestion.product.id)!, quantity: 1 });
    }
  };
  const dismissSuggestion = (suggestion: Suggestion) => {
    smartEvents().push({ kind: 'dismissed', ...eventFields(suggestion, suggestionId(suggestion)) });
    setDismissedSuggestions((keys) => [...keys, suggestion.recommendation.key]);
  };
  const showSuggestion = (suggestion: Suggestion) =>
    smartEvents().push(
      { kind: 'impression', ...eventFields(suggestion, suggestionId(suggestion)) },
      suggestion.recommendation.key,
    );

  async function send() {
    const current = context.current;
    if (!current || flight.current || expired || !lines.length) return;
    if (orderBlock && !pending) return;
    if (billAwaitingPayment && !pending) {
      toast.error(t('tableAwaitingPaymentLocked'));
      return;
    }
    let attempt = pending;
    if (!attempt) {
      const note = orderNote.trim();
      attempt = {
        key: crypto.randomUUID(),
        body: {
          menu_locale: language,
          menu_revision: current.revision,
          ...(note && { note }),
          items: cart,
        },
      };
      try {
        sessionStorage.setItem(current.storageKey, JSON.stringify(attempt));
      } catch {
        setStatus('เบราว์เซอร์บันทึกรายการชั่วคราวไม่ได้ กรุณาสั่งกับพนักงาน');
        return;
      }
      setPending(attempt);
    }
    flight.current = true;
    setSending(true);
    try {
      const response = await request('/api/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${current.token}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': attempt.key,
        },
        body: JSON.stringify(attempt.body),
      });
      const result = await response.json();
      if (context.current !== current) return;
      if (
        (response.status === 409 ||
          (response.status === 503 && result.code === 'POS_UNAVAILABLE')) &&
        (result.code === 'OUTSIDE_BUSINESS_HOURS' ||
          result.code === 'STORE_ORDERING_CLOSED' ||
          result.code === 'POS_UNAVAILABLE')
      ) {
        sessionStorage.removeItem(current.storageKey);
        setCart(attempt.body.items);
        setOrderNote(attempt.body.note ?? '');
        setPending(undefined);
        setOrderBlock(result.code);
        setStatus('');
        return;
      }
      if (response.status === 409 && result.code === 'bill_awaiting_payment') {
        sessionStorage.removeItem(current.storageKey);
        setCart(attempt.body.items);
        setOrderNote(attempt.body.note ?? '');
        setPending(undefined);
        setBillAwaitingPayment(true);
        setStatus('');
        return;
      }
      if (
        (response.status === 409 && result.error === 'menu revision changed') ||
        (response.status === 400 &&
          ['invalid menu item', 'ask staff for price', 'invalid menu options'].includes(
            result.error,
          ))
      ) {
        sessionStorage.removeItem(current.storageKey);
        setPending(undefined);
        setCart([]);
        setOrderNote('');
        await load();
        setStatus('เมนูหรือตัวเลือกเปลี่ยน กรุณาเลือกใหม่ก่อนส่งออเดอร์');
        return;
      }
      if (response.status === 401 || response.status === 409) {
        setExpired(true);
        setStatus('ตรวจผลรายการนี้ไม่ได้ กรุณาให้พนักงานตรวจสอบก่อนสั่งใหม่');
        return;
      }
      if (!response.ok || !uuid.test(result.order_id ?? '')) throw new Error();
      sessionStorage.removeItem(current.storageKey);
      setPending(undefined);
      const emptied: Line[] = [];
      setCart(emptied);
      setSentCart({ cart: emptied, orderId: result.order_id });
      setOrderNote('');
      setStatus('');
      void refreshSent();
    } catch {
      setStatus('ยังไม่ทราบผลการส่ง กรุณากดส่งรายการเดิมอีกครั้งจากแท็บนี้');
    } finally {
      flight.current = false;
      setSending(false);
    }
  }

  const quickFilters = buildMenuQuickFilters({
    categories: presentation.categories,
    products: presentation.products,
    rankedIds: snapshot ? snapshot.popular : null,
    hasTag: (product, tag) => Boolean(product.tags?.includes(tag)),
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
  });
  const disabled = Boolean(pending) || expired || sending || billAwaitingPayment || billRequested;
  const requestBill = async (): Promise<GuestBillRequestFailure | null> => {
    const current = context.current;
    if (!current) return 'failed';
    try {
      const response = await request('/api/v1/table-session/bill-request', {
        method: 'POST',
        headers: { Authorization: `Bearer ${current.token}`, 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        return body?.code === 'no_open_order' ? 'nothing_to_bill' : 'failed';
      }
      setGuestOrder((order) =>
        order ? { ...order, bill_requested_at: new Date().toISOString() } : order,
      );
      void refreshSent();
      return null;
    } catch {
      return 'failed';
    }
  };
  const guestImageOf = (item: Pick<GuestOrderItem, 'product_id' | 'product_name'>) => {
    const id =
      (item.product_id && presentation.images.has(item.product_id) && item.product_id) ||
      presentation.products.find((product) => product.name === item.product_name)?.id;
    const file = id ? presentation.images.get(id) : undefined;
    return file && menuImageFile.test(file) ? assetUrl(file) : null;
  };
  const sentProductName = (item: { name: string; has_variant?: boolean }) => {
    const split = item.has_variant ? item.name.indexOf(' – ') : -1;
    return split > 0 ? item.name.slice(0, split) : item.name;
  };
  const timeFormat = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'th-TH', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Bangkok',
  });
  const staffUrl = snapshot?.staffUrl ? staffAreaUrl(snapshot.staffUrl) : null;
  return (
    <div className="flex h-dvh flex-col overflow-hidden">
      <ServerAppHeader
        logoUrl={branding.logo ?? null}
        coverUrl={branding.cover ?? assetUrl('./server-app-cover.jpg')}
        tableText={t('tableLabel', { name: tableName || '—' })}
        customerName={<span data-testid="server-app-guest-name">{t('guestLabel')}</span>}
        language={language}
        onLanguage={onLanguage}
        onStaffLogin={() => {
          if (staffUrl) location.assign(staffUrl);
        }}
        staffLoginLabel={t('staffButton')}
        onHistory={() => setHistoryOpen(true)}
        historyDisabled={!ready || expired}
        dark={dark}
        onDark={() => {
          writeStored(DARK_KEY, dark ? '0' : '1');
          setDark(!dark);
        }}
        staffButton={
          <button
            type="button"
            onClick={() => setQrOpen(true)}
            disabled={!tableLink()}
            aria-label={t('showQr')}
            data-testid="server-app-table-qr-button"
            className={`${HEADER_WHITE_ACTION} min-w-0 max-w-[8rem] shrink! sm:max-w-[11rem]`}
          >
            <QrCode size={17} aria-hidden="true" className="shrink-0 text-brand" />
            <span className="truncate">{t('showQr')}</span>
          </button>
        }
      />
      {qrOpen && tableLink() && (
        <TableQrDialog
          link={tableLink()!}
          title={t('tableLabel', { name: tableName || '—' })}
          onClose={() => setQrOpen(false)}
        />
      )}
      <main className="mx-auto flex min-h-0 w-full max-w-5xl flex-1 flex-col bg-background px-3 text-foreground">
        {(status || orderBlockMessage) && (
          <p
            className="my-2 rounded-lg bg-muted px-3 py-2 text-center text-sm break-all"
            role="status"
          >
            {status || orderBlockMessage}
          </p>
        )}
        {(billAwaitingPayment || billRequested) && (
          <p
            role="alert"
            data-testid="cloud-bill-lock"
            className="my-2 rounded-lg bg-amber-100 px-3 py-2 text-sm text-amber-950"
          >
            {billRequested ? t('guestBillLockedNotice') : t('tableAwaitingPaymentLocked')}
          </p>
        )}
        <GuestOrderHistory
          open={historyOpen}
          onClose={() => setHistoryOpen(false)}
          order={guestOrder}
          loading={!guestOrderLoaded}
          asOf={asOf}
          tableName={tableName || null}
          onRequestBill={requestBill}
          formatPrice={(amount) => money.format(amount)}
          formatTime={(iso) => timeFormat.format(new Date(iso))}
          imageOf={guestImageOf}
        />
        {canReload && (
          <Button className="self-start" variant="outline" onClick={() => void load()}>
            ลองใหม่
          </Button>
        )}
        {ready && (
          <div className="flex min-h-0 flex-1 flex-col">
            <ProductGrid
              categories={presentation.categories}
              products={presentation.products}
              selectedCategory={category}
              setSelectedCategory={setCategory}
              search={search}
              setSearch={setSearch}
              currency="THB"
              showImages
              imageOf={(product) => {
                const file = presentation.images.get(product.id);
                return file && menuImageFile.test(file) ? assetUrl(file) : undefined;
              }}
              gridClassName="grid-cols-2"
              formatPrice={(amount) => money.format(amount)}
              quickFilters={quickFilters}
              cartQuantities={quantities}
              searchPlaceholder={t('searchMenu')}
              flat
              flingScale={scrollPercent / 100}
              bestseller={
                bestsellerBadge && {
                  style: bestsellerBadge.style,
                  label: bestsellerLabel(bestsellerBadge, language),
                }
              }
              smartBadges={smartBadgesGrid(smartMeta, language)}
              scrollSpy
              openKitchenRequestFromHeading
              disabled={disabled}
              onProductClick={(product, quantity) => {
                if (productNeedsCustomizer(product)) setCustomize({ product, quantity });
                else add({ menu_item_id: presentation.orderItemIds.get(product.id)!, quantity });
              }}
              onScannedVariant={(product, variant, quantity) =>
                setCustomize({ product, variant, quantity })
              }
              onScaledProduct={() => {}}
            />
            {suggestionSheet && !disabled && suggestions.length > 0 && (
              <SuggestionStrip
                variant="sheet"
                suggestions={suggestions}
                formatPrice={(amount) => money.format(amount)}
                imageFor={(suggestion) => {
                  const file = presentation.images.get(suggestion.product.id);
                  return file && menuImageFile.test(file) ? assetUrl(file) : undefined;
                }}
                onShown={showSuggestion}
                onPick={pickSuggestion}
                onDismiss={(suggestion) => {
                  dismissSuggestion(suggestion);
                  setSuggestionSheet(false);
                }}
                onClose={() => setSuggestionSheet(false)}
              />
            )}
          </div>
        )}
        {((ready && !expired) || pending) && (
          <Drawer open={open} onOpenChange={setOpen}>
            <DrawerTrigger asChild>
              <button
                type="button"
                aria-label={t('currentTicket')}
                className="fixed bottom-5 end-5 z-40 flex size-14 items-center justify-center rounded-full bg-brand text-white shadow-lg hover:bg-brand-hover"
              >
                <ShoppingCart size={22} />
                {count > 0 && (
                  <span className="absolute -top-0.5 -end-0.5 flex size-5 items-center justify-center rounded-full bg-red-500 text-xs font-bold">
                    {count}
                  </span>
                )}
              </button>
            </DrawerTrigger>
            <DrawerContent className="max-h-[90vh] text-foreground">
              <div className="max-h-[85vh] overflow-y-auto px-3">
                <DrawerTitle className="py-3 text-sm font-semibold">
                  {t('currentTicket')}
                </DrawerTitle>
                {billAwaitingPayment && (
                  <p
                    role="alert"
                    className="mb-2 rounded-lg bg-amber-100 p-2 text-sm text-amber-950"
                  >
                    {t('tableAwaitingPaymentLocked')}
                  </p>
                )}
                {(status || orderBlockMessage) && (
                  <p role="status" className="mb-2 rounded-lg bg-muted p-2 text-center text-sm">
                    {status || orderBlockMessage}
                  </p>
                )}
                <div className="border-t border-border pt-3">
                  <p className="mb-2 text-xs font-semibold uppercase text-muted-foreground">
                    {t('newItems')}
                  </p>
                  {lines.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setOpen(false)}
                      className="w-full rounded-lg py-6 text-center text-sm text-muted-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-brand"
                    >
                      {t('emptyDraft')}
                    </button>
                  ) : (
                    <div className="space-y-3">
                      {lines.map((line) => {
                        const key = lineKey(line);
                        const info = lineInfo(line);
                        return (
                          <div key={key} className="rounded-lg border border-border p-2">
                            <div className="flex items-start justify-between gap-2">
                              <ItemThumb
                                item={{ product_name: info.name }}
                                src={guestImageOf({
                                  product_id: info.product?.id ?? '',
                                  product_name: info.product?.name ?? info.name,
                                })}
                                cancelled={false}
                              />
                              <div className="min-w-0 flex-1">
                                <span className="block truncate text-sm font-medium">
                                  {info.name}
                                </span>
                                {info.note && (
                                  <p className="mt-0.5 truncate text-xs italic text-muted-foreground">
                                    {info.note}
                                  </p>
                                )}
                                {weighed(line) && (
                                  <p className="mt-0.5 text-xs text-muted-foreground">
                                    {tPos('bahtPerUnit', {
                                      price: plainAmount.format(
                                        (presentation.itemById.get(line.menu_item_id)
                                          ?.price_satang ?? 0) / 100,
                                      ),
                                      unit: 'kg',
                                    })}{' '}
                                    · คิดตามน้ำหนักจริง
                                  </p>
                                )}
                                {awaitsKitchenPrice(line) && (
                                  <p className="mt-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                                    {tPos('awaitingKitchenPrice')}
                                  </p>
                                )}
                              </div>
                              <button
                                type="button"
                                disabled={disabled}
                                aria-label={tCommon('removeItem')}
                                onClick={() =>
                                  setCart(cart.filter((item) => lineKey(item) !== key))
                                }
                                className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-red-500 disabled:opacity-50"
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-2">
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={disabled}
                                  aria-label="-1"
                                  onClick={() => changeQty(key, -1)}
                                  className="rounded-md border border-border bg-card p-1 disabled:opacity-50"
                                >
                                  <Minus size={14} />
                                </button>
                                <span className="w-6 text-center text-sm font-semibold">
                                  <Ltr>{line.quantity}</Ltr>
                                </span>
                                <button
                                  type="button"
                                  disabled={disabled}
                                  aria-label="+1"
                                  onClick={() => changeQty(key, 1)}
                                  className="rounded-md border border-border bg-card p-1 disabled:opacity-50"
                                >
                                  <Plus size={14} />
                                </button>
                              </div>
                              <button
                                type="button"
                                disabled={disabled || !info.product}
                                onClick={() => openEdit(line)}
                                className="flex items-center gap-1 rounded-full bg-amber-100 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-200 disabled:opacity-50 dark:bg-amber-950/40 dark:text-amber-300 dark:hover:bg-amber-950/60"
                              >
                                <SquarePen size={12} />
                                {tCommon('edit')}
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {lines.length > 0 && (
                  <div className="mt-3">
                    <textarea
                      value={pending ? (pending.body.note ?? '') : orderNote}
                      disabled={disabled}
                      onChange={(event) => setOrderNote(event.target.value)}
                      placeholder={tPos('orderNotesPlaceholder')}
                      rows={2}
                      maxLength={200}
                      className="w-full resize-none rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none disabled:opacity-50"
                    />
                    <p className="mt-0.5 text-end text-xs text-muted-foreground">
                      <Ltr>{(pending ? (pending.body.note ?? '') : orderNote).length}/200</Ltr>
                    </p>
                  </div>
                )}

                {sent.some((order) => order.items.length > 0) && (
                  <div className="mt-4 border-t border-border pt-3">
                    <p className="mb-2 flex flex-wrap items-center gap-2 text-xs font-semibold uppercase text-muted-foreground">
                      <span>{t('orderHistory')}</span>
                      {[
                        ...new Set(
                          sent.flatMap((order) =>
                            order.pos_order_number ? [order.pos_order_number] : [],
                          ),
                        ),
                      ].map((number) => (
                        <Ltr
                          key={number}
                          as="span"
                          className="rounded bg-muted px-1.5 py-0.5 font-mono normal-case text-foreground"
                        >
                          #{number}
                        </Ltr>
                      ))}
                    </p>
                    <ul className="divide-y divide-border">
                      {sent
                        .flatMap((order) =>
                          order.items.map((item, index) => ({
                            order,
                            item,
                            key: `${order.id}:${index}`,
                          })),
                        )
                        .map(({ order, item, key }) => {
                          const line = cloudSentItemLine(item);
                          return (
                            <li key={key} className="flex items-start gap-3 py-3">
                              <ItemThumb
                                item={{ product_name: line.name }}
                                src={guestImageOf({
                                  product_id: '',
                                  product_name: sentProductName(item),
                                })}
                                cancelled={false}
                              />
                              <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium">{line.name}</p>
                                {line.instructions && (
                                  <p className="text-xs italic text-muted-foreground">
                                    {line.instructions}
                                  </p>
                                )}
                                <p className="text-xs text-muted-foreground">
                                  <Ltr>x {item.quantity}</Ltr>
                                </p>
                              </div>
                              <ItemStatusBadge
                                status={cloudGuestItemStatus(order.status, item.status)}
                              />
                            </li>
                          );
                        })}
                    </ul>
                  </div>
                )}

                <div className="sticky bottom-0 z-10 -mx-3 mt-4 bg-background px-3 pb-3">
                  {hasSent && (
                    <div className="flex items-center justify-between border-t border-border pt-3">
                      <span className="text-sm text-muted-foreground">{t('sentTotal')}</span>
                      <span className="text-lg font-bold" data-testid="cloud-sent-total">
                        <Ltr>{money.format(sentTotal / 100)}</Ltr>
                      </span>
                    </div>
                  )}
                  {(lines.length > 0 || !hasSent) && (
                    <div className="flex items-center justify-between border-t border-border pt-3">
                      <span className="text-sm text-muted-foreground">{t('draftTotal')}</span>
                      <span className="text-lg font-bold">
                        <Ltr>{Number.isFinite(total) ? money.format(total / 100) : '-'}</Ltr>
                      </span>
                    </div>
                  )}
                  {hasWeighed && (
                    <p className="mt-1 text-end text-xs text-muted-foreground">
                      ยังไม่รวมเมนูตามน้ำหนัก ร้านจะแจ้งราคาหลังชั่ง
                    </p>
                  )}
                  {hasKitchenPrice && (
                    <p className="mt-1 text-end text-xs text-muted-foreground">
                      {t('cloudKitchenPriceExcluded')}
                    </p>
                  )}
                  {sentCart?.cart === cart && !pending ? (
                    <div
                      role="status"
                      data-testid="cloud-order-sent"
                      className="mt-3 flex h-12 w-full items-center justify-center rounded-lg bg-muted font-semibold text-foreground"
                    >
                      {submittedItemStatuses.size > 1 ? (
                        <span className="text-center text-sm">{t('statusCloudMixed')}</span>
                      ) : (
                        <ItemStatusBadge
                          status={cloudGuestItemStatus(submittedOrder?.status ?? 'created')}
                        />
                      )}
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void send()}
                      disabled={
                        !count ||
                        sending ||
                        expired ||
                        ((billAwaitingPayment || Boolean(orderBlock)) && !pending)
                      }
                      className="mt-3 flex h-12 w-full items-center justify-center gap-2 rounded-lg bg-brand font-semibold text-white disabled:opacity-50"
                    >
                      <Send size={17} />
                      {sending
                        ? t('sending')
                        : pending
                          ? 'ตรวจผลโดยส่งรายการเดิมอีกครั้ง'
                          : sent.length
                            ? t('addToOrder')
                            : t('sendToKitchen')}
                    </button>
                  )}
                </div>
              </div>
            </DrawerContent>
          </Drawer>
        )}
        {customize && (
          <AddonModal
            product={customize.product}
            initialQuantity={customize.quantity}
            initialVariant={customize.variant}
            currency="THB"
            country="TH"
            onClose={() => setCustomize(undefined)}
            onAdd={(product, quantity, addons, note, variant) =>
              add(toLine(product, quantity, addons, note, variant))
            }
          />
        )}
        {editing && (
          <AddonModal
            product={editing.product}
            mode="edit"
            initialQuantity={editing.line.quantity}
            initialAddons={editing.addons}
            initialInstructions={editing.line.note ?? ''}
            initialVariant={editing.variant}
            currency="THB"
            country="TH"
            onClose={() => {
              setEditing(undefined);
              setOpen(true);
            }}
            onAdd={(product, quantity, addons, note, variant) => {
              if (pending || flight.current || expired) return;
              const next = toLine(product, quantity, addons, note, variant);
              const rest = cart.filter((item) => lineKey(item) !== editing.key);
              const merge = rest.findIndex((item) => lineKey(item) === lineKey(next));
              const updated =
                merge < 0
                  ? [...rest, next]
                  : rest.map((item, index) =>
                      index === merge ? { ...next, quantity: item.quantity + next.quantity } : item,
                    );
              if (
                updated.some((item) => item.quantity > 50) ||
                updated.reduce((sum, item) => sum + item.quantity, 0) > 100
              ) {
                limitError();
                return;
              }
              if (weighedLimit(updated)) return;
              setCart(updated);
            }}
          />
        )}
      </main>
    </div>
  );
}

function App() {
  const [language, setLanguage] = useState<Language>(() => {
    const saved = readStored(LANGUAGE_KEY);
    return isLanguage(saved) ? saved : 'th';
  });
  const [english, setEnglish] = useState<Record<string, unknown>>();
  useEffect(() => {
    if (language !== 'en' || english) return;
    void LANGUAGES.en
      .load()
      .then((loaded) => setEnglish(loaded.default))
      .catch(() => {});
  }, [language, english]);
  const shown = language === 'en' && english ? 'en' : 'th';
  return (
    <IntlProvider
      locale={LANGUAGES[shown].locale}
      messages={shown === 'en' ? english! : messages}
      timeZone="Asia/Bangkok"
    >
      <Ordering
        language={language}
        onLanguage={(next) => {
          writeStored(LANGUAGE_KEY, next);
          setLanguage(next);
        }}
      />
      <Toaster containerStyle={{ zIndex: 2147483647 }} />
    </IntlProvider>
  );
}

blockLongPressMenu();
lockPageZoom();

createRoot(document.getElementById('root')!, {
  onUncaughtError: () => window.dispatchEvent(new Event('flo-menu-render-error')),
}).render(<App />);

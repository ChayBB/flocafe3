import express, { type Request, type Response, type Router } from 'express';
import expressRateLimit from 'express-rate-limit';
import { createHash } from 'node:crypto';
import { getDatabase, getSettingValue, isGuestQrOrderingEnabled } from '../db';
import {
  GUEST_USER_ID,
  guestOpenOrderId,
  guestTableOrder,
  sanitizeGuestOrderItems,
  sanitizeGuestOrderNote,
  tableAwaitingBillPayment,
} from './guest-order';
import {
  addGuestDevice,
  currentGuestTableSession,
  findGuestDevice,
  openGuestTableSession,
} from './guest-table-session';
import { ensureGuestUser } from './guest-order-placement';
import { submitGuestTableOrder } from './guest-order-submit';
import {
  SERVER_APP_API_RATE_LIMIT_DEFAULT,
  SERVER_APP_API_RATE_LIMIT_KEY,
  resolveServerAppApiRateLimit,
} from './server-app-rate-limit';
import { buildCloudCatalog } from '../services/qr-cloud/catalog';
import { readStoreBrandingImages } from '../services/qr-cloud/branding';
import { queueLocalOrder, readCloudMenuIds } from '../services/qr-cloud/local-order-sync';
import { readCloudBestsellers } from '../services/qr-cloud/bestsellers';
import { readCloudSmartMenu } from '../services/qr-cloud/smart-menu';
import type { ConnectorBestsellersBody } from '../services/qr-cloud/client';
import { readConfig, guestOrdersSkipStaff } from '../services/qr-cloud/config';
import { openInbox } from '../services/qr-cloud/inbox';
import { requestOrderBill } from '../services/orders';
import { guestOrderAccess } from '../services/guest-order-access';
import { notifyOrderUpdated } from '../services/kds';

const UUID = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
const TABLE_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const ORDER_KEY = /^[A-Za-z0-9_-]{8,80}$/;
const TABLE_TOKEN_BYTES = 32;
const CATALOG_TTL_MS = 5_000;
const IMAGE_TYPES: Record<string, string> = {
  webp: 'image/webp',
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
};
/** Keys the Cloud stores; others still order locally, just without the Cloud copy. */
const CLOUD_CLIENT_KEY = /^[A-Za-z0-9_-]{8,80}$/;
const IMAGE_NAME = /^[a-f0-9]{64}\.(webp|png|jpeg|gif)$/;

type CatalogItem = ReturnType<typeof buildCloudCatalog>['items'][number];
type AddonGroup = NonNullable<CatalogItem['addon_groups']>[number];
interface LocalMenu {
  revision: string;
  items: (CatalogItem & { id: string })[];
  byId: Map<string, CatalogItem & { id: string }>;
  images: Map<string, Buffer>;
  branding: { logo: string | null; cover: string | null } | null;
  brandingImages: Map<string, Buffer>;
  bestsellerBadge: ConnectorBestsellersBody['badge'];
  ranks: Map<string, number>;
  smartMenu: Record<string, unknown> | null;
  badges: Map<string, string>;
}

/** A stable UUID-shaped id, so the Cloud page's validation accepts what the POS serves. */
function stableUuid(namespace: string, value: string): string {
  const hex = createHash('sha256').update(`${namespace}\0${value}`).digest('hex');
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export const localMenuItemId = (externalId: string) => stableUuid('flocafe-local-menu', externalId);
export const localOrderId = (orderNumber: string) => stableUuid('flocafe-local-order', orderNumber);

let cachedMenu: { at: number; menu: LocalMenu } | null = null;

function localMenu(): LocalMenu {
  if (cachedMenu && Date.now() - cachedMenu.at < CATALOG_TTL_MS) return cachedMenu.menu;
  const catalog = buildCloudCatalog();
  // Same ids and revision as the Cloud while its menu matches, so a phone that switches between
  // shop Wi-Fi and 4G resends the same order body and its key dedupes it on either side.
  const cloud = readCloudMenuIds();
  const mirrored =
    cloud?.revisionHash === catalog.fingerprint &&
    catalog.items.every((item) => cloud.ids.has(item.external_id));
  const items = catalog.items.map((item) => ({
    ...item,
    id: mirrored ? cloud.ids.get(item.external_id)! : localMenuItemId(item.external_id),
  }));
  const { logo, cover } = readStoreBrandingImages();
  const bestsellers = readCloudBestsellers();
  const smart = readCloudSmartMenu();
  const menu = {
    revision: mirrored
      ? cloud.revision
      : stableUuid('flocafe-local-menu-revision', catalog.fingerprint),
    items,
    byId: new Map(items.map((item) => [item.id, item])),
    images: catalog.images,
    branding: logo || cover ? { logo: logo?.name ?? null, cover: cover?.name ?? null } : null,
    brandingImages: new Map(
      [logo, cover].filter((image) => image !== null).map((image) => [image.name, image.bytes]),
    ),
    bestsellerBadge: bestsellers.badge,
    ranks: new Map(bestsellers.items.map((item) => [item.pos_product_id, item.rank])),
    smartMenu: smart.meta,
    badges: new Map(smart.badges.map((item) => [item.pos_product_id, item.badge])),
  };
  cachedMenu = { at: Date.now(), menu };
  return menu;
}

/** Forgets the cached menu; tests and catalog changes read the POS again on the next request. */
export function resetLocalMenuCache(): void {
  cachedMenu = null;
}

function noStore(res: Response) {
  res.setHeader('Cache-Control', 'no-store');
  return res;
}

function fail(res: Response, status: number, error: string, code?: string) {
  return noStore(res)
    .status(status)
    .json({ error, ...(code ? { code } : {}) });
}

/** Store closed or paused for guest orders; placement refuses them anyway (STORE_ORDERING_CLOSED). */
function guestOrderingClosed(): boolean {
  const access = guestOrderAccess();
  return access !== null && access.state !== 'OPEN';
}

function activeTable(tableId: string) {
  return getDatabase()
    .prepare('SELECT id, number FROM tables WHERE id = ? AND is_active = 1')
    .get(tableId) as { id: string; number: string } | undefined;
}

/** The POS table a Cloud sticker key belongs to, from the links the connector saved for this Cloud. */
export function tableForStickerKey(tableKey: unknown): { id: string; number: string } | null {
  if (typeof tableKey !== 'string' || !UUID.test(tableKey)) return null;
  const rows = openInbox()
    .prepare('SELECT pos_table_id, url FROM table_qr_links WHERE cloud_url = ?')
    .all(readConfig().cloudUrl) as { pos_table_id: string; url: string }[];
  const wanted = tableKey.toLowerCase();
  for (const row of rows) {
    const hash = URL.parse(row.url)?.hash ?? '';
    if (new URLSearchParams(hash.slice(1)).get('table')?.toLowerCase() === wanted) {
      return activeTable(row.pos_table_id) ?? null;
    }
  }
  return null;
}

function bearer(req: Request): string | null {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  return scheme === 'Bearer' && token && TABLE_TOKEN.test(token) ? token : null;
}

/** The joined phone behind a table token, while its session is the table's open one. */
function guestFromToken(req: Request) {
  const token = bearer(req);
  if (!token) return null;
  const db = getDatabase();
  const owner = db
    .prepare(
      `SELECT s.table_id FROM guest_session_devices d
         JOIN guest_table_sessions s ON s.id = d.session_id
        WHERE d.token_hash = ?`,
    )
    .get(createHash('sha256').update(token).digest('hex')) as { table_id: string } | undefined;
  if (!owner) return null;
  const table = activeTable(owner.table_id);
  const found = table && findGuestDevice(db, table.id, token);
  return table && found ? { table, found } : null;
}

function resolveAddons(groups: AddonGroup[], selections: { id: string; quantity: number }[]) {
  const requested = new Map(selections.map(({ id, quantity }) => [id, quantity]));
  if (requested.size !== selections.length) return null;
  const resolved: { id: string; quantity: number }[] = [];
  for (const group of groups) {
    let count = 0;
    for (const option of group.options as { id: string }[]) {
      const quantity = requested.get(option.id);
      if (quantity === undefined) continue;
      if (!group.multiple && quantity > 1) return null;
      count += quantity;
      resolved.push({ id: option.id, quantity });
      requested.delete(option.id);
    }
    if (count < group.min || (group.max !== null && count > group.max)) return null;
  }
  return requested.size ? null : resolved;
}

const isInt = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const optionalText = (value: unknown, max: number) =>
  value === undefined || (typeof value === 'string' && value.length <= max);

type OrderLines =
  | { ok: true; items: unknown[]; totalSatang: number }
  | { ok: false; status: number; error: string };

/** Cloud order lines as POS order lines; prices stay the POS's own. */
function orderLines(menu: LocalMenu, body: Record<string, unknown>): OrderLines {
  const lines = body.items;
  if (
    !Array.isArray(lines) ||
    lines.length < 1 ||
    lines.length > 30 ||
    !optionalText(body.note, 200) ||
    !optionalText(body.menu_revision, 36) ||
    !optionalText(body.menu_locale, 35)
  ) {
    return { ok: false, status: 400, error: 'invalid order' };
  }
  if (body.menu_revision !== undefined && body.menu_revision !== menu.revision) {
    return { ok: false, status: 409, error: 'menu revision changed' };
  }
  const items: unknown[] = [];
  const combinations = new Set<string>();
  let quantity = 0;
  let totalSatang = 0;
  for (const raw of lines) {
    const line = (raw ?? {}) as Record<string, unknown>;
    const addons = line.addons ?? [];
    if (
      typeof line.menu_item_id !== 'string' ||
      !isInt(line.quantity, 1, 50) ||
      !optionalText(line.note, 160) ||
      !Array.isArray(addons) ||
      addons.length > 20 ||
      !addons.every(
        (addon) =>
          addon &&
          typeof addon.id === 'string' &&
          addon.id.length >= 1 &&
          addon.id.length <= 128 &&
          isInt(addon.quantity, 1, 10),
      )
    ) {
      return { ok: false, status: 400, error: 'invalid order' };
    }
    const item = menu.byId.get(line.menu_item_id);
    const groups = item?.addon_groups ?? [];
    const kitchenPrice = groups.some((group) => 'kitchen_price' in group && group.kitchen_price);
    if (!item || menu.badges.get(item.pos_product_id) === 'sold_out') {
      return { ok: false, status: 400, error: 'invalid menu item' };
    }
    if (item.price_unit && line.quantity !== 1) {
      return { ok: false, status: 400, error: 'weighed items are ordered one at a time' };
    }
    const selected = resolveAddons(groups, addons);
    if (!selected) return { ok: false, status: 400, error: 'invalid menu options' };
    const combination = JSON.stringify([
      item.id,
      selected.map(({ id, quantity: count }) => [id, count]),
      kitchenPrice ? ((line.note as string | undefined)?.trim() ?? '') : '',
    ]);
    if (combinations.has(combination)) {
      return { ok: false, status: 400, error: 'duplicate item ids; consolidate quantities' };
    }
    combinations.add(combination);
    quantity += line.quantity;
    const optionPrice = new Map(
      groups.flatMap((group) =>
        (group.options as { id: string; price_satang: number }[]).map((option) => [
          option.id,
          option.price_satang,
        ]),
      ),
    );
    totalSatang +=
      (item.price_satang +
        selected.reduce(
          (sum, addon) => sum + (optionPrice.get(addon.id) ?? 0) * addon.quantity,
          0,
        )) *
      line.quantity;
    items.push({
      product_id: item.pos_product_id,
      variant_id: item.pos_variant_id,
      quantity: line.quantity,
      addons: selected.length ? selected : null,
      special_instructions: line.note,
      customer_menu_locale: body.menu_locale,
      ...(typeof line.recommendation_id === 'string' && {
        recommendation_id: line.recommendation_id,
      }),
    });
  }
  if (quantity > 100) return { ok: false, status: 400, error: 'order exceeds quantity limit' };
  return { ok: true, items, totalSatang };
}

function orderStatus(statuses: string[]): string {
  if (statuses.length && statuses.every((status) => status === 'served')) return 'served';
  if (statuses.some((status) => status === 'ready')) return 'ready';
  if (statuses.some((status) => status === 'preparing')) return 'preparing';
  return 'pos_accepted';
}

function tableHistory(tableId: string, tableName: string) {
  const db = getDatabase();
  const open = guestTableOrder(db, tableId);
  const awaiting = tableAwaitingBillPayment(db, tableId);
  const guestItems = open?.items.filter((item) => item.ordered_by_guest) ?? [];
  return {
    orders:
      open && guestItems.length
        ? [
            {
              id: localOrderId(open.order_number),
              status: orderStatus(guestItems.map((item) => item.status)),
              total_satang: Math.round(guestItems.reduce((sum, item) => sum + item.total, 0) * 100),
              note: '',
              created_at: guestItems[0].created_at,
              pos_order_number: open.order_number,
              items: guestItems.map((item) => ({
                name: item.product_name,
                quantity: item.quantity,
                note: '',
                status: item.status,
                total_satang: Math.round(item.total * 100),
                has_variant: false,
                addons: [],
              })),
            },
          ]
        : [],
    bill_awaiting_payment: awaiting,
    bill_requested: awaiting || Boolean(open?.bill_requested_at),
    bill: open
      ? {
          order_number: open.order_number,
          items: open.items.map((item) => ({
            id: item.id,
            product_id: item.product_id,
            product_name: item.product_name,
            quantity: item.quantity,
            status: item.status,
            total: item.total,
            ordered_by: item.ordered_by,
            ordered_by_guest: item.ordered_by_guest,
          })),
          bill: open.bill,
        }
      : null,
    as_of: new Date().toISOString(),
    table_name: tableName,
    store_ordering_closed: guestOrderingClosed(),
    outside_business_hours: false,
    pos_unavailable: false,
  };
}

/**
 * The Cloud customer API, answered by this POS: the Cloud ordering page runs unchanged on the shop
 * network, and every order goes through the same guest sessions, quotas and idempotency as the
 * Server App's table QR.
 */
export function createLocalQrGatewayApi(): Router {
  const router = express.Router();
  const perAddress = expressRateLimit({
    windowMs: 60 * 1000,
    limit: () =>
      resolveServerAppApiRateLimit(
        getSettingValue(SERVER_APP_API_RATE_LIMIT_KEY),
        SERVER_APP_API_RATE_LIMIT_DEFAULT,
      ),
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too many requests' },
  });
  const joinLimit = expressRateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 30,
    skipSuccessfulRequests: true,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too many tries' },
  });
  const orderLimit = expressRateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 60,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too many orders' },
  });
  const billLimit = expressRateLimit({
    windowMs: 10 * 60 * 1000,
    limit: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'too many bill requests' },
  });

  router.use(perAddress);
  router.use((_req, res, next) => {
    if (!isGuestQrOrderingEnabled()) {
      return fail(res, 403, 'qr_ordering_disabled', 'qr_ordering_disabled');
    }
    next();
  });

  router.post('/table-qr/session', joinLimit, (req: Request, res: Response) => {
    const table = tableForStickerKey(req.body?.table_key);
    if (!table) return fail(res, 404, 'table not found');
    const db = getDatabase();
    let session = currentGuestTableSession(db, table.id);
    if (!session && guestOrdersSkipStaff()) {
      session = openGuestTableSession(db, table.id, null, { unlock: true });
    }
    if (!session) return fail(res, 409, 'table closed');
    const token = addGuestDevice(db, session.id, 'sticker', TABLE_TOKEN_BYTES);
    if (!token) return fail(res, 429, 'too many devices');
    noStore(res).json({ table_token: token, expires_at: session.expires_at });
  });

  router.get('/menu', (req: Request, res: Response) => {
    if (req.headers.authorization) {
      if (!guestFromToken(req)) return fail(res, 401, 'invalid session');
    } else if (!tableForStickerKey(req.headers['x-flo-table-key'])) {
      return fail(res, 404, 'table not found');
    }
    let menu: LocalMenu;
    try {
      menu = localMenu();
    } catch (error) {
      console.warn('[Local QR] Menu unavailable:', error);
      return fail(res, 503, 'menu unavailable');
    }
    noStore(res).json({
      items: menu.items.map(({ id, external_id, pos_product_id, pos_variant_id, ...item }) => ({
        id,
        external_id,
        pos_product_id,
        pos_variant_id,
        name: item.name,
        price_satang: item.price_satang,
        price_unit: item.price_unit ?? null,
        category: item.category,
        addon_groups: item.addon_groups ?? [],
        image: item.image ?? null,
        bestseller_rank: menu.ranks.get(pos_product_id) ?? null,
        smart_badge: menu.badges.get(pos_product_id) ?? null,
      })),
      menu_revision: menu.revision,
      scroll_percent: null,
      branding: menu.branding,
      bestseller_badge: menu.bestsellerBadge,
      smart_menu: menu.smartMenu,
      store_ordering_closed: guestOrderingClosed(),
      outside_business_hours: false,
      pos_unavailable: false,
    });
  });

  router.get('/menu-images/branding/:name', (req: Request, res: Response) => {
    const name = String(req.params.name);
    const match = IMAGE_NAME.exec(name);
    let bytes: Buffer | undefined;
    try {
      bytes = match ? localMenu().brandingImages.get(name) : undefined;
    } catch {
      bytes = undefined;
    }
    if (!match || !bytes) return fail(res, 404, 'not found');
    res.setHeader('Content-Type', IMAGE_TYPES[match[1]]);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(bytes);
  });

  router.get('/menu-images/:name', (req: Request, res: Response) => {
    const name = String(req.params.name);
    const match = IMAGE_NAME.exec(name);
    let bytes: Buffer | undefined;
    try {
      bytes = match ? localMenu().images.get(name) : undefined;
    } catch {
      bytes = undefined;
    }
    if (!match || !bytes) return fail(res, 404, 'not found');
    res.setHeader('Content-Type', IMAGE_TYPES[match[1]]);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.send(bytes);
  });

  router.post('/orders', orderLimit, async (req: Request, res: Response) => {
    const key = req.headers['idempotency-key'];
    const guest = guestFromToken(req);
    if (!guest) return fail(res, 401, 'invalid session');
    if (typeof key !== 'string' || !ORDER_KEY.test(key)) {
      return fail(res, 400, 'session and idempotency-key required');
    }
    let menu: LocalMenu;
    try {
      menu = localMenu();
    } catch {
      return fail(res, 503, 'menu unavailable');
    }
    const mapped = orderLines(menu, (req.body ?? {}) as Record<string, unknown>);
    if (!mapped.ok) return fail(res, mapped.status, mapped.error);
    const db = getDatabase();
    const sanitized = sanitizeGuestOrderItems(db, mapped.items);
    if (!sanitized.ok) return fail(res, 400, 'invalid menu item');
    const note = sanitizeGuestOrderNote(req.body?.note?.trim?.());
    if (note === false) return fail(res, 400, 'invalid order');
    try {
      const outcome = await submitGuestTableOrder(req, db, guest.found, {
        tableId: guest.table.id,
        items: sanitized.items,
        note,
        key,
        source: 'qr',
      });
      if (outcome.kind === 'refused') {
        // A held order waits for staff; the Cloud page shows that as "ask staff to check".
        const status = outcome.status === 202 ? 409 : outcome.status;
        return noStore(res).status(status).json(outcome.body);
      }
      if (!outcome.orderNumber) return fail(res, 502, 'order creation failed');
      if (!outcome.replayed && CLOUD_CLIENT_KEY.test(key)) {
        queueLocalOrder({
          client_key: key,
          pos_table_id: guest.table.id,
          request_hash: createHash('sha256').update(JSON.stringify(req.body)).digest('hex'),
          items: (req.body.items as { menu_item_id: string; quantity: number }[]).map((line) => ({
            menu_item_id: line.menu_item_id,
            quantity: line.quantity,
          })),
          ...(note ? { note } : {}),
          total_satang: mapped.totalSatang,
        });
      }
      noStore(res).json({
        order_id: localOrderId(outcome.orderNumber),
        total_satang: mapped.totalSatang,
        status: 'pos_accepted',
        pos_order_number: outcome.orderNumber,
        replayed: outcome.replayed,
      });
    } catch (error) {
      console.error('[Local QR] Order failed:', error);
      fail(res, 502, 'order creation failed');
    }
  });

  router.get('/table-session/orders', (req: Request, res: Response) => {
    const guest = guestFromToken(req);
    if (!guest) return fail(res, 401, 'invalid session');
    noStore(res).json(tableHistory(guest.table.id, guest.table.number));
  });

  router.post('/table-session/bill-request', billLimit, (req: Request, res: Response) => {
    const guest = guestFromToken(req);
    if (!guest) return fail(res, 401, 'invalid session');
    const db = getDatabase();
    if (tableAwaitingBillPayment(db, guest.table.id)) {
      return noStore(res).json({ bill_requested: true });
    }
    const orderId = guestOpenOrderId(db, guest.table.id);
    if (!orderId) return fail(res, 409, 'nothing to bill', 'no_open_order');
    try {
      ensureGuestUser();
      requestOrderBill(db, orderId, GUEST_USER_ID);
      notifyOrderUpdated();
      noStore(res).json({ bill_requested: true });
    } catch (err) {
      const error = err as { statusCode?: number; message?: string; code?: string };
      if (!error.statusCode) {
        console.error('[Local QR] Bill request failed:', error);
        return fail(res, 500, 'bill request failed');
      }
      fail(res, error.statusCode, error.message ?? 'bill request failed', error.code);
    }
  });

  router.post('/recommendation-events', (req: Request, res: Response) => {
    if (!guestFromToken(req)) return fail(res, 401, 'invalid session');
    noStore(res).status(202).json({ accepted: 0 });
  });

  router.use((_req: Request, res: Response) => fail(res, 404, 'not found'));
  return router;
}

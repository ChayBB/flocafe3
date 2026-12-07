import type { GuestOrder, GuestOrderItem } from '@/components/server-app/GuestOrderHistory';
import { kdsItemLine } from '@/lib/item-options-note';

interface CloudSentItem {
  name: string;
  has_variant?: boolean;
  quantity: number;
  note?: string;
  status?: string | null;
  total_satang?: number;
  addons?: { name: string; quantity: number }[];
}

/** A Cloud order line as the KDS shows it; the Cloud snapshots variants as "Product – Variant". */
export function cloudSentItemLine(item: CloudSentItem) {
  const separator = ' – ';
  const split = item.has_variant ? item.name.indexOf(separator) : -1;
  return kdsItemLine({
    product_name: split > 0 ? item.name.slice(0, split) : item.name,
    variant_selection: split > 0 ? { name: item.name.slice(split + separator.length) } : null,
    addons: item.addons ?? [],
    special_instructions: item.note ?? '',
  });
}

interface CloudSentOrder {
  status: string;
  pos_order_number: string | null;
  items: CloudSentItem[];
}

/**
 * What a guest sees for one sent line: only states the POS reported. Nothing reads as cooking
 * until the kitchen says so, and an order the POS never took says why.
 */
export function cloudGuestItemStatus(orderStatus: string, itemStatus?: string | null) {
  if (orderStatus === 'cancelled') return 'cancelled';
  if (orderStatus === 'rejected') return 'cloud_rejected';
  if (orderStatus === 'expired') return 'cloud_expired';
  if (orderStatus === 'delivery_unknown') return 'cloud_delivery_unknown';
  if (orderStatus !== 'pos_accepted' && orderStatus !== 'preparing' &&
      orderStatus !== 'ready' && orderStatus !== 'served') return 'cloud_waiting_for_ack';
  if (itemStatus === 'preparing' || itemStatus === 'ready' || itemStatus === 'served' ||
      itemStatus === 'cancelled') return itemStatus;
  return 'cloud_pos_accepted';
}

export interface GuestOrderAccess {
  state: string;
  code: string | null;
}

/** The ordering state an API answer carries, or null when it carries none. */
export function readGuestOrderAccess(raw: unknown): GuestOrderAccess | null {
  if (!raw || typeof raw !== 'object') return null;
  const { state, code } = raw as Record<string, unknown>;
  if (typeof state !== 'string') return null;
  return { state, code: typeof code === 'string' && code ? code : null };
}

const SESSION_CODES = [
  'TABLE_SESSION_EXPIRED',
  'INVALID_TABLE_SESSION',
  'ORDERING_TOKEN_EXPIRED',
  'TABLE_ACCESS_NOT_AUTHORIZED',
  'qr_expired',
];

/** The serverApp message that explains why ordering is closed, or null when it is open. */
export function guestOrderAccessMessage(access: GuestOrderAccess | null) {
  const code = access?.code;
  if (!code) return null;
  if (code === 'STORE_PAUSED') return 'orderAccessPaused' as const;
  if (code === 'POS_UNAVAILABLE' || code === 'STORE_STATUS_UNKNOWN') return 'orderAccessPosOffline' as const;
  if (code === 'TABLE_NOT_OPEN') return 'orderAccessTableNotOpen' as const;
  if (SESSION_CODES.includes(code)) return 'orderAccessSessionExpired' as const;
  if (code === 'OUTSIDE_BUSINESS_HOURS' && access?.state === 'CLOSING') return 'orderAccessClosing' as const;
  if (code === 'ORDER_EXPIRED') return 'statusCloudExpired' as const;
  return 'orderAccessClosed' as const;
}

/** True for an order-API refusal that is about the store, the POS or the table rather than the cart. */
export function isGuestOrderAccessCode(code: unknown): code is string {
  return typeof code === 'string' && /^(?:OUTSIDE_BUSINESS_HOURS|STORE_[A-Z_]+|POS_UNAVAILABLE|BUSINESS_SESSION_CLOSED|TABLE_[A-Z_]+|INVALID_TABLE_SESSION|ORDERING_TOKEN_EXPIRED|ORDER_EXPIRED)$/.test(code);
}

const finite = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
const BILL_KEYS = [
  'subtotal',
  'discount_amount',
  'service_charge',
  'tax_amount',
  'round_off',
  'total',
] as const;

/** The POS bill the Cloud relays, when it has the expected shape. */
function readPosBill(raw: unknown): Pick<GuestOrder, 'order_number' | 'items' | 'bill'> | null {
  const data = raw as {
    order_number?: unknown;
    items?: unknown;
    bill?: Record<string, unknown>;
  } | null;
  if (!data || typeof data.order_number !== 'string' || !Array.isArray(data.items)) return null;
  const bill = data.bill;
  if (
    !bill ||
    !BILL_KEYS.every((key) => finite(bill[key])) ||
    typeof bill.tax_included !== 'boolean'
  )
    return null;
  const items: GuestOrderItem[] = [];
  for (const raw of data.items as Record<string, unknown>[]) {
    if (
      !raw ||
      !Number.isSafeInteger(raw.id) ||
      typeof raw.product_name !== 'string' ||
      !finite(raw.quantity) ||
      typeof raw.status !== 'string' ||
      !finite(raw.total)
    )
      return null;
    items.push({
      id: raw.id as number,
      product_id: typeof raw.product_id === 'string' ? raw.product_id : '',
      product_name: raw.product_name,
      quantity: raw.quantity as number,
      status: raw.status,
      total: raw.total as number,
      ordered_by: typeof raw.ordered_by === 'string' ? raw.ordered_by : null,
      ordered_by_guest: raw.ordered_by_guest === true,
    });
  }
  return {
    order_number: data.order_number,
    items,
    bill: {
      subtotal: bill.subtotal as number,
      discount_amount: bill.discount_amount as number,
      service_charge: bill.service_charge as number,
      tax_amount: bill.tax_amount as number,
      tax_included: bill.tax_included,
      round_off: bill.round_off as number,
      total: bill.total as number,
    },
  };
}

/**
 * What a Cloud table-QR guest sees in the order history and bill. The POS bill, relayed by the
 * Cloud, is authoritative; before the POS has shared one, the guest's own Cloud orders stand in.
 */
export function cloudGuestOrder(
  body: { bill?: unknown; bill_requested?: unknown; as_of?: unknown },
  sent: CloudSentOrder[],
): GuestOrder | null {
  const requestedAt =
    body.bill_requested === true
      ? typeof body.as_of === 'string'
        ? body.as_of
        : new Date().toISOString()
      : null;
  const pos = readPosBill(body.bill);
  if (pos) return { ...pos, customer_name: null, bill_requested_at: requestedAt };
  const items: GuestOrderItem[] = [];
  for (const order of [...sent].reverse()) {
    order.items.forEach((item) => {
      items.push({
        id: items.length + 1,
        product_id: '',
        product_name: cloudSentItemLine(item).name,
        quantity: item.quantity,
        status: cloudGuestItemStatus(order.status, item.status),
        total: finite(item.total_satang) ? (item.total_satang as number) / 100 : 0,
        ordered_by: null,
        ordered_by_guest: true,
      });
    });
  }
  if (items.length === 0) return null;
  const total = items
    .filter((item) => item.status !== 'cancelled')
    .reduce((sum, item) => sum + item.total, 0);
  return {
    order_number: sent.find((order) => order.pos_order_number)?.pos_order_number ?? '',
    customer_name: null,
    bill_requested_at: requestedAt,
    items,
    bill: {
      subtotal: total,
      discount_amount: 0,
      service_charge: 0,
      tax_amount: 0,
      tax_included: false,
      round_off: 0,
      total,
    },
  };
}

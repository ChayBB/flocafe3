import { parseDbTimestamp } from '@/lib/utils';

/** Items that reach the display later than this after the customer ordered are shown but not announced. */
export const KDS_ANNOUNCE_MAX_AGE_MS = 10_000;

/** The kitchen's "ordered" moment: when the item was added, or when a scheduled order was released. */
export function kdsItemOrderedAtMs(
  item: { created_at?: string | null },
  order: { created_at?: string | null; released_at?: string | null },
): number {
  const times = [item.created_at ?? order.created_at, order.released_at]
    .map((ts) => parseDbTimestamp(ts).getTime())
    .filter(Number.isFinite);
  return times.length > 0 ? Math.max(...times) : NaN;
}

/** An item with no readable time is announced, so a bad timestamp never silences the kitchen. */
export function isKdsItemFreshToAnnounce(
  item: { created_at?: string | null },
  order: { created_at?: string | null; released_at?: string | null },
  serverNowMs: number,
): boolean {
  const orderedAt = kdsItemOrderedAtMs(item, order);
  if (!Number.isFinite(orderedAt) || !Number.isFinite(serverNowMs)) return true;
  return serverNowMs - orderedAt <= KDS_ANNOUNCE_MAX_AGE_MS;
}

/** Offset to add to this device's clock to read the server's, from a payload's `server_time`. */
export function kdsServerClockOffsetMs(serverTime: unknown, receivedAtMs: number): number | null {
  if (typeof serverTime !== 'string') return null;
  const serverMs = parseDbTimestamp(serverTime).getTime();
  return Number.isFinite(serverMs) ? serverMs - receivedAtMs : null;
}

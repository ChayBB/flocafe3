/**
 * Which order items already printed on each kitchen station, so a ticket printed again for the same
 * items can say it is a reprint. Kept in memory only; a restart starts empty.
 */

const PRINTED_KOT_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_TRACKED_TICKETS = 2000;

const printed = new Map<string, { itemIds: Set<number>; at: number }>();

const keyOf = (orderId: number, station: string) => `${orderId}:${station}`;

function prune(nowMs: number): void {
  for (const [key, entry] of printed) {
    if (nowMs - entry.at > PRINTED_KOT_TTL_MS) printed.delete(key);
  }
  while (printed.size > MAX_TRACKED_TICKETS) {
    const oldest = printed.keys().next().value;
    if (oldest === undefined) break;
    printed.delete(oldest);
  }
}

export function recordPrintedKot(
  orderId: number,
  station: string,
  itemIds: readonly number[],
  nowMs = Date.now(),
): void {
  const ids = itemIds.filter((id) => Number.isSafeInteger(id));
  if (!Number.isSafeInteger(orderId) || ids.length === 0) return;
  const key = keyOf(orderId, station);
  const entry = printed.get(key);
  printed.delete(key);
  printed.set(key, {
    itemIds: new Set([...(entry?.itemIds ?? []), ...ids]),
    at: nowMs,
  });
  prune(nowMs);
}

/** True when every one of these items already printed on this station. */
export function isKotReprint(
  orderId: number,
  station: string,
  itemIds: readonly number[],
  nowMs = Date.now(),
): boolean {
  prune(nowMs);
  const entry = printed.get(keyOf(orderId, station));
  if (!entry || itemIds.length === 0) return false;
  return itemIds.every((id) => entry.itemIds.has(id));
}

export function clearPrintedKotsForTest(): void {
  printed.clear();
}

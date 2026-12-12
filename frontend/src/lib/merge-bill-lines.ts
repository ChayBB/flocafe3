import { orderItemMergeKey, type MergeableOrderItem } from '@print/merge-bill-lines';

export interface MergedBillLine<T> {
  key: string;
  items: T[];
  quantity: number;
  total: number;
}

/**
 * The same dish ordered in several rounds shows as one line with the quantities and amounts summed.
 * Rounds merge only when the shared `orderItemMergeKey` matches; the original items stay in order.
 */
export function mergeRepeatedBillLines<T extends MergeableOrderItem>(
  items: readonly T[],
): MergedBillLine<T>[] {
  const lines: MergedBillLine<T>[] = [];
  const byKey = new Map<string, MergedBillLine<T>>();
  items.forEach((item, index) => {
    const quantity = Number(item.quantity) || 0;
    const amount = Number(item.total ?? item.subtotal);
    const total = Number.isFinite(amount) ? amount : 0;
    const key = orderItemMergeKey(item) ?? `single:${index}`;
    const kept = byKey.get(key);
    if (kept) {
      kept.items.push(item);
      kept.quantity += quantity;
      kept.total += total;
      return;
    }
    const fresh = { key, items: [item], quantity, total };
    byKey.set(key, fresh);
    lines.push(fresh);
  });
  return lines;
}

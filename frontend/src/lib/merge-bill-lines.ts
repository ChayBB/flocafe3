export interface MergedBillLine<T> {
  key: string;
  items: T[];
  quantity: number;
  total: number;
}

const perUnit = (amount: number, quantity: number) =>
  quantity ? Math.round((amount / quantity) * 10000) / 10000 : amount;

/**
 * The same dish ordered in several rounds shows as one bill line with the quantities summed.
 * Lines merge only when name, options, note, unit price and per-unit total all match.
 */
export function mergeRepeatedBillLines<T>(
  items: readonly T[],
  describe: (item: T) => {
    label: string;
    quantity: number;
    unitPrice: number;
    total: number;
    mergeable: boolean;
  },
): MergedBillLine<T>[] {
  const lines: MergedBillLine<T>[] = [];
  const byKey = new Map<string, MergedBillLine<T>>();
  items.forEach((item, index) => {
    const line = describe(item);
    const key = line.mergeable
      ? JSON.stringify([line.label, line.unitPrice, perUnit(line.total, line.quantity)])
      : `single:${index}`;
    const kept = byKey.get(key);
    if (kept && line.quantity) {
      kept.items.push(item);
      kept.quantity += line.quantity;
      kept.total += line.total;
      return;
    }
    const fresh = { key, items: [item], quantity: line.quantity, total: line.total };
    byKey.set(key, fresh);
    lines.push(fresh);
  });
  return lines;
}

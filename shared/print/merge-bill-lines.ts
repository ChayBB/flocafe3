interface BillLineLike {
  productName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  specialInstructions?: string;
  addons?: readonly { name: string; price: number; quantity?: number }[];
}

const perUnit = (amount: number, quantity: number) =>
  quantity ? Math.round((amount / quantity) * 10000) / 10000 : amount;

/**
 * A dish with priced options (a size, extra egg) prints its price once, on the dish: the line
 * amount already includes the options, so their rows keep the name and drop the price.
 */
export function foldAddonPrices<L extends BillLineLike>(line: L): L {
  const addons = line.addons ?? [];
  if (!addons.some((addon) => addon.price > 0)) return line;
  return {
    ...line,
    unitPrice: line.quantity
      ? Math.round((line.total / line.quantity) * 10000) / 10000
      : line.unitPrice,
    addons: addons.map((addon) => ({ ...addon, price: 0 })),
  };
}

/**
 * The same dish ordered in several rounds prints as one line with the rounds' quantities summed.
 * Lines merge only when name (with its option), note, unit price, per-unit total and add-ons match.
 */
export function mergeRepeatedBillLines<L extends BillLineLike>(lines: readonly L[]): L[] {
  const merged = new Map<string, L>();
  for (const line of lines) {
    const addons = line.addons ?? [];
    const key = JSON.stringify([
      line.productName,
      line.unitPrice,
      perUnit(line.total, line.quantity),
      line.specialInstructions ?? '',
      addons.map((addon) => [addon.name, addon.quantity, perUnit(addon.price, line.quantity)]),
    ]);
    const kept = merged.get(key);
    if (!kept || !line.quantity) {
      merged.set(kept ? `${key}\u0000${merged.size}` : key, line);
      continue;
    }
    merged.set(key, {
      ...kept,
      quantity: kept.quantity + line.quantity,
      total: kept.total + line.total,
      addons: (kept.addons ?? []).map((addon, index) => ({
        ...addon,
        price: addon.price + (addons[index]?.price ?? 0),
      })),
    });
  }
  return [...merged.values()];
}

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
  // Fold only when the line amount already carries the options; otherwise their prices stay shown.
  const withOptions =
    line.unitPrice * line.quantity + addons.reduce((sum, addon) => sum + (addon.price || 0), 0);
  if (Math.abs(line.total - withOptions) > 0.005) return line;
  return {
    ...line,
    unitPrice: line.quantity
      ? Math.round((line.total / line.quantity) * 10000) / 10000
      : line.unitPrice,
    addons: addons.map((addon) => ({ ...addon, price: 0 })),
  };
}

/** The raw order-item fields that decide whether two rounds are the same bill line. */
export interface MergeableOrderItem {
  product_id?: string | number | null;
  product_name?: string | null;
  variant_id?: string | null;
  variant_selection?: unknown;
  unit_price?: number | string | null;
  price?: number | string | null;
  quantity?: number | string | null;
  total?: number | string | null;
  subtotal?: number | string | null;
  tax_amount?: number | string | null;
  addons?: readonly unknown[] | null;
  special_instructions?: string | null;
  price_overridden?: number | boolean | null;
  weight?: number | null;
  weight_pending?: number | boolean | null;
  pending_price_mode?: string | null;
}

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
};

const variantKey = (item: MergeableOrderItem) => {
  if (item.variant_id) return String(item.variant_id);
  const selection = item.variant_selection;
  if (typeof selection === 'string') return selection;
  if (selection && typeof selection === 'object') return JSON.stringify(selection);
  return '';
};

/** The same add-ons picked in another order are the same dish. */
const inAnyOrder = (entries: readonly unknown[]) =>
  entries.map((entry) => JSON.stringify(entry)).sort();

type PricedAddon = { name: string; price: number; quantity?: number };

/** Adds each round's add-on price to the kept add-on with the same name and quantity. */
function addPricesByName<A extends PricedAddon>(kept: readonly A[], added: readonly PricedAddon[]): A[] {
  const unused = [...added];
  return kept.map((addon) => {
    const match = unused.findIndex(
      (other) => other.name === addon.name && other.quantity === addon.quantity,
    );
    const price = match < 0 ? 0 : unused.splice(match, 1)[0].price;
    return { ...addon, price: addon.price + price };
  });
}

/**
 * Shared identity of a bill line: menu item, variant, name, unit price, per-unit amount and tax,
 * note, add-ons (per dish) and price override. Weighed or still-unpriced items never merge (null).
 */
export function orderItemMergeKey(item: MergeableOrderItem): string | null {
  const quantity = num(item.quantity);
  if (!quantity) return null;
  if (item.weight != null || item.weight_pending || item.pending_price_mode) return null;
  const amount = item.total ?? item.subtotal;
  const addons = (Array.isArray(item.addons) ? item.addons : [])
    .filter((addon): addon is Record<string, unknown> => !!addon && typeof addon === 'object')
    .map((addon) => {
      const addonQuantity = num(addon.quantity) || 1;
      return [
        addon.id == null ? '' : String(addon.id),
        String(addon.name ?? ''),
        addonQuantity,
        num(addon.price) * addonQuantity,
      ];
    });
  return JSON.stringify([
    item.product_id == null ? '' : String(item.product_id),
    variantKey(item),
    String(item.product_name ?? ''),
    num(item.unit_price ?? item.price),
    perUnit(num(amount), quantity),
    perUnit(num(item.tax_amount), quantity),
    String(item.special_instructions ?? '').trim(),
    inAnyOrder(addons),
    item.price_overridden ? 1 : 0,
  ]);
}

/**
 * The same dish ordered in several rounds prints as one line with the rounds' quantities summed.
 * `keys[i]` is `orderItemMergeKey` of the order item behind `lines[i]`; a null key never merges.
 * Without keys the printed fields decide (name with option, note, prices and add-ons).
 */
export function mergeRepeatedBillLines<L extends BillLineLike>(
  lines: readonly L[],
  keys?: readonly (string | null)[],
): L[] {
  const merged = new Map<string, L>();
  lines.forEach((line, index) => {
    const addons = line.addons ?? [];
    const sourceKey = keys ? keys[index] : undefined;
    const key =
      sourceKey === null
        ? `single:${index}`
        : (sourceKey ??
          JSON.stringify([
            line.productName,
            line.unitPrice,
            perUnit(line.total, line.quantity),
            line.specialInstructions ?? '',
            inAnyOrder(
              addons.map((addon) => [
                addon.name,
                addon.quantity,
                perUnit(addon.price, line.quantity),
              ]),
            ),
          ]));
    const kept = merged.get(key);
    if (!kept || !line.quantity) {
      merged.set(kept ? `${key}\u0000${merged.size}` : key, line);
      return;
    }
    merged.set(key, {
      ...kept,
      quantity: kept.quantity + line.quantity,
      total: kept.total + line.total,
      addons: addPricesByName(kept.addons ?? [], addons),
    });
  });
  return [...merged.values()];
}

/** Merges printed bill lines built one-to-one from `sourceItems`, keyed by the shared item identity. */
export function mergeOrderBillLines<L extends BillLineLike>(
  sourceItems: readonly MergeableOrderItem[],
  lines: readonly L[],
): L[] {
  return mergeRepeatedBillLines(
    lines,
    sourceItems.map((item) => orderItemMergeKey(item)),
  );
}

import { variantItemName } from '../../../../shared/item-line';

export interface ItemVariantSnapshot {
  name?: string | null;
  sku?: string | null;
}

/** Read an order item's variant snapshot, stored either as JSON text or an object. */
export function parseVariantSelection(value: unknown): ItemVariantSnapshot | null {
  let candidate = value;
  if (typeof candidate === 'string') {
    if (!candidate) return null;
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return null;
    }
  }
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  return candidate as ItemVariantSnapshot;
}

/** Item heading naming only the variant sold; shares variantItemName with the backend printers. */
export function formatItemHeading(productName: string, variantSelection: unknown): string {
  return variantItemName(productName, parseVariantSelection(variantSelection));
}

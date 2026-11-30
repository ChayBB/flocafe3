import { parseVariantSelection } from '@/lib/printer/item-heading';
import {
  cleanItemText,
  itemLine,
  joinedDish,
  listedVariantChoice,
  type NamedOption,
} from '../../../shared/item-line';

export { NOTE_SEPARATOR, optionsNote, withoutOptionsNote } from '../../../shared/item-line';

/**
 * The menu name to read aloud, built from what was chosen rather than from the displayed name:
 * bracketed text is dropped, and once options are chosen a listed choice such as "หมู/กุ้ง/ไก่"
 * gives way to the chosen one joined onto the dish ("ข้าวต้มหมู"), followed by the size.
 */
export function spokenItemName(
  productName: string,
  variantName: string | null | undefined,
  addons: NamedOption[] | null | undefined,
): string {
  const variant = cleanItemText(String(variantName ?? ''));
  const variantChoice = listedVariantChoice(productName, variant);
  const chosen = [
    variantChoice,
    ...(addons ?? []).map((addon) => cleanItemText(addon.name)),
  ].filter(Boolean);
  return [joinedDish(productName, chosen[0]), ...chosen.slice(1), variantChoice ? '' : variant]
    .filter(Boolean)
    .join(' ');
}

interface KdsLineItem {
  menu_display?: { thai: string; customer: string; locale: string };
  menu_display_mode?: 'thai_customer' | 'customer';
  product_name: string;
  variant_selection?: unknown;
  addons?: NamedOption[] | null;
  special_instructions?: string | null;
}

/** The menu line a kitchen screen shows; see itemLine. */
export function kdsItemLine(item: KdsLineItem): { name: string; instructions: string } {
  const { name, instructions } = itemLine(
    item.product_name,
    parseVariantSelection(item.variant_selection),
    item.addons,
    item.special_instructions,
  );
  const display = item.menu_display;
  if (!display) return { name, instructions };
  const displayedName =
    item.menu_display_mode === 'customer' || display.thai === display.customer
      ? display.customer
      : `${display.thai} / ${display.customer}`;
  return { name: displayedName, instructions };
}

/** Joins the parts of an item's special instructions the way the kitchen reads them. */
export const NOTE_SEPARATOR = ' | ';

export interface NamedOption {
  name: string;
  quantity?: number;
}

/** The chosen size and options, e.g. "จานเล็ก หมู", written into the item's special instructions. */
export function optionsNote(
  variantName: string | null | undefined,
  addons: NamedOption[] | null | undefined,
): string {
  const parts = [String(variantName ?? '').trim()];
  for (const addon of addons ?? []) {
    const name = addon.name.trim();
    if (name) parts.push((addon.quantity ?? 1) > 1 ? `${name} ×${addon.quantity}` : name);
  }
  return parts.filter(Boolean).join(' ');
}

/** The special instructions without a leading options note, which the item already says. */
export function withoutOptionsNote(instructions: string | null | undefined, note: string): string {
  const text = String(instructions ?? '').trim();
  if (!note || !text.startsWith(note)) return text;
  const rest = text.slice(note.length);
  if (rest === '') return '';
  return rest.startsWith(NOTE_SEPARATOR) ? rest.slice(NOTE_SEPARATOR.length).trim() : text;
}

// Zero-width, bidi and other invisible characters (often pasted in with imported names) are read
// differently by each voice, and some voices drop the word around them.
const INVISIBLE =
  /[\u0000-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u3164\u2800]/g;
const ODD_SPACE = /[\u00A0\u2000-\u200A\u202F\u3000]/g;

export function cleanItemText(text: string): string {
  return text.replace(INVISIBLE, '').replace(ODD_SPACE, ' ').trim();
}

/**
 * The dish with its first choice joined on ("ข้าวต้มหมู", "Rice soup Pork"): bracketed text is dropped and a listed
 * choice such as "หมู/กุ้ง/ไก่" gives way to the chosen one.
 */
export function joinedDish(productName: string, firstChoice: string | undefined): string {
  let words = cleanItemText(productName)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (firstChoice) words = words.filter((word) => !word.includes('/'));
  const dish = words.join(' ');
  if (!firstChoice || !dish) return dish || (firstChoice ?? '');
  // Thai writes the choice onto the dish ("ข้าวต้มหมู"); other scripts keep a space.
  return THAI.test(dish.slice(-1)) && THAI.test(firstChoice[0])
    ? dish + firstChoice
    : `${dish} ${firstChoice}`;
}

const THAI = /[ก-๛]/;

/**
 * The menu name once options are chosen, as the kitchen screen shows it: the first joins the dish
 * and the rest follow ("ข้าวต้มหมู ไข่ดาว ×2"). Without options the product name is kept as is.
 */
export function dishWithOptions(
  productName: string,
  addons: NamedOption[] | null | undefined,
  timesSign = '×',
): string {
  const options = (addons ?? [])
    .map((addon) => ({
      name: cleanItemText(String(addon?.name ?? '')),
      quantity: addon?.quantity ?? 1,
    }))
    .filter((option) => option.name);
  if (options.length === 0) return productName;
  const times = (quantity: number) => (quantity > 1 ? ` ${timesSign}${quantity}` : '');
  return [
    joinedDish(productName, options[0].name) + times(options[0].quantity),
    ...options.slice(1).map((option) => option.name + times(option.quantity)),
  ].join(' ');
}

/** Whether the menu name lists its choices, as "ข้าวผัด หมู/กุ้ง/ไก่" does. */
export function listsChoices(productName: string): boolean {
  return cleanItemText(productName)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+/)
    .some((word) => word.includes('/'));
}

const PROTEIN_CHOICE_NAMES = [
  ['หมู', 'pork'],
  ['กุ้ง', 'shrimp', 'prawn'],
  ['ไก่', 'chicken'],
  ['ปลา', 'fish'],
  ['หมึก', 'ปลาหมึก', 'squid'],
] as const;

function proteinChoiceNames(name: string): readonly string[] {
  const normalized = name.toLowerCase();
  return (
    PROTEIN_CHOICE_NAMES.find((names) => names.some((candidate) => candidate === normalized)) ?? []
  );
}

/** The chosen variant in the language of the slash-separated choices in the dish name. */
export function listedVariantChoice(productName: string, variantName: string): string {
  const variant = cleanItemText(variantName);
  if (!variant) return '';
  const choices = cleanItemText(productName)
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.includes('/'))
    .flatMap((word) => word.split('/'));
  if (choices.some((choice) => choice.toLowerCase() === variant.toLowerCase())) return variant;
  const aliases = proteinChoiceNames(variant);
  const alias = choices.find((choice) => aliases.includes(choice.toLowerCase()));
  if (alias) {
    // Keep a Thai abbreviation such as "หมึก" when the menu lists "ปลาหมึก".
    if (alias.includes(variant)) return variant;
    return alias;
  }
  return choices.some((choice) => choice.includes(variant)) ? variant : '';
}

/** A kitchen ticket's line: a name that lists its choices takes the chosen options, as on the KDS. */
export function ticketItemLine(
  productName: string,
  variant: { name?: unknown; sku?: unknown } | null | undefined,
  addons: NamedOption[] | null | undefined,
  specialInstructions: string | null | undefined,
): PrintedItemLine {
  return itemLine(productName, variant, addons, specialInstructions, { joined: addons ?? [] });
}

/**
 * An item's name with its sold variant: a variant the name lists replaces the list
 * ("ข้าวต้ม หมู/กุ้ง" + "กุ้ง" → "ข้าวต้มกุ้ง"); any other follows in brackets; no variant keeps the name.
 */
export function variantItemName(
  productName: string,
  variant: { name?: unknown; sku?: unknown } | null | undefined,
): string {
  return itemLine(productName, variant, [], null).name;
}

export interface PrintedItemLine {
  name: string;
  instructions: string;
  /** The options are in the name, so the document lists none (or only priced ones) below it. */
  joinsOptions: boolean;
}

/**
 * An item's printed or displayed line, the way the kitchen screen shows it: options join the dish,
 * the size follows in brackets ("ข้าวต้มหมู (จานเล็ก)"), and the options note the order screen
 * wrote into the special instructions is left out as already said.
 */
export function itemLine(
  productName: string,
  variant: { name?: unknown; sku?: unknown } | null | undefined,
  addons: NamedOption[] | null | undefined,
  specialInstructions: string | null | undefined,
  /**
   * Printed documents join the given options only into a name that lists its choices, and write x
   * for ×. Any other option keeps its own row: printers drop a row they cannot encode, but refuse
   * an item line, so an unprintable option must not ride on the name.
   */
  print?: { joined: NamedOption[] },
): PrintedItemLine {
  const variantName = String(variant?.name ?? '').trim();
  const sku = String(variant?.sku ?? '').trim();
  const variantChoice = listedVariantChoice(productName, variantName);
  const withVariant = (options: NamedOption[]): NamedOption[] =>
    variantChoice ? [{ name: variantChoice }, ...options] : options;
  const joinsOptions = print
    ? listsChoices(productName) && print.joined.some((option) => cleanItemText(option.name))
    : true;
  const dish = !print
    ? dishWithOptions(productName, withVariant(addons ?? []))
    : joinsOptions || variantChoice
      ? dishWithOptions(productName, withVariant(joinsOptions ? print.joined : []), 'x')
      : productName;
  const skuTag = sku ? ` [${sku}]` : '';
  const name = variantChoice
    ? `${dish}${skuTag}`
    : variantName
      ? `${dish} (${variantName})${skuTag}`
      : dish;
  const originalNote = String(specialInstructions ?? '').trim();
  const noteVariants = variantChoice
    ? [variantName, variantChoice, ...proteinChoiceNames(variantChoice)]
    : [variantName];
  let instructions = originalNote;
  for (const noteVariant of noteVariants) {
    const note = optionsNote(noteVariant, addons);
    const prefix = originalNote.slice(0, note.length);
    if (prefix.toLowerCase() !== note.toLowerCase()) continue;
    instructions = withoutOptionsNote(originalNote, prefix);
    if (instructions !== originalNote) break;
  }
  return {
    name,
    instructions: withoutNamedOptions(instructions, name, addons),
    joinsOptions,
  };
}

/**
 * Drops, from the options part of a note (before the first separator), any chosen option the line
 * already names, so "จานเล็ก หมู" under "ข้าวต้มหมู" reads "จานเล็ก". The cook's own note is kept.
 */
function withoutNamedOptions(
  instructions: string,
  name: string,
  addons: NamedOption[] | null | undefined,
): string {
  const named = new Set(
    (addons ?? [])
      .map((addon) => cleanItemText(String(addon?.name ?? '')))
      .filter((option) => option && name.includes(option)),
  );
  if (!instructions || named.size === 0) return instructions;
  const [head, ...rest] = instructions.split(NOTE_SEPARATOR);
  const words = head.split(/\s+/).filter(Boolean);
  const kept = words.filter((word) => !named.has(word));
  if (kept.length === words.length) return instructions;
  return [kept.join(' '), ...rest].filter((part) => part.trim()).join(NOTE_SEPARATOR);
}

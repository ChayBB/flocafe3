/** Published menu text in one extra language; the base text stays on the menu row itself. */
export interface MenuTranslationText {
  name: string;
  description?: string | null;
  variant_group_name?: string | null;
}

/** Locale -> published text, as attached to categories, products, variants and add-ons. */
export type MenuTranslations = Readonly<Record<string, MenuTranslationText>>;

export interface TranslatableMenuRow {
  name: string;
  description?: string | null;
  variant_group_name?: string | null;
  translations?: MenuTranslations | null;
}

export const MAX_MENU_LOCALES = 8;

/** Canonical BCP-47 tag for a menu locale (`zh-hant` -> `zh-Hant`), or null when it is not one. */
export function canonicalMenuLocale(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 35 || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(trimmed)) {
    return null;
  }
  try {
    return Intl.getCanonicalLocales(trimmed)[0] ?? null;
  } catch {
    return null;
  }
}

/** One field of a menu row in `locale`, falling back to the base text when no translation is published. */
export function localizedMenuText(
  row: TranslatableMenuRow,
  field: keyof MenuTranslationText,
  locale: string,
  baseLocale: string,
): string | null {
  const base = row[field] ?? null;
  if (locale === baseLocale) return base;
  const translated = row.translations?.[locale]?.[field];
  return typeof translated === 'string' && translated.trim() ? translated : base;
}

function languageOf(tag: string): string {
  return tag.split('-')[0].toLowerCase();
}

/**
 * The menu locale to show for a device's preferred languages: an exact match first, then the same
 * language (`en-US` -> `en`), otherwise `fallback`.
 */
export function pickMenuLocale(
  preferred: readonly string[],
  available: readonly string[],
  fallback: string,
): string {
  for (const raw of preferred) {
    const tag = canonicalMenuLocale(raw);
    if (!tag) continue;
    const exact = available.find((locale) => locale.toLowerCase() === tag.toLowerCase());
    if (exact) return exact;
    const sameLanguage = available.find((locale) => languageOf(locale) === languageOf(tag));
    if (sameLanguage) return sameLanguage;
  }
  return fallback;
}

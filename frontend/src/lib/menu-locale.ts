import {
  localizedMenuText,
  type MenuTranslations,
  type MenuTranslationText,
} from '@shared/menu-translations';
import { isLanguage, type Language } from '@/lib/i18n/languages';

export interface MenuLanguages {
  base_locale: string;
  locales: string[];
}

type Translatable = {
  name: string;
  description?: string | null;
  variant_group_name?: string | null;
  translations?: MenuTranslations | null;
};

function localize<T>(row: T, locale: string, base: string): T {
  if (!row || typeof row !== 'object') return row;
  const source = row as unknown as Translatable;
  if (locale === base || !source.translations?.[locale]) return row;
  const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
  for (const field of [
    'name',
    'description',
    'variant_group_name',
  ] as (keyof MenuTranslationText)[]) {
    if (field in copy) copy[field] = localizedMenuText(source, field, locale, base);
  }
  return copy as T;
}

type CategoryLike = { children?: unknown[] };
type ProductLike = {
  category?: unknown;
  variants?: unknown[] | null;
  addon_groups?: Array<{ addons?: unknown[] }> | null;
};

/** The guest menu in `locale`, falling back to the base text for anything not translated. */
export function localizeMenu<C extends CategoryLike, P extends ProductLike>(
  categories: C[],
  products: P[],
  locale: string,
  base: string,
): { categories: C[]; products: P[] } {
  if (!locale || locale === base) return { categories, products };
  const category = (row: C): C => {
    const localized = localize(row, locale, base);
    return Array.isArray(row.children)
      ? { ...localized, children: (row.children as C[]).map(category) }
      : localized;
  };
  return {
    categories: categories.map(category),
    products: products.map((product) => ({
      ...localize(product, locale, base),
      category: product.category ? localize(product.category, locale, base) : product.category,
      variants: Array.isArray(product.variants)
        ? product.variants.map((variant) => localize(variant, locale, base))
        : product.variants,
      addon_groups: Array.isArray(product.addon_groups)
        ? product.addon_groups.map((group) => ({
            ...localize(group, locale, base),
            addons: Array.isArray(group.addons)
              ? group.addons.map((addon) => localize(addon, locale, base))
              : group.addons,
          }))
        : product.addon_groups,
    })),
  };
}

/** Languages a guest can switch between: the menu's own, its translations, then the UI languages. */
export function guestMenuLocaleOptions(menu: MenuLanguages | null | undefined): string[] {
  if (!menu?.locales.length) return [];
  return [...new Set([menu.base_locale, ...menu.locales, 'th', 'en'])];
}

/** The UI language that goes with a menu locale; menus in other languages keep English buttons. */
export function uiLanguageForMenuLocale(locale: string): Language {
  const language = locale.split('-')[0].toLowerCase();
  return isLanguage(language) ? language : 'en';
}

/** Short badge text for a language the app has no flag for, e.g. "中" or "MS". */
export function menuLocaleBadge(locale: string): string {
  try {
    const native = new Intl.DisplayNames([locale], { type: 'language' }).of(locale);
    if (native && /[^\u0000-ɏ]/.test(native[0])) return native[0];
  } catch {}
  return locale.split('-')[0].toUpperCase();
}

export function menuLocaleName(locale: string): string {
  try {
    return new Intl.DisplayNames([locale], { type: 'language' }).of(locale) ?? locale;
  } catch {
    return locale;
  }
}

import { createHash, randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getSettingValue, now, upsertSettings } from '../db';
import {
  MAX_MENU_LOCALES,
  canonicalMenuLocale,
  type MenuTranslationText,
} from '../../shared/menu-translations';

export const MENU_ENTITIES = {
  product: {
    table: 'product_translations',
    key: 'product_id',
    source: 'products',
    fields: ['name', 'description', 'variant_group_name'],
  },
  variant: {
    table: 'product_variant_translations',
    key: 'variant_id',
    source: 'product_variants',
    fields: ['name'],
  },
  category: {
    table: 'category_translations',
    key: 'category_id',
    source: 'categories',
    fields: ['name', 'description'],
  },
  modifier_group: {
    table: 'modifier_group_translations',
    key: 'addon_group_id',
    source: 'addon_groups',
    fields: ['name', 'description'],
  },
  modifier_option: {
    table: 'modifier_option_translations',
    key: 'addon_id',
    source: 'addons',
    fields: ['name'],
  },
} as const;

export type MenuEntity = keyof typeof MENU_ENTITIES;
type Field = keyof MenuTranslationText;
type TextFields = Partial<Record<Field, string | null>>;

const FIELD_LIMITS: Record<Field, number> = {
  name: 200,
  description: 2000,
  variant_group_name: 100,
};
const MENU_LOCALES_KEY = 'menu_locales';
const MENU_BASE_LOCALE_KEY = 'menu_base_locale';

export function isMenuEntity(value: unknown): value is MenuEntity {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(MENU_ENTITIES, value);
}

/** The menu's own language; it stays put when the staff switch the UI language. */
export function menuBaseLocale(): string {
  return (
    canonicalMenuLocale(getSettingValue(MENU_BASE_LOCALE_KEY)) ??
    canonicalMenuLocale(getSettingValue('language')) ??
    'en'
  );
}

/** The extra languages the store translates its menu into. */
export function menuLocales(): string[] {
  try {
    const parsed: unknown = JSON.parse(getSettingValue(MENU_LOCALES_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    const base = menuBaseLocale();
    const locales = parsed.map(canonicalMenuLocale).filter((l): l is string => !!l && l !== base);
    return [...new Set(locales)].slice(0, MAX_MENU_LOCALES);
  } catch {
    return [];
  }
}

export function menuLanguageSettings(): { base_locale: string; locales: string[] } {
  return { base_locale: menuBaseLocale(), locales: menuLocales() };
}

export function saveMenuLocales(input: unknown): { ok: true } | { ok: false; error: string } {
  if (!Array.isArray(input)) return { ok: false, error: 'locales must be a list' };
  const base = menuBaseLocale();
  const locales: string[] = [];
  for (const raw of input) {
    const locale = canonicalMenuLocale(raw);
    if (!locale) return { ok: false, error: 'Invalid language code' };
    if (locale !== base && !locales.includes(locale)) locales.push(locale);
  }
  if (locales.length > MAX_MENU_LOCALES) {
    return { ok: false, error: `At most ${MAX_MENU_LOCALES} menu languages` };
  }
  upsertSettings({ [MENU_BASE_LOCALE_KEY]: base, [MENU_LOCALES_KEY]: JSON.stringify(locales) });
  return { ok: true };
}

/** Fingerprint of the base text a translation was written from; a change marks it for review. */
export function menuSourceHash(entity: MenuEntity, source: TextFields): string {
  const values = MENU_ENTITIES[entity].fields.map((field) => (source[field] ?? '').trim());
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

function sourceRow(db: Database.Database, entity: MenuEntity, id: string): TextFields | undefined {
  const { source, fields } = MENU_ENTITIES[entity];
  const deleted = source === 'products' || source === 'categories' ? ' AND deleted_at IS NULL' : '';
  return db.prepare(`SELECT ${fields.join(', ')} FROM ${source} WHERE id = ?${deleted}`).get(id) as
    | TextFields
    | undefined;
}

export interface MenuTranslationRow {
  id: string;
  parent_id: string | null;
  source: TextFields;
  translation:
    | (TextFields & { status: 'draft' | 'published'; stale: boolean; updated_at: string | null })
    | null;
}

const LIST_QUERIES: Record<MenuEntity, string> = {
  category: `SELECT id, parent_id, name, description FROM categories
             WHERE deleted_at IS NULL ORDER BY sort_order, name`,
  product: `SELECT id, category_id AS parent_id, name, description, variant_group_name FROM products
            WHERE deleted_at IS NULL ORDER BY sort_order, name`,
  variant: `SELECT v.id, v.product_id AS parent_id, v.name FROM product_variants v
            JOIN products p ON p.id = v.product_id AND p.deleted_at IS NULL
            ORDER BY p.sort_order, p.name, v.sort_order, v.name`,
  modifier_group: `SELECT id, NULL AS parent_id, name, description FROM addon_groups
                   ORDER BY sort_order, name`,
  modifier_option: `SELECT id, addon_group_id AS parent_id, name FROM addons
                    ORDER BY addon_group_id, sort_order, name`,
};

/** Every menu row with its base text and its translation in `locale`, if any. */
export function listMenuTranslations(
  db: Database.Database,
  locale: string,
): Record<MenuEntity, MenuTranslationRow[]> {
  const result = {} as Record<MenuEntity, MenuTranslationRow[]>;
  for (const entity of Object.keys(MENU_ENTITIES) as MenuEntity[]) {
    const { table, key, fields } = MENU_ENTITIES[entity];
    const translations = new Map(
      (
        db
          .prepare(
            `SELECT ${key} AS ref, ${fields.join(', ')}, status, source_hash, updated_at
             FROM ${table} WHERE locale = ?`,
          )
          .all(locale) as Array<Record<string, any>>
      ).map((row) => [row.ref, row]),
    );
    result[entity] = (db.prepare(LIST_QUERIES[entity]).all() as Array<Record<string, any>>).map(
      (row) => {
        const source = Object.fromEntries(fields.map((f) => [f, row[f] ?? null])) as TextFields;
        const found = translations.get(row.id);
        return {
          id: row.id,
          parent_id: row.parent_id ?? null,
          source,
          translation: found
            ? {
                ...(Object.fromEntries(fields.map((f) => [f, found[f] ?? null])) as TextFields),
                status: found.status,
                stale: found.source_hash !== menuSourceHash(entity, source),
                updated_at: found.updated_at ?? null,
              }
            : null,
        };
      },
    );
  }
  return result;
}

export type SaveTranslationResult = { ok: true } | { ok: false; status: 400 | 404; error: string };

/** Saves one translation, stamping it against the current base text. */
export function saveMenuTranslation(
  db: Database.Database,
  entity: MenuEntity,
  id: string,
  locale: string,
  body: Record<string, unknown>,
): SaveTranslationResult {
  if (locale === menuBaseLocale()) {
    return { ok: false, status: 400, error: 'The base language is edited on the menu item itself' };
  }
  const { table, key, fields } = MENU_ENTITIES[entity];
  const values: TextFields = {};
  for (const field of fields) {
    const raw = body[field];
    if (raw !== undefined && raw !== null && typeof raw !== 'string') {
      return { ok: false, status: 400, error: `${field} must be text` };
    }
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (text.length > FIELD_LIMITS[field]) {
      return { ok: false, status: 400, error: `${field} is too long` };
    }
    values[field] = text || null;
  }
  if (!values.name) return { ok: false, status: 400, error: 'A translated name is required' };
  const status = body.status === 'published' ? 'published' : 'draft';
  const source = sourceRow(db, entity, id);
  if (!source) return { ok: false, status: 404, error: 'Menu item not found' };

  db.prepare(
    `INSERT INTO ${table} (id, ${key}, locale, ${fields.join(', ')}, status, source_hash, updated_at)
     VALUES (?, ?, ?, ${fields.map(() => '?').join(', ')}, ?, ?, ?)
     ON CONFLICT(${key}, locale) DO UPDATE SET
       ${fields.map((f) => `${f} = excluded.${f}`).join(', ')},
       status = excluded.status, source_hash = excluded.source_hash, updated_at = excluded.updated_at`,
  ).run(
    randomUUID(),
    id,
    locale,
    ...fields.map((f) => values[f] ?? null),
    status,
    menuSourceHash(entity, source),
    now(),
  );
  return { ok: true };
}

export function deleteMenuTranslation(
  db: Database.Database,
  entity: MenuEntity,
  id: string,
  locale: string,
): void {
  const { table, key } = MENU_ENTITIES[entity];
  db.prepare(`DELETE FROM ${table} WHERE ${key} = ? AND locale = ?`).run(id, locale);
}

type PublishedMaps = Record<MenuEntity, Map<string, Record<string, MenuTranslationText>>>;

/** Published translations in the store's menu languages, keyed by entity and row id. */
function publishedTranslations(db: Database.Database, locales: string[]): PublishedMaps {
  const maps = {} as PublishedMaps;
  const placeholders = locales.map(() => '?').join(', ');
  for (const entity of Object.keys(MENU_ENTITIES) as MenuEntity[]) {
    const { table, key, fields } = MENU_ENTITIES[entity];
    const map = new Map<string, Record<string, MenuTranslationText>>();
    const rows = db
      .prepare(
        `SELECT ${key} AS ref, locale, ${fields.join(', ')} FROM ${table}
         WHERE status = 'published' AND locale IN (${placeholders})`,
      )
      .all(...locales) as Array<Record<string, any>>;
    for (const row of rows) {
      const text: MenuTranslationText = { name: row.name };
      for (const field of fields) if (field !== 'name' && row[field]) text[field] = row[field];
      const byLocale = map.get(row.ref) ?? {};
      byLocale[row.locale] = text;
      map.set(row.ref, byLocale);
    }
    maps[entity] = map;
  }
  return maps;
}

type Row = Record<string, any>;

/** Adds published `translations` to a guest menu's categories, products, variants and add-ons. */
export function attachMenuTranslations<T extends { categories: Row[]; products: Row[] }>(
  db: Database.Database,
  menu: T,
): T {
  const locales = menuLocales();
  if (locales.length === 0) return menu;
  const maps = publishedTranslations(db, locales);
  const tag = (row: Row | null | undefined, entity: MenuEntity): Row | null | undefined => {
    if (!row || typeof row !== 'object') return row;
    const translations = maps[entity].get(String(row.id));
    return translations ? { ...row, translations } : row;
  };
  const category = (row: Row): Row => {
    const tagged = tag(row, 'category') as Row;
    return Array.isArray(tagged.children)
      ? { ...tagged, children: tagged.children.map(category) }
      : tagged;
  };
  return {
    ...menu,
    categories: menu.categories.map(category),
    products: menu.products.map((product) => ({
      ...(tag(product, 'product') as Row),
      category: product.category ? tag(product.category, 'category') : product.category,
      variants: Array.isArray(product.variants)
        ? product.variants.map((variant: Row) => tag(variant, 'variant'))
        : product.variants,
      addon_groups: Array.isArray(product.addon_groups)
        ? product.addon_groups.map((group: Row) => ({
            ...(tag(group, 'modifier_group') as Row),
            addons: Array.isArray(group.addons)
              ? group.addons.map((addon: Row) => tag(addon, 'modifier_option'))
              : group.addons,
          }))
        : product.addon_groups,
    })),
  };
}

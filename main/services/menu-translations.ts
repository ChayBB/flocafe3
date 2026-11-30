import { createHash, randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import {
  itemLine,
  optionsNote,
  withoutOptionsNote,
  type NamedOption,
} from '../../shared/item-line';
import { parseVariantSelection } from '../printers/formatting-helpers';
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
  const available = publishedTranslations(db, [locale]);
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
        const inherited = available[entity].get(String(row.id))?.[locale];
        const found =
          translations.get(row.id) ??
          (inherited
            ? {
                ...inherited,
                status: 'published',
                source_hash: menuSourceHash(entity, source),
                updated_at: null,
              }
            : undefined);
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
      const byLocale = map.get(String(row.ref)) ?? {};
      byLocale[row.locale] = text;
      map.set(String(row.ref), byLocale);
    }
    maps[entity] = map;
  }
  for (const entity of ['variant', 'modifier_option'] as const) {
    const { table, key } = MENU_ENTITIES[entity];
    const sources = db.prepare(LIST_QUERIES[entity]).all() as { id: string; name: string }[];
    const sourceById = new Map(sources.map((row) => [String(row.id), row]));
    const translations = db
      .prepare(`SELECT ${key} AS ref, locale, name, status, source_hash FROM ${table}
      WHERE locale IN (${placeholders})`)
      .all(...locales) as {
      ref: string;
      locale: string;
      name: string;
      status: string;
      source_hash: string;
    }[];
    const own = new Set(translations.map((row) => JSON.stringify([String(row.ref), row.locale])));
    const reusable = new Map<string, string | null>();
    const nameKey = (name: string, locale: string) =>
      JSON.stringify([name.normalize('NFC').trim(), locale]);
    for (const row of translations) {
      const source = sourceById.get(String(row.ref));
      if (
        !source ||
        row.status !== 'published' ||
        row.source_hash !== menuSourceHash(entity, { name: source.name })
      )
        continue;
      const key = nameKey(source.name, row.locale);
      reusable.set(key, !reusable.has(key) || reusable.get(key) === row.name ? row.name : null);
    }
    for (const source of sources)
      for (const locale of locales) {
        if (own.has(JSON.stringify([String(source.id), locale]))) continue;
        const name = reusable.get(nameKey(source.name, locale));
        if (!name) continue;
        const byLocale = maps[entity].get(String(source.id)) ?? {};
        byLocale[locale] = { name };
        maps[entity].set(String(source.id), byLocale);
      }
  }
  return maps;
}

type Row = Record<string, any>;

/** Remove a generated note written with the translated variant instead of its sale snapshot. */
export function stripTranslatedVariantNotes<T extends Row>(db: Database.Database, items: T[]): T[] {
  const variantIds = items.map((item) => {
    if (!item.special_instructions) return null;
    const variant = parseVariantSelection(item.variant_selection) as { id?: string } | null;
    return variant?.id ?? item.variant_id ?? null;
  });
  const ids = [...new Set(variantIds.filter(Boolean))];
  if (ids.length === 0) return items;
  const translations = db
    .prepare(
      `SELECT variant_id, name FROM product_variant_translations
       WHERE status = 'published' AND variant_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(ids)) as { variant_id: string; name: string }[];
  const names = new Map<string, string[]>();
  for (const { variant_id, name } of translations) {
    const labels = names.get(variant_id) ?? [];
    labels.push(name);
    names.set(variant_id, labels);
  }
  return items.map((item, index) => {
    const note = String(item.special_instructions ?? '').trim();
    for (const label of names.get(variantIds[index]) ?? []) {
      const cleaned = withoutOptionsNote(note, optionsNote(label, item.addons));
      if (cleaned !== note) return { ...item, special_instructions: cleaned };
    }
    return item;
  });
}

/** Presentation-only menu translation; never rewrites sale snapshots or amounts. */
export function translateOrderMenuItems(db: Database.Database, items: Row[], locale: string) {
  const base = menuBaseLocale();
  const maps = publishedTranslations(db, [locale]);
  let missing = false;
  const nameFor = (entity: MenuEntity, id: unknown, original: string) => {
    if (locale === base) return original;
    const translated = maps[entity].get(String(id))?.[locale]?.name;
    if (!translated) missing = true;
    return translated || original;
  };
  const translated = items.map((item) => {
    const variant = parseVariantSelection(item.variant_selection) as {
      id?: string;
      name?: string | null;
    } | null;
    const originalNote = itemLine(
      item.product_name,
      variant,
      item.addons,
      item.special_instructions,
    ).instructions;
    return {
      ...item,
      product_name: nameFor('product', item.product_id, item.product_name),
      variant_selection: variant
        ? {
            ...variant,
            name: nameFor('variant', variant.id ?? item.variant_id, variant.name ?? ''),
          }
        : null,
      addons: (item.addons ?? []).map((addon: Row) => ({
        ...addon,
        name: nameFor('modifier_option', addon.id, addon.name),
      })),
      special_instructions: originalNote,
    };
  });
  return { items: translated, missing };
}

/** Kitchen display names only; financial and stored order snapshots stay authoritative. */
export function attachKdsMenuNames(db: Database.Database, items: Row[]): Row[] {
  const base = menuBaseLocale();
  const locales = [
    ...new Set([
      'th',
      ...items.map((item) => canonicalMenuLocale(item.customer_menu_locale) ?? base),
    ]),
  ];
  const maps = publishedTranslations(db, locales);
  return items.map((item) => {
    const locale = canonicalMenuLocale(item.customer_menu_locale) ?? base;
    const variant = parseVariantSelection(item.variant_selection) as {
      id?: string;
      name?: string | null;
    } | null;
    const nameFor = (entity: MenuEntity, id: unknown, original: string, target: string) =>
      target === base ? original : maps[entity].get(String(id))?.[target]?.name || original;
    const lineFor = (target: string) =>
      itemLine(
        nameFor('product', item.product_id, item.product_name, target),
        variant
          ? { name: nameFor('variant', variant.id ?? item.variant_id, variant.name ?? '', target) }
          : null,
        (item.addons ?? []).map((addon: NamedOption & { id?: unknown }) => ({
          ...addon,
          name: nameFor('modifier_option', addon.id, addon.name, target),
        })),
        null,
      ).name;
    return { ...item, menu_display: { thai: lineFor('th'), customer: lineFor(locale), locale } };
  });
}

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

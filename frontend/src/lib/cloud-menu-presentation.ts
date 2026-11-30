import { localizeMenu } from '@/lib/menu-locale';
import type { MenuTranslations } from '@shared/menu-translations';
import type { AddonGroup, Category, Product, ProductVariant } from '@/lib/types';
import type { SmartBadgeType } from '@shared/smart-menu';

export interface CloudMenuItem {
  id: string;
  external_id?: string;
  pos_product_id?: string | null;
  pos_variant_id?: string | null;
  name: string;
  category: string | null;
  price_satang: number;
  price_unit?: 'kg' | null;
  image?: string;
  bestseller_rank?: number | null;
  smart_badge?: SmartBadgeType | null;
  addon_groups?: {
    name: string;
    kitchen_price?: true;
    description?: string;
    min: number;
    max: number | null;
    multiple: boolean;
    options: { id: string; name: string; price_satang: number }[];
  }[];
}

export interface PosMenuPresentation {
  staffUrl?: string;
  baseLocale?: string;
  categories: Category[];
  products: {
    id: string;
    name: string;
    categoryId: string | null;
    image?: string;
    tags: string[];
    description?: string | null;
    variant_group_name?: string | null;
    translations?: MenuTranslations;
    addonGroups?: {
      name: string;
      translations?: MenuTranslations;
      options: { id: string; translations?: MenuTranslations }[];
    }[];
    variants: { id?: string; name: string; sortOrder: number; translations?: MenuTranslations }[];
  }[];
  popular: string[];
}

export function presentCloudMenu(
  items: CloudMenuItem[],
  snapshot?: PosMenuPresentation,
  locale?: string,
) {
  const categories = [...(snapshot?.categories ?? [])];
  const byName = new Map(categories.map((category) => [category.name, category.id]));
  const candidates = new Map<string, CloudMenuItem[]>();
  const key = (category: string | null, name: string) => JSON.stringify([category, name]);
  const names = new Map(categories.map((category) => [category.id, category.name]));
  const images = new Map<string, string>();
  const orderItemIds = new Map<string, string>();
  const itemById = new Map(items.map((item) => [item.id, item]));
  const products: Array<Product & { translations?: MenuTranslations }> = [];
  const used = new Set<string>();
  const claimed = new Map<string, number>();
  const add = (
    id: string,
    name: string,
    categoryId: string | null,
    lines: CloudMenuItem[],
    presentation?: PosMenuPresentation['products'][number],
  ) => {
    const base = lines.find((item) => item.price_satang > 0) ?? lines[0];
    const hasBaseIdentity =
      base.external_id === id || (base.pos_product_id === id && !base.pos_variant_id);
    const sourceVariant = (item: CloudMenuItem) =>
      presentation?.variants.find(
        (variant) =>
          variant.id &&
          (variant.id === item.pos_variant_id || item.external_id === `variant:${variant.id}`),
      );
    const variants: ProductVariant[] =
      lines.length > 1 || (!hasBaseIdentity && base.name !== name)
        ? lines.map((item, sort_order) => ({
            id: item.id,
            product_id: id,
            name: sourceVariant(item)?.name ?? (item.name.slice(name.length + 3) || item.name),
            translations:
              sourceVariant(item)?.translations ??
              presentation?.variants.find(
                (variant) => variant.name === (item.name.slice(name.length + 3) || item.name),
              )?.translations,
            price: item.price_satang / 100,
            sort_order,
            is_active: true,
            track_inventory: false,
            stock_quantity: 0,
            sku: null,
            barcode: null,
            online_price: null,
            cost_price: null,
            low_stock_threshold: null,
            inventory_product_id: null,
            inventory_deduction_quantity: null,
            recipe_multiplier: 1,
          }))
        : [];
    const addon_groups: AddonGroup[] = (base.addon_groups ?? []).map((group, sort_order) => {
      const groupId = `${base.id}:${sort_order}`;
      const matchingGroups =
        presentation?.addonGroups?.filter(
          (entry) =>
            entry.name === group.name ||
            group.options.some((option) =>
              entry.options.some((candidate) => candidate.id === option.id),
            ),
        ) ?? [];
      const text = matchingGroups.length === 1 ? matchingGroups[0] : undefined;
      return {
        id: groupId,
        name: group.name,
        translations: text?.translations,
        description: group.description ?? null,
        kitchen_price: group.kitchen_price ?? false,
        is_required: group.min > 0,
        min_selection: group.min,
        max_selection: group.max ?? 0,
        allow_multiple_quantities: group.multiple,
        sort_order,
        is_active: true,
        addons: group.options.map((option, sort_order) => ({
          id: option.id,
          addon_group_id: groupId,
          name: option.name,
          translations: text?.options.find((entry) => entry.id === option.id)?.translations,
          price: option.price_satang / 100,
          is_active: true,
          sort_order,
          track_inventory: false,
          stock_quantity: 0,
          low_stock_threshold: 0,
        })),
      };
    });
    const cloudImage = lines.find((item) => item.image)?.image;
    const image = cloudImage ? `/api/v1/menu-images/${cloudImage}` : presentation?.image;
    if (image) images.set(id, image);
    orderItemIds.set(id, base.id);
    const bestsellerRank = lines.find((item) =>
      Number.isInteger(item.bestseller_rank),
    )?.bestseller_rank;
    const smartBadge = lines.find((item) => item.smart_badge)?.smart_badge;
    products.push({
      id,
      name,
      translations: presentation?.translations,
      variant_group_name: presentation?.variant_group_name,
      ...(bestsellerRank ? { bestseller_rank: bestsellerRank } : {}),
      ...(smartBadge ? { smart_badge: smartBadge } : {}),
      category_id: categoryId,
      price: base.price_satang / 100,
      price_unit: base.price_unit ?? null,
      variants,
      addon_groups,
      tags: presentation?.tags ?? null,
      has_image: Boolean(image),
      is_active: true,
      sale_unit: 'each',
      allow_fractional_quantity: false,
      weight_precision: 0,
      sku: null,
      barcode: null,
      description: presentation?.description ?? null,
      cost: null,
      tax_type: 'none',
      tax_rate: 0,
      track_inventory: false,
      stock_quantity: 0,
      low_stock_threshold: null,
      available_online: true,
      updated_at: '',
      modifiers: null,
      sort_order: products.length,
    });
  };

  for (const item of items) {
    candidates.set(`id:${item.id}`, [item]);
    const match = key(item.category ?? null, item.name);
    const group = candidates.get(match) ?? [];
    group.push(item);
    candidates.set(match, group);
    if (item.category && !byName.has(item.category)) {
      const id = `cloud:${item.category}`;
      byName.set(item.category, id);
      categories.push({
        id,
        name: item.category,
        slug: id,
        description: null,
        parent_id: null,
        sort_order: categories.length,
        is_active: true,
        color: null,
        icon: null,
      });
    }
  }
  // The Cloud names a variant "Product – Variant"; a snapshot older than the variant still groups it.
  const variantKeys = (category: string | null, name: string) =>
    items
      .filter(
        (item) =>
          ((item.category ?? null) === category || item.category == null) &&
          item.name.startsWith(`${name} – `),
      )
      .map((item) => key(item.category ?? null, item.name));
  const matchingKey = (category: string | null, name: string) => {
    const exact = key(category, name);
    return candidates.has(exact) ? exact : key(null, name);
  };
  const entries = (product: PosMenuPresentation['products'][number]) => {
    const category = names.get(product.categoryId ?? '') ?? null;
    const identified = items.filter(
      (item) =>
        item.pos_product_id === product.id ||
        item.external_id === product.id ||
        product.variants.some(
          (variant) =>
            variant.id &&
            (item.pos_variant_id === variant.id || item.external_id === `variant:${variant.id}`),
        ),
    );
    if (identified.length) return identified.map((item) => `id:${item.id}`);
    if (product.variants.length) {
      const variants = product.variants.map((variant) =>
        matchingKey(category, `${product.name} – ${variant.name}`),
      );
      if (variants.some((match) => candidates.has(match))) return variants;
    }
    const plain = matchingKey(category, product.name);
    if (candidates.has(plain)) return [plain];
    const variants = variantKeys(category, product.name);
    return variants.length ? [...new Set(variants)] : [plain];
  };
  for (const product of snapshot?.products ?? []) {
    for (const match of entries(product)) claimed.set(match, (claimed.get(match) ?? 0) + 1);
  }
  for (const product of snapshot?.products ?? []) {
    const lines = entries(product).flatMap((match) => {
      const found = candidates.get(match);
      return found?.length === 1 && claimed.get(match) === 1 ? found : [];
    });
    if (!lines.length) continue;
    const groups = new Set(
      lines
        .filter((item) => item.price_satang > 0)
        .map((item) => JSON.stringify(item.addon_groups ?? [])),
    );
    if (groups.size > 1) continue;
    lines.forEach((item) => used.add(item.id));
    add(product.id, product.name, product.categoryId, lines, product);
  }
  // Dishes missing from the snapshot group their variants by the "Product – Variant" name.
  const leftover = new Map<string, CloudMenuItem[]>();
  for (const item of items) {
    if (used.has(item.id)) continue;
    const cut = item.name.indexOf(' – ');
    const base = cut > 0 ? item.name.slice(0, cut) : item.name;
    const match = key(item.category ?? null, base);
    leftover.set(match, [...(leftover.get(match) ?? []), item]);
  }
  for (const [match, lines] of leftover) {
    const [category, base] = JSON.parse(match) as [string | null, string];
    const groups = new Set(
      lines
        .filter((item) => item.price_satang > 0)
        .map((item) => JSON.stringify(item.addon_groups ?? [])),
    );
    const grouped =
      lines.length > 1 && lines.every((item) => item.name !== base) && groups.size <= 1;
    for (const line of grouped ? [lines] : lines.map((item) => [item])) {
      const name = grouped ? base : line[0].name;
      const matchingSources =
        snapshot?.products.filter(
          (product) =>
            product.name === name &&
            (category === null || names.get(product.categoryId ?? '') === category),
        ) ?? [];
      add(
        line[0].id,
        name,
        byName.get(category ?? '') ?? null,
        line,
        matchingSources.length === 1 ? matchingSources[0] : undefined,
      );
    }
  }
  const shown = locale
    ? localizeMenu(categories, products, locale, snapshot?.baseLocale ?? 'th')
    : { categories, products };
  const shownItems = new Map(itemById);
  for (const product of shown.products) {
    const lines = product.variants?.length
      ? product.variants
      : [{ id: orderItemIds.get(product.id), name: '' }];
    for (const variant of lines) {
      const item = variant.id ? itemById.get(variant.id) : undefined;
      if (!item) continue;
      shownItems.set(item.id, {
        ...item,
        name: variant.name ? `${product.name} – ${variant.name}` : product.name,
        addon_groups: item.addon_groups?.map((group, index) => ({
          ...group,
          name: product.addon_groups?.[index]?.name ?? group.name,
          options: group.options.map((option) => ({
            ...option,
            name:
              product.addon_groups?.[index]?.addons?.find((addon) => addon.id === option.id)
                ?.name ?? option.name,
          })),
        })),
      });
    }
  }
  return { ...shown, images, itemById: shownItems, orderItemIds };
}

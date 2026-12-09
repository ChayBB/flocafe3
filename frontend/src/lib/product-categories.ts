import type { Product } from './types';

/** True when the product belongs to the category directly or through an extra menu placement. */
export function productInCategory(
  product: Pick<Product, 'category_id' | 'extra_category_ids'>,
  categoryId: string | number | null | undefined,
): boolean {
  if (categoryId == null || categoryId === '') return false;
  const id = String(categoryId);
  if (product.category_id != null && String(product.category_id) === id) return true;
  return (product.extra_category_ids ?? []).some((extra) => String(extra) === id);
}

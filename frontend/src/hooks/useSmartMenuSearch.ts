'use client';

import { useCallback, useMemo } from 'react';
import {
  buildSearchIndex,
  searchMenu,
  type DictionaryEntry,
  type SearchHit,
  type SearchIndex,
} from '@shared/smart-search';
import type { Category, Product } from '@/lib/types';

const RESULT_LIMIT = 60;

export type SmartSearchFn = (
  query: string,
  categoryIds: ReadonlySet<string> | null,
) => SearchHit[] | null;

/**
 * Builds the menu search index whenever the loaded menu changes and returns a search function.
 * Any failure returns null so the caller falls back to the plain name filter.
 */
export function useSmartMenuSearch({
  enabled,
  products,
  categories,
  dictionary,
  boostKey,
}: {
  enabled: boolean;
  products: Product[];
  categories: Category[];
  dictionary: readonly DictionaryEntry[];
  /** "pinned ids|frequent ids|recent ids", comma separated; a tie-breaker only. */
  boostKey: string;
}): SmartSearchFn | null {
  const boostById = useMemo(() => {
    const [pinned = '', frequent = '', recent = ''] = boostKey.split('|');
    const boost = new Map<string, number>();
    for (const [ids, weight] of [
      [recent, 1],
      [frequent, 2],
      [pinned, 3],
    ] as const) {
      for (const id of ids ? ids.split(',') : []) boost.set(id, weight);
    }
    return boost;
  }, [boostKey]);
  const index = useMemo<SearchIndex | null>(() => {
    if (!enabled) return null;
    try {
      return buildSearchIndex(products, categories);
    } catch (error) {
      console.error('[smart-search] index build failed; using the plain name filter', error);
      return null;
    }
  }, [enabled, products, categories]);

  const search = useCallback<SmartSearchFn>(
    (query, categoryIds) => {
      if (!index) return null;
      try {
        return searchMenu(index, query, {
          dictionary,
          categoryIds,
          limit: RESULT_LIMIT,
          boost: (id) => boostById.get(id) ?? 0,
        });
      } catch (error) {
        console.error('[smart-search] search failed; using the plain name filter', error);
        return null;
      }
    },
    [index, dictionary, boostById],
  );
  return index ? search : null;
}

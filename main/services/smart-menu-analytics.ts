import type { getDatabase } from '../db';
import { getDatabase as database } from '../db';
import {
  parseStoredSmartMenuSettings,
  SMART_MENU_SETTINGS_KEY,
  type SmartMenuSettings,
} from '../../shared/smart-menu';
import { aggregateNetSales, basketLines, salesWindow, type BasketLine } from './sales-analytics';

type Db = ReturnType<typeof getDatabase>;

export interface TrendingItem {
  product_id: string;
  category_id: string | null;
  rank: number;
  current_quantity: number;
  previous_quantity: number;
  growth_percent: number;
}

export interface FbtPair {
  product_id: string;
  related_product_id: string;
  rank: number;
  pair_count: number;
  support: number;
  confidence: number;
  lift: number;
}

export function readSmartMenuSettings(db: Db = database()): SmartMenuSettings {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(SMART_MENU_SETTINGS_KEY) as { value: string | null } | undefined;
  return parseStoredSmartMenuSettings(row?.value);
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Items whose last-window sales grew by the minimum percentage over the window before it, with
 * both windows above their minimums. Ranked per category by growth, then sales, then item ID.
 */
export function computeTrending(
  db: Db,
  settings: SmartMenuSettings['trending'],
  today?: string,
): TrendingItem[] {
  const current = salesWindow(db, settings.lookbackDays, today);
  const previous = salesWindow(db, settings.lookbackDays, today, settings.lookbackDays);
  const before = new Map(
    aggregateNetSales(db, previous.start, previous.end).map((row) => [
      row.product_id,
      row.net_quantity,
    ]),
  );
  const buckets = new Map<string, TrendingItem[]>();
  for (const row of aggregateNetSales(db, current.start, current.end)) {
    const previousQuantity = before.get(row.product_id) ?? 0;
    if (previousQuantity < settings.minimumPreviousQuantity) continue;
    if (row.net_quantity < settings.minimumCurrentQuantity) continue;
    const growth = ((row.net_quantity - previousQuantity) / previousQuantity) * 100;
    if (growth < settings.minimumGrowthPercent) continue;
    const key = row.category_id ?? '';
    const bucket = buckets.get(key) ?? [];
    bucket.push({
      product_id: row.product_id,
      category_id: row.category_id,
      rank: 0,
      current_quantity: row.net_quantity,
      previous_quantity: previousQuantity,
      growth_percent: Math.round(growth * 100) / 100,
    });
    buckets.set(key, bucket);
  }
  const ranked: TrendingItem[] = [];
  for (const bucket of buckets.values()) {
    bucket.sort(
      (a, b) =>
        b.growth_percent - a.growth_percent ||
        b.current_quantity - a.current_quantity ||
        byId(a.product_id, b.product_id),
    );
    bucket.slice(0, settings.maximumRank).forEach((item, index) => {
      ranked.push({ ...item, rank: index + 1 });
    });
  }
  return ranked;
}

/**
 * Pairwise market-basket analysis over paid baskets. Each item counts once per basket; a pair is
 * kept in each direction that clears count, support, confidence and lift, and each source keeps
 * its best links by lift, then confidence, then count, then item ID.
 */
export function minePairs(
  lines: BasketLine[],
  settings: SmartMenuSettings['frequentlyBoughtTogether'],
): { basketCount: number; pairs: FbtPair[] } {
  const excludedProducts = new Set(settings.excludedProductIds);
  const excludedCategories = new Set(settings.excludedCategoryIds);
  const baskets = new Map<string, Set<string>>();
  for (const line of lines) {
    const basket = baskets.get(line.order_id) ?? new Set<string>();
    baskets.set(line.order_id, basket);
    if (excludedProducts.has(line.product_id)) continue;
    if (line.category_id !== null && excludedCategories.has(line.category_id)) continue;
    basket.add(line.product_id);
  }
  const basketCount = baskets.size;
  if (!basketCount) return { basketCount, pairs: [] };
  const itemCounts = new Map<string, number>();
  const pairCounts = new Map<string, number>();
  for (const basket of baskets.values()) {
    const items = [...basket].sort(byId);
    for (const item of items) itemCounts.set(item, (itemCounts.get(item) ?? 0) + 1);
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const key = `${items[i]}\u0000${items[j]}`;
        pairCounts.set(key, (pairCounts.get(key) ?? 0) + 1);
      }
    }
  }
  const bySource = new Map<string, FbtPair[]>();
  for (const [key, count] of pairCounts) {
    if (count < settings.minimumPairCount) continue;
    const support = count / basketCount;
    if (support < settings.minimumSupport) continue;
    const [a, b] = key.split('\u0000');
    for (const [source, target] of [
      [a, b],
      [b, a],
    ] as const) {
      const confidence = count / itemCounts.get(source)!;
      const lift = confidence / (itemCounts.get(target)! / basketCount);
      if (confidence < settings.minimumConfidence || lift < settings.minimumLift) continue;
      const list = bySource.get(source) ?? [];
      list.push({
        product_id: source,
        related_product_id: target,
        rank: 0,
        pair_count: count,
        support: Math.round(support * 1e6) / 1e6,
        confidence: Math.round(confidence * 1e6) / 1e6,
        lift: Math.round(lift * 1e4) / 1e4,
      });
      bySource.set(source, list);
    }
  }
  const pairs: FbtPair[] = [];
  for (const list of bySource.values()) {
    list.sort(
      (x, y) =>
        y.lift - x.lift ||
        y.confidence - x.confidence ||
        y.pair_count - x.pair_count ||
        byId(x.related_product_id, y.related_product_id),
    );
    list.slice(0, settings.maximumRecommendations).forEach((pair, index) => {
      pairs.push({ ...pair, rank: index + 1 });
    });
  }
  return { basketCount, pairs };
}

export function computeFrequentlyBoughtTogether(
  db: Db,
  settings: SmartMenuSettings['frequentlyBoughtTogether'],
  today?: string,
) {
  const window = salesWindow(db, settings.lookbackDays, today);
  return minePairs(basketLines(db, window.start, window.end), settings);
}

/** Writes trending and FBT rows for `runId`; called inside the snapshot transaction. */
export function writeSmartSnapshots(db: Db, runId: number, today?: string): void {
  const settings = readSmartMenuSettings(db);
  const trending =
    settings.enabled && settings.trending.enabled
      ? computeTrending(db, settings.trending, today)
      : [];
  const fbt = settings.frequentlyBoughtTogether.enabled
    ? computeFrequentlyBoughtTogether(db, settings.frequentlyBoughtTogether, today)
    : { basketCount: 0, pairs: [] };
  const insertTrending = db.prepare(
    `INSERT INTO trending_rankings
       (run_id, product_id, category_id, rank, current_quantity, previous_quantity, growth_percent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const item of trending) {
    insertTrending.run(
      runId,
      item.product_id,
      item.category_id,
      item.rank,
      item.current_quantity,
      item.previous_quantity,
      item.growth_percent,
    );
  }
  const insertPair = db.prepare(
    `INSERT INTO fbt_pairs
       (run_id, product_id, related_product_id, rank, pair_count, support, confidence, lift)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const pair of fbt.pairs) {
    insertPair.run(
      runId,
      pair.product_id,
      pair.related_product_id,
      pair.rank,
      pair.pair_count,
      pair.support,
      pair.confidence,
      pair.lift,
    );
  }
  db.prepare(
    'UPDATE bestseller_runs SET basket_count = ?, trending_count = ?, fbt_count = ? WHERE id = ?',
  ).run(fbt.basketCount, trending.length, fbt.pairs.length, runId);
  db.prepare('DELETE FROM trending_rankings WHERE run_id != ?').run(runId);
  db.prepare('DELETE FROM fbt_pairs WHERE run_id != ?').run(runId);
}

/**
 * Times smart search index builds and queries on synthetic menus. Fails only when the 1,000-menu
 * case misses its budget (P95 query 50 ms, build 500 ms); the other sizes are reported.
 *
 * Usage: npm run test:smart-search-benchmark
 */
import { buildSearchIndex, searchMenu } from '../shared/smart-search';
import { GLOBAL_SEARCH_DICTIONARY } from '../shared/smart-search-dictionary';
import { syntheticMenu } from './fixtures/smart-search-menu';

const QUERIES = [
  'ข้าวผัดหมู',
  'ข้าว ผัด หมู',
  'กะเพรา',
  'กระเพา',
  'ปลากะพง',
  'หมูกรอบ',
  'ต้มยำกุ้ง',
  'fried rice pork',
  'ขผม',
  'ผัดมู',
  'ไม่เผ็ด',
  'สูตร 42',
  'zzzz',
  'ข',
  'แกงเขียว',
];

function percentile(values: number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

let failed = false;
console.log('menus  docs   build(ms)  p50(ms)  p95(ms)  max(ms)');
for (const menus of [100, 500, 1000, 3000, 3750]) {
  const products = syntheticMenu(menus);
  const t0 = performance.now();
  const index = buildSearchIndex(products);
  const build = performance.now() - t0;
  const times: number[] = [];
  for (let round = 0; round < 5; round++) {
    for (const query of QUERIES) {
      const start = performance.now();
      searchMenu(index, query, { dictionary: GLOBAL_SEARCH_DICTIONARY, limit: 60 });
      times.push(performance.now() - start);
    }
  }
  const p95 = percentile(times, 95);
  console.log(
    [
      String(menus).padEnd(6),
      String(index.size).padEnd(6),
      build.toFixed(1).padStart(9),
      percentile(times, 50).toFixed(2).padStart(8),
      p95.toFixed(2).padStart(8),
      Math.max(...times)
        .toFixed(2)
        .padStart(8),
    ].join(' '),
  );
  if (menus === 1000 && (p95 > 50 || build > 500)) failed = true;
}
if (failed) {
  console.error('1,000-menu case missed its budget (P95 50 ms, build 500 ms)');
  process.exit(1);
}

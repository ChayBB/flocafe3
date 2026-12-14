/**
 * Staff ordering smart search: Thai normalization, variant-aware hits, dictionary rewrites,
 * ranking bands and index invalidation, against a fixture menu.
 *
 * Usage: npm run test:smart-search
 */
import {
  buildSearchIndex,
  compactSearchText,
  expandQuery,
  highlightRanges,
  normalizeSearchText,
  searchMenu,
  segmentWords,
  variantDisplayName,
  SEARCH_SCORES,
  type SearchHit,
} from '../shared/smart-search';
import {
  GLOBAL_SEARCH_DICTIONARY,
  findDictionaryDuplicates,
  normalizeDictionaryInput,
  readStoreDictionaryValue,
} from '../shared/smart-search-dictionary';
import { SEARCH_CATEGORIES, SEARCH_PRODUCTS } from './fixtures/smart-search-menu';

let failures = 0;
let passes = 0;
function check(condition: unknown, message: string): void {
  if (condition) {
    passes++;
    console.log(`  ✓ ${message}`);
  } else {
    failures++;
    console.error(`  ✗ ${message}`);
  }
}

const index = buildSearchIndex(SEARCH_PRODUCTS, SEARCH_CATEGORIES);
const dictionary = GLOBAL_SEARCH_DICTIONARY;
const search = (query: string, extra: Parameters<typeof searchMenu>[2] = {}) =>
  searchMenu(index, query, { dictionary, ...extra });
const key = (hit: SearchHit) => `${hit.productId}${hit.variantId ? `#${hit.variantId}` : ''}`;
const keys = (hits: SearchHit[]) => hits.map(key);
const top = (query: string) => (search(query)[0] ? key(search(query)[0]) : null);

console.log('\nNormalization');
check(normalizeSearchText('  ข้าว​ผัด  หมู ') === 'ข้าวผัด หมู', 'zero-width removed, spaces folded');
check(compactSearchText('ต้มยํา') === compactSearchText('ต้มยำ'), 'nikhahit + sara aa equals sara am');
check(normalizeSearchText('Fried RICE') === 'fried rice', 'English is case-insensitive');
check(compactSearchText('ข้าวผัดหมู') === 'ข้าวผัดหมู', 'Thai vowels and tone marks are kept');
check(segmentWords('ข้าวผัดหมู').join('|').includes('ข้าว'), 'Thai text is segmented into words');
check(variantDisplayName('ข้าวผัด', 'หมู') === 'ข้าวผัดหมู', 'Thai variant name joins without a space');
check(
  variantDisplayName('Fried rice', 'Pork') === 'Fried rice Pork',
  'Latin variant name joins with a space',
);

console.log('\nAcceptance S01-S20');
check(top('ข้าวผัดหมู') === 'p-fried-rice#v-fr-pork', 'S01 ข้าวผัดหมู → ข้าวผัด + หมู');
check(search('ข้าวผัดหมู')[0]?.score === SEARCH_SCORES.exactVariant, 'S01 is an exact variant match');
check(top('ข้าวผัดกุ้ง') === 'p-fried-rice#v-fr-shrimp', 'S02 ข้าวผัดกุ้ง → ข้าวผัด + กุ้ง');
check(top('ข้าว ผัด หมู') === 'p-fried-rice#v-fr-pork', 'S03 ข้าว ผัด หมู → same as S01');
check(top('ข้าวผัด หมู') === 'p-fried-rice#v-fr-pork', 'S03 ข้าวผัด หมู → same as S01');
const bass = keys(search('ปลากะพง'));
check(
  ['p-bass-fried', 'p-bass-lime', 'p-bass-3', 'p-bass-celery'].every((id) => bass.includes(id)),
  'S04 ปลากะพง → all four sea bass dishes',
);
check(top('กะพงมะนาว') === 'p-bass-lime', 'S05 กะพงมะนาว → ปลากะพงนึ่งมะนาว');
check(keys(search('กะพงมะนาว')).length === 1, 'S05 matches only the steamed lime dish');
const alias = keys(search('ปลากระพง'));
check(alias.includes('p-bass-lime') && alias.length >= 4, 'S06 ปลากระพง → sea bass via alias');
const crispy = keys(search('หมูกรอบ'));
check(
  crispy.includes('p-kale-pork') &&
    crispy.includes('p-crispy-fried') &&
    crispy.includes('p-kaphrao#v-kp-crispy'),
  'S07 หมูกรอบ → dish names and the หมูกรอบ variant',
);
check(
  keys(search('กระเพา')).some((k) => k.startsWith('p-kaphrao')),
  'S08 กระเพา → กะเพรา',
);
check(top('ขผม') === 'p-fried-rice#v-fr-pork', 'S09 ขผม → ข้าวผัดหมู via dictionary');
check(top('fried rice pork') === 'p-fried-rice#v-fr-pork', 'S10 fried rice pork → ข้าวผัดหมู');
const fishSauce = keys(search('ทอดน้ำปลา'));
check(
  fishSauce.includes('p-bass-fried') && fishSauce.includes('p-wing') && fishSauce.length === 2,
  'S11 ทอดน้ำปลา → the two fish-sauce fried dishes only',
);
check(search('พิซซ่าฮาวาย').length === 0, 'S12 no match → empty result');
check(
  !keys(search('ข้าวผัดปู')).includes('p-fried-rice#v-fr-crab'),
  'S13 inactive variant is never a result',
);
check(
  Object.keys(search('ข้าวผัดหมู')[0] ?? {}).every((field) => !/price|stock/.test(field)),
  'S14 hits carry ids only; price is read from the live menu',
);
const spicy = search('ไม่เผ็ด');
check(
  spicy.length > 0 && spicy.every((hit) => hit.matchedAddons.length > 0 && !('addonIds' in hit)),
  'S15 modifier match is shown, nothing to preselect',
);
const withoutBass = buildSearchIndex(
  SEARCH_PRODUCTS.filter((p) => p.id !== 'p-bass-lime'),
  SEARCH_CATEGORIES,
);
check(
  !keys(searchMenu(withoutBass, 'กะพงมะนาว', { dictionary })).includes('p-bass-lime'),
  'S16 deleted dish leaves the rebuilt index',
);
const otherStore = buildSearchIndex([{ id: 'x-1', name: 'สเต็กหมู', category_id: null }]);
check(
  searchMenu(otherStore, 'ปลากะพง', { dictionary }).length === 0 &&
    searchMenu(otherStore, 'สเต็ก').length === 1,
  'S17 another store index holds only its own menu',
);
check(search('ชาเย็น').length > 0, 'S18 search runs on the loaded menu with no network');
const ambiguous = search('ข้าวผัด');
check(
  ambiguous[0] &&
    key(ambiguous[0]) === 'p-fried-rice' &&
    ambiguous.every((hit) => hit.productId !== 'p-fried-rice' || hit.variantId === null),
  'S19 ข้าวผัด → the dish without guessing a variant',
);
const order = search('กะเพรา');
check(
  order[0]?.productId === 'p-kaphrao' && order[0].score > (order[order.length - 1]?.score ?? 0) - 1,
  'S20 exact name ranks first',
);
const typo = search('ข้าวผัดมู');
check(
  typo.some((hit) => hit.productId === 'p-fried-rice'),
  'S20 typo ข้าวผัดมู still finds ข้าวผัด',
);
const mixed = search('ผัดกะเพรา');
check(
  mixed.every((hit, i) => i === 0 || mixed[i - 1].score >= hit.score),
  'S20 results are ordered by score band',
);

console.log('\nMore search behavior');
check(keys(search('หมู ผัด')).includes('p-curry-pork'), 'หมู ผัด → dish with pork and stir-fry');
check(top('ต้มยํากุ้ง') === 'p-tomyum', 'ต้มยํา typed with nikhahit finds ต้มยำ');
check(top('R01') === 'p-fried-rice', 'menu code finds the dish');
check(top('thai iced') === 'p-tea', 'English translation prefix finds the dish');
check(top('ผักบุ้งไฟแดง') === 'p-morning-glory', 'alias ผักบุ้งไฟแดง → ผัดผักบุ้ง');
check(!keys(search('ข้าวผัด')).includes('p-hidden'), 'inactive dish is not indexed');
check(
  keys(search('ปลา', { categoryIds: new Set(['c-fried']) })).every((k) => k === 'p-wing'),
  'category scope keeps results inside the chosen category',
);
const boosted = searchMenu(index, 'ปลากะพง', {
  dictionary,
  boost: (id) => (id === 'p-bass-celery' ? 3 : 0),
});
check(boosted[0]?.productId === 'p-bass-celery', 'pinned/frequent boost breaks ties');
const noLift = searchMenu(index, 'กะเพรา', {
  dictionary,
  boost: (id) => (id === 'p-kale-pork' ? 100 : 0),
});
check(noLift[0]?.productId === 'p-kaphrao', 'boost never lifts a weaker match over an exact one');
check(
  new Set(keys(search('หมูกรอบ'))).size === search('หมูกรอบ').length,
  'results contain no duplicates',
);
check(
  expandQuery('ปลากะพง', dictionary).every((form) => !form.compact.includes('ปลาปลา')),
  'expansion does not double a word already present',
);
const ranges = highlightRanges('ปลากะพงนึ่งมะนาว', ['กะพง', 'มะนาว']);
check(ranges.length === 2 && ranges[0][0] === 3, 'highlight ranges map pieces back to the name');

console.log('\nDictionary validation');
check(
  normalizeDictionaryInput({ term: 'ข', synonyms: ['x'], kind: 'alias' }).ok === false,
  'short term rejected',
);
check(
  normalizeDictionaryInput({ term: 'ปลากะพง', synonyms: [], kind: 'alias' }).ok === false,
  'empty synonyms rejected',
);
check(
  normalizeDictionaryInput({ term: 'ปลากะพง', synonyms: ['seabass'], kind: 'magic' }).ok === false,
  'unknown kind rejected',
);
const ok = normalizeDictionaryInput({
  term: ' ปลากะพง ',
  synonyms: ['seabass', 'Seabass', 'ปลากะพง'],
  kind: 'alias',
});
check(
  ok.ok && ok.entry.synonyms.length === 1 && ok.entry.term === 'ปลากะพง',
  'duplicates and the term itself drop from synonyms',
);
check(
  readStoreDictionaryValue('not json').length === 0,
  'corrupt stored dictionary reads as empty',
);
check(
  findDictionaryDuplicates({ term: 'กะเพรา', synonyms: ['x1'] }, GLOBAL_SEARCH_DICTIONARY).length >
    0,
  'duplicate words are reported',
);
const storeEntry = {
  id: 'store:1',
  term: 'ข้าวผัดหมู',
  synonyms: ['ขม'],
  kind: 'abbreviation' as const,
  enabled: true,
};
check(
  top('ขม') !== 'p-fried-rice#v-fr-pork' &&
    key(searchMenu(index, 'ขม', { dictionary: [...dictionary, storeEntry] })[0]) ===
      'p-fried-rice#v-fr-pork',
  'a store entry takes effect only once added',
);
check(
  searchMenu(index, 'ขม', { dictionary: [...dictionary, { ...storeEntry, enabled: false }] })[0]
    ?.variantId !== 'v-fr-pork',
  'a disabled entry has no effect',
);

console.log(`\n${passes} passed, ${failures} failed`);
if (failures > 0) process.exit(1);

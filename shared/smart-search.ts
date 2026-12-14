/**
 * Menu search for staff ordering: Thai-aware matching over menu names, variant options, add-ons,
 * categories and a food dictionary. The index is derived from the loaded menu and holds ids only;
 * prices, stock and availability always come from the live menu rows.
 */

export const SEARCH_SCORES = {
  exactVariant: 100,
  exact: 95,
  alias: 90,
  tokens: 85,
  option: 80,
  partial: 70,
  fuzzy: 50,
} as const;

export const DICTIONARY_KINDS = [
  'synonym',
  'alias',
  'misspelling',
  'abbreviation',
  'english',
  'ingredient',
  'cooking_method',
] as const;
export type DictionaryKind = (typeof DICTIONARY_KINDS)[number];

/** Kinds that only rewrite the listed words into the term, never the term back into them. */
const ONE_WAY_KINDS: ReadonlySet<DictionaryKind> = new Set(['misspelling', 'abbreviation']);

export interface DictionaryEntry {
  id: string;
  term: string;
  synonyms: string[];
  kind: DictionaryKind;
  enabled: boolean;
}

type Translations = Record<
  string,
  { name?: string | null; description?: string | null } | undefined
>;

export interface SearchableVariant {
  id: string;
  name: string;
  sku?: string | null;
  is_active?: boolean;
  sort_order?: number;
  translations?: Translations | null;
}

export interface SearchableProduct {
  id: string;
  name: string;
  category_id: string | null;
  /** Extra menu placements; the product also lists and scopes under these categories. */
  extra_category_ids?: readonly string[] | null;
  sku?: string | null;
  description?: string | null;
  is_active?: boolean;
  translations?: Translations | null;
  variants?: SearchableVariant[] | null;
  addon_groups?: Array<{
    name: string;
    is_active?: boolean;
    addons?: Array<{ name: string; is_active?: boolean; translations?: Translations | null }>;
  }> | null;
}

export interface SearchableCategory {
  id: string;
  name: string;
  translations?: Translations | null;
}

interface SearchDoc {
  productId: string;
  variantId: string | null;
  order: number;
  categoryIds: string[];
  /** Compact names: the product's in every language, or "product + option" pairs for a variant. */
  names: string[];
  /** Compact option names alone (variant docs only). */
  options: string[];
  /** Compact product names alone, so a variant doc can tell which part the query hit. */
  baseNames: string[];
  addons: string[];
  /** Name, option and every searchable word joined, for piece-by-piece coverage. */
  hay: string;
  nameHay: string;
  words: string[];
  bigrams: Set<string>;
  code: string;
}

export interface SearchIndex {
  docs: SearchDoc[];
  size: number;
}

export type SearchMatchKind =
  | 'exact_variant'
  | 'exact'
  | 'alias'
  | 'tokens'
  | 'option'
  | 'partial'
  | 'fuzzy';

export interface SearchHit {
  productId: string;
  variantId: string | null;
  score: number;
  kind: SearchMatchKind;
  /** Normalized pieces of the query that matched, for highlighting. */
  pieces: string[];
  /** Add-on names (as written on the menu) the query matched; shown, never preselected. */
  matchedAddons: string[];
}

export interface SearchOptions {
  dictionary?: readonly DictionaryEntry[];
  limit?: number;
  /** Restricts results to these category ids. */
  categoryIds?: ReadonlySet<string> | null;
  /** Tie-breaker only (pinned, frequent, recent); never lifts a result into a higher score band. */
  boost?: (productId: string) => number;
}

const ZERO_WIDTH = /[\u200B-\u200D\u2060\uFEFF\u00AD]/g;
const THAI_COMBINING = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
const THAI_LEADING_VOWEL = /[\u0E40-\u0E44]/;
const LATIN_OR_DIGIT = /^[a-z0-9]+$/;

/** Lowercase, NFC, no zero-width characters, Thai sara am unified, punctuation turned to spaces. */
export function normalizeSearchText(input: string): string {
  return input
    .normalize('NFC')
    .toLowerCase()
    .replace(ZERO_WIDTH, '')
    .replace(/\u0E4D\u0E32/g, '\u0E33')
    .replace(/([\u0E48-\u0E4B])[\u0E48-\u0E4B]+/g, '$1')
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ')
    .trim();
}

export function compactSearchText(input: string): string {
  return normalizeSearchText(input).replace(/ /g, '');
}

type WordSegmenter = {
  segment: (text: string) => Iterable<{ segment: string; isWordLike?: boolean }>;
};
let segmenter: WordSegmenter | null | undefined;
function thaiSegmenter(): WordSegmenter | null {
  if (segmenter !== undefined) return segmenter;
  try {
    const Seg = (Intl as unknown as { Segmenter?: new (l: string, o: object) => WordSegmenter })
      .Segmenter;
    segmenter = Seg ? new Seg('th', { granularity: 'word' }) : null;
  } catch {
    segmenter = null;
  }
  return segmenter;
}

/** Words of normalized text; Thai runs are split with Intl.Segmenter where the runtime has it. */
export function segmentWords(text: string): string[] {
  const normalized = normalizeSearchText(text);
  if (!normalized) return [];
  const seg = thaiSegmenter();
  const words: string[] = [];
  for (const part of normalized.split(' ')) {
    if (!seg || LATIN_OR_DIGIT.test(part)) {
      words.push(part);
      continue;
    }
    for (const piece of seg.segment(part)) {
      if (piece.isWordLike !== false && piece.segment.trim()) words.push(piece.segment);
    }
  }
  return words;
}

function bigramsOf(text: string, into: Set<string> = new Set()): Set<string> {
  for (let i = 0; i < text.length - 1; i++) into.add(text.slice(i, i + 2));
  return into;
}

function namesOf(row: { name: string; translations?: Translations | null }): string[] {
  const names = [row.name];
  for (const value of Object.values(row.translations ?? {})) {
    if (value?.name) names.push(value.name);
  }
  return [...new Set(names.map(compactSearchText).filter(Boolean))];
}

/** "ข้าวผัด" + "หมู" reads "ข้าวผัดหมู"; an option that already names the dish stands alone. */
export function variantDisplayName(productName: string, variantName: string): string {
  const base = productName.trim();
  const option = variantName.trim();
  if (!option) return base;
  if (compactSearchText(option).includes(compactSearchText(base))) return option;
  const thaiJoin = /[\u0E00-\u0E7F]$/.test(base) && /^[\u0E00-\u0E7F]/.test(option);
  return thaiJoin ? `${base}${option}` : `${base} ${option}`;
}

export function buildSearchIndex(
  products: readonly SearchableProduct[],
  categories: readonly SearchableCategory[] = [],
): SearchIndex {
  const categoryNames = new Map(categories.map((c) => [String(c.id), namesOf(c)]));
  const docs: SearchDoc[] = [];
  products.forEach((product, order) => {
    if (product.is_active === false) return;
    const baseNames = namesOf(product);
    const addons: string[] = [];
    for (const group of product.addon_groups ?? []) {
      if (group.is_active === false) continue;
      for (const addon of group.addons ?? []) {
        if (addon.is_active === false) continue;
        addons.push(...namesOf(addon));
      }
    }
    const categoryIds = [
      ...new Set(
        [product.category_id, ...(product.extra_category_ids ?? [])]
          .filter((id) => id != null && id !== '')
          .map(String),
      ),
    ];
    const extra = [
      ...categoryIds.flatMap((id) => categoryNames.get(id) ?? []),
      ...addons,
      product.description ? compactSearchText(product.description) : '',
      ...Object.values(product.translations ?? {}).map((t) =>
        t?.description ? compactSearchText(t.description) : '',
      ),
    ].filter(Boolean);
    const words = [
      product.name,
      ...Object.values(product.translations ?? {}).map((t) => t?.name ?? ''),
    ]
      .flatMap((name) => normalizeSearchText(name).split(' '))
      .filter(Boolean);
    const code = compactSearchText(product.sku ?? '');
    const push = (variant: SearchableVariant | null) => {
      const options = variant ? namesOf(variant) : [];
      const names = variant
        ? [
            ...new Set(
              baseNames.flatMap((base) =>
                options.map((option) => (option.includes(base) ? option : base + option)),
              ),
            ),
          ]
        : baseNames;
      const optionWords = variant
        ? [variant.name, ...Object.values(variant.translations ?? {}).map((t) => t?.name ?? '')]
            .flatMap((name) => normalizeSearchText(name).split(' '))
            .filter(Boolean)
        : [];
      const nameHay = [...names, ...options].join('|');
      const hay = [nameHay, ...extra].join('|');
      docs.push({
        productId: String(product.id),
        variantId: variant ? String(variant.id) : null,
        order: order * 1000 + (variant ? 1 + (variant.sort_order ?? 0) : 0),
        categoryIds,
        names,
        options,
        baseNames,
        addons,
        hay,
        nameHay,
        words: [...words, ...optionWords, ...extra.flatMap((e) => e.split(' '))],
        bigrams: bigramsOf(hay),
        code: variant ? compactSearchText(variant.sku ?? '') : code,
      });
    };
    push(null);
    for (const variant of product.variants ?? []) {
      if (variant.is_active === false || !variant.name?.trim()) continue;
      push(variant);
    }
  });
  return { docs, size: docs.length };
}

interface QueryForm {
  text: string;
  compact: string;
  tokens: string[];
  viaDictionary: boolean;
}

function queryForm(text: string, viaDictionary: boolean): QueryForm {
  const normalized = normalizeSearchText(text).replace(/\s+/g, ' ');
  return {
    text: normalized,
    compact: normalized.replace(/ /g, ''),
    tokens: normalized ? normalized.split(' ') : [],
    viaDictionary,
  };
}

const MAX_QUERY_FORMS = 8;

/** The query as typed plus rewrites from the dictionary (misspellings, abbreviations, other languages). */
export function expandQuery(
  query: string,
  dictionary: readonly DictionaryEntry[] = [],
  { reverse = true }: { reverse?: boolean } = {},
): QueryForm[] {
  const first = queryForm(query, false);
  if (!first.compact) return [];
  const rules: { from: string; to: string }[] = [];
  for (const entry of dictionary) {
    if (!entry.enabled) continue;
    const term = normalizeSearchText(entry.term);
    const synonyms = entry.synonyms.map(normalizeSearchText).filter((s) => s && s !== term);
    if (!term) continue;
    for (const synonym of synonyms) rules.push({ from: synonym, to: term });
    if (reverse && !ONE_WAY_KINDS.has(entry.kind)) {
      for (const synonym of synonyms) rules.push({ from: term, to: synonym });
    }
  }
  const seen = new Set([first.compact]);
  const forms = [first];
  for (let i = 0; i < forms.length && forms.length < MAX_QUERY_FORMS; i++) {
    const current = forms[i];
    for (const rule of rules) {
      if (forms.length >= MAX_QUERY_FORMS) break;
      if (rule.from.length < 2) continue;
      // Already reads as the longer word: "ปลากะพง" must not become "ปลาปลากะพง".
      if (rule.to.includes(rule.from) && current.text.includes(rule.to)) continue;
      const fromCompact = rule.from.replace(/ /g, '');
      let next: string | null = null;
      if (current.text.includes(rule.from)) {
        next = current.text.split(rule.from).join(` ${rule.to} `);
      } else if (current.compact.includes(fromCompact)) {
        next = current.compact.split(fromCompact).join(` ${rule.to} `);
      }
      if (next === null) continue;
      const form = queryForm(next, true);
      if (!form.compact || seen.has(form.compact)) continue;
      seen.add(form.compact);
      forms.push(form);
    }
  }
  return forms;
}

function isBoundary(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return true;
  return !THAI_COMBINING.test(text[at]) && !THAI_LEADING_VOWEL.test(text[at - 1]);
}

/** Splits `token` into the fewest long pieces that each occur in `hay`; null when it cannot. */
function coverPieces(token: string, hay: string): string[] | null {
  const pieces: string[] = [];
  let i = 0;
  while (i < token.length) {
    let best = -1;
    for (let j = token.length; j >= i + 2; j--) {
      if (!isBoundary(token, j)) continue;
      if (hay.includes(token.slice(i, j))) {
        best = j;
        break;
      }
    }
    if (best < 0) return null;
    pieces.push(token.slice(i, best));
    i = best;
  }
  return pieces;
}

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  let prevPrev: number[] | null = null;
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prevPrev && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        value = Math.min(value, prevPrev[j - 2] + 1);
      }
      row.push(value);
      if (value < rowMin) rowMin = value;
    }
    if (rowMin > max) return max + 1;
    prevPrev = prev;
    prev = row;
  }
  return prev[b.length];
}

const FUZZY_MIN_SHARED_BIGRAMS = 0.4;
/** Typo matching is the slow path; it runs only when the exact passes found fewer hits than this. */
const FUZZY_WHEN_FEWER_THAN = 5;

function fuzzyLimit(length: number): number {
  if (length < 3) return 0;
  return length >= 8 ? 2 : 1;
}

/** Smallest edit distance between `token` and any same-length-ish stretch of `text`. */
function fuzzyInText(token: string, text: string, max: number): number {
  let best = max + 1;
  for (let len = Math.max(2, token.length - max); len <= token.length + max; len++) {
    for (let start = 0; start + len <= text.length; start++) {
      if (!isBoundary(text, start) || !isBoundary(text, start + len)) continue;
      const d = editDistance(token, text.slice(start, start + len), max);
      if (d < best) best = d;
      if (best === 0) return 0;
    }
  }
  return best;
}

interface DocMatch {
  score: number;
  kind: SearchMatchKind;
  pieces: string[];
  touchesOption: boolean;
  matchedAddons: Set<string>;
}

/** Every piece is at least two characters long, so a Thai token's first and last pairs must occur. */
function mayMatch(doc: SearchDoc, form: QueryForm): boolean {
  for (const token of form.tokens) {
    if (token.length < 2 || LATIN_OR_DIGIT.test(token)) continue;
    if (!doc.bigrams.has(token.slice(0, 2)) || !doc.bigrams.has(token.slice(-2))) return false;
  }
  return true;
}

function sharedBigramRatio(doc: SearchDoc, token: string): number {
  let shared = 0;
  for (let i = 0; i < token.length - 1; i++) if (doc.bigrams.has(token.slice(i, i + 2))) shared++;
  return token.length > 1 ? shared / (token.length - 1) : 0;
}

function matchDoc(doc: SearchDoc, form: QueryForm, allowFuzzy: boolean): DocMatch | null {
  const q = form.compact;
  const viaDict = form.viaDictionary;
  const exactName = doc.names.includes(q);
  const exactOption = doc.variantId !== null && doc.options.includes(q);
  if (exactName || (doc.code && doc.code === q)) {
    const score = viaDict
      ? SEARCH_SCORES.alias
      : doc.variantId
        ? SEARCH_SCORES.exactVariant
        : SEARCH_SCORES.exact;
    return {
      score,
      kind: viaDict ? 'alias' : doc.variantId ? 'exact_variant' : 'exact',
      pieces: [q],
      touchesOption: doc.variantId !== null,
      matchedAddons: new Set(),
    };
  }

  const pieces: string[] = [];
  let fuzzyCost = 0;
  let allInName = true;
  let contiguous = form.tokens.length === 1;
  let prefix = false;
  let latinPrefixOnly = false;
  for (const token of form.tokens) {
    if (LATIN_OR_DIGIT.test(token)) {
      const inName = doc.nameHay.includes(token);
      const wordHit = doc.words.find((word) => word.startsWith(token));
      if (inName || wordHit) {
        pieces.push(token);
        if (!inName) allInName = false;
        if (!doc.words.includes(token) && wordHit) latinPrefixOnly = true;
        continue;
      }
      const max = allowFuzzy ? fuzzyLimit(token.length) : 0;
      const near = max
        ? doc.words.find((word) => editDistance(token, word, max) <= max)
        : undefined;
      if (!near) return null;
      fuzzyCost += editDistance(token, near, max);
      pieces.push(near);
      continue;
    }
    const nameCover = coverPieces(token, doc.nameHay);
    if (nameCover) {
      pieces.push(...nameCover);
      if (nameCover.length > 1) contiguous = false;
      continue;
    }
    const cover = coverPieces(token, doc.hay);
    if (cover) {
      pieces.push(...cover);
      allInName = false;
      contiguous = false;
      continue;
    }
    const max = allowFuzzy ? fuzzyLimit(token.length) : 0;
    if (!max || sharedBigramRatio(doc, token) < FUZZY_MIN_SHARED_BIGRAMS) return null;
    const distance = Math.min(...doc.names.map((name) => fuzzyInText(token, name, max)));
    if (distance > max) return null;
    fuzzyCost += distance;
    pieces.push(token);
    contiguous = false;
  }
  if (contiguous) prefix = doc.names.some((name) => name.startsWith(q));

  const touchesOption =
    doc.variantId !== null &&
    (exactOption ||
      pieces.some(
        (piece) =>
          piece.length >= 2 &&
          doc.options.some((option) => option.includes(piece)) &&
          !doc.baseNames.some(
            (base) => base.includes(piece) && !doc.options.some((o) => o.includes(base)),
          ),
      ));
  const matchedAddons = new Set<string>();
  for (const piece of pieces) {
    for (const addon of doc.addons) {
      if (addon.includes(piece) && !doc.nameHay.includes(piece)) matchedAddons.add(addon);
    }
  }

  let score: number;
  let kind: SearchMatchKind;
  if (fuzzyCost > 0) {
    score = SEARCH_SCORES.fuzzy - 5 * (fuzzyCost - 1);
    kind = 'fuzzy';
  } else if (latinPrefixOnly && allInName) {
    score = SEARCH_SCORES.partial + (prefix ? 5 : 0);
    kind = 'partial';
  } else if (!allInName) {
    score = SEARCH_SCORES.option - Math.min(4, Math.max(0, pieces.length - 2));
    kind = 'option';
  } else {
    // A contiguous hit reads better than the same words scattered through the name.
    score = contiguous
      ? SEARCH_SCORES.tokens + (prefix ? 3 : 1)
      : SEARCH_SCORES.tokens - Math.min(4, Math.max(0, pieces.length - 2));
    kind = 'tokens';
  }
  if (viaDict) score = Math.min(score - 2, SEARCH_SCORES.alias - 1);
  return { score, kind, pieces, touchesOption, matchedAddons };
}

/** Ranked menu hits for `query`; an empty array is a real "nothing matched". */
export function searchMenu(
  index: SearchIndex,
  query: string,
  options: SearchOptions = {},
): SearchHit[] {
  const forms = expandQuery(query, options.dictionary, { reverse: false });
  if (forms.length === 0) return [];
  const docs = options.categoryIds
    ? index.docs.filter((doc) => doc.categoryIds.some((id) => options.categoryIds!.has(id)))
    : index.docs;
  const byDoc = new Map<SearchDoc, DocMatch>();
  const pass = (passForms: QueryForm[], allowFuzzy: boolean) => {
    for (const doc of docs) {
      if (byDoc.has(doc)) continue;
      let best: DocMatch | null = null;
      for (const form of passForms) {
        if (!allowFuzzy && !mayMatch(doc, form)) continue;
        const match = matchDoc(doc, form, allowFuzzy);
        if (match && (!best || match.score > best.score)) best = match;
      }
      // An option result shows only when the query named the option; otherwise the dish itself stands.
      if (!best || (doc.variantId !== null && !best.touchesOption)) continue;
      byDoc.set(doc, best);
    }
  };
  pass(forms, false);
  if (byDoc.size === 0) {
    const known = new Set(forms.map((form) => form.compact));
    const reversed = expandQuery(query, options.dictionary).filter((f) => !known.has(f.compact));
    if (reversed.length > 0) pass(reversed, false);
  }
  if (byDoc.size < FUZZY_WHEN_FEWER_THAN) pass(forms, true);

  const bestVariantScore = new Map<string, number>();
  for (const [doc, match] of byDoc) {
    if (doc.variantId === null) continue;
    bestVariantScore.set(
      doc.productId,
      Math.max(bestVariantScore.get(doc.productId) ?? 0, match.score),
    );
  }
  const hits: (SearchHit & { order: number; boost: number })[] = [];
  for (const [doc, match] of byDoc) {
    if (doc.variantId === null) {
      const variantScore = bestVariantScore.get(doc.productId);
      if (variantScore !== undefined && variantScore >= match.score) continue;
    }
    hits.push({
      productId: doc.productId,
      variantId: doc.variantId,
      score: match.score,
      kind: match.kind,
      pieces: [...new Set(match.pieces)],
      matchedAddons: [...match.matchedAddons],
      order: doc.order,
      boost: options.boost?.(doc.productId) ?? 0,
    });
  }
  hits.sort((a, b) => b.score - a.score || b.boost - a.boost || a.order - b.order);
  return hits.slice(0, options.limit ?? 100).map(({ order: _order, boost: _boost, ...hit }) => hit);
}

/** [start, end) ranges of `text` that show one of the matched pieces. */
export function highlightRanges(text: string, pieces: readonly string[]): [number, number][] {
  const map: number[] = [];
  let compact = '';
  const lower = text.normalize('NFC').toLowerCase();
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    if (/[\p{L}\p{N}\p{M}]/u.test(ch)) {
      compact += ch;
      map.push(i);
    }
  }
  const marked = new Array<boolean>(text.length).fill(false);
  for (const piece of pieces) {
    if (!piece) continue;
    let from = compact.indexOf(piece);
    while (from >= 0) {
      for (let k = from; k < from + piece.length; k++) marked[map[k]] = true;
      from = compact.indexOf(piece, from + piece.length);
    }
  }
  const ranges: [number, number][] = [];
  for (let i = 0; i < marked.length; i++) {
    if (!marked[i]) continue;
    const start = i;
    while (
      i + 1 < marked.length &&
      (marked[i + 1] || (THAI_COMBINING.test(text[i + 1]) && marked[i]))
    )
      i++;
    ranges.push([start, i + 1]);
  }
  return ranges;
}

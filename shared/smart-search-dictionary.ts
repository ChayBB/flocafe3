import {
  DICTIONARY_KINDS,
  compactSearchText,
  type DictionaryEntry,
  type DictionaryKind,
} from './smart-search';

export const SEARCH_DICTIONARY_KEY = 'staff_search_dictionary';
export const SEARCH_DICTIONARY_HISTORY_KEY = 'staff_search_dictionary_history';
export const SEARCH_DICTIONARY_MAX_ENTRIES = 500;
export const SEARCH_DICTIONARY_MAX_SYNONYMS = 20;
export const SEARCH_DICTIONARY_TERM_MAX = 60;
export const SEARCH_DICTIONARY_HISTORY_MAX = 200;

const g = (
  id: string,
  kind: DictionaryKind,
  term: string,
  synonyms: string[],
): DictionaryEntry => ({ id: `global:${id}`, kind, term, synonyms, enabled: true });

/** Shipped with the app for every store; read-only. A store adds its own words on top. */
export const GLOBAL_SEARCH_DICTIONARY: readonly DictionaryEntry[] = [
  g('seabass', 'synonym', 'ปลากะพง', ['ปลากระพง', 'sea bass', 'seabass']),
  g('kaphong', 'misspelling', 'กะพง', ['กระพง']),
  g('kaphrao', 'misspelling', 'กะเพรา', ['กระเพรา', 'กระเพา', 'กะเพา', 'กระเพร้า']),
  g('basil', 'english', 'กะเพรา', ['basil', 'holy basil', 'krapow', 'kaprao']),
  g('crispy-pork', 'synonym', 'หมูกรอบ', ['crispy pork']),
  g('crispy-pork-typo', 'misspelling', 'หมูกรอบ', ['มูกรอบ']),
  g('kpm', 'abbreviation', 'ข้าวผัดหมู', ['ขผม']),
  g('pork-fried-rice', 'english', 'ข้าวผัดหมู', ['pork fried rice']),
  g('tom-yum', 'english', 'ต้มยำ', ['tom yum', 'tomyum', 'tom yam']),
  g('morning-glory', 'alias', 'ผัดผักบุ้ง', ['ผักบุ้งไฟแดง']),
  g('morning-glory-en', 'english', 'ผักบุ้ง', ['morning glory']),
  g('fried-rice', 'english', 'ข้าวผัด', ['fried rice']),
  g('pork', 'english', 'หมู', ['pork']),
  g('chicken', 'english', 'ไก่', ['chicken']),
  g('shrimp', 'english', 'กุ้ง', ['shrimp', 'prawn']),
  g('crab', 'english', 'ปู', ['crab']),
  g('seafood', 'english', 'ทะเล', ['seafood']),
  g('squid', 'english', 'ปลาหมึก', ['squid']),
  g('fish', 'english', 'ปลา', ['fish']),
  g('beef', 'english', 'เนื้อ', ['beef']),
  g('egg', 'english', 'ไข่', ['egg']),
  g('fried-egg', 'english', 'ไข่ดาว', ['fried egg']),
  g('omelette', 'english', 'ไข่เจียว', ['omelette', 'omelet']),
  g('noodle', 'english', 'ก๋วยเตี๋ยว', ['noodle', 'noodles']),
  g('rice', 'english', 'ข้าว', ['rice']),
  g('fried', 'cooking_method', 'ทอด', ['fried', 'deep fried']),
  g('stir-fried', 'cooking_method', 'ผัด', ['stir fried', 'stir fry']),
  g('steamed', 'cooking_method', 'นึ่ง', ['steamed']),
  g('grilled', 'cooking_method', 'ย่าง', ['grilled']),
  g('boiled', 'cooking_method', 'ต้ม', ['boiled']),
  g('fish-sauce', 'ingredient', 'น้ำปลา', ['fish sauce']),
  g('lime', 'ingredient', 'มะนาว', ['lime', 'lemon']),
  g('not-spicy', 'synonym', 'ไม่เผ็ด', ['not spicy', 'no chili', 'ไม่ใส่พริก']),
  g('coffee', 'english', 'กาแฟ', ['coffee']),
  g('tea', 'english', 'ชา', ['tea']),
];

export interface StoreDictionaryEntry extends DictionaryEntry {
  updated_at: string;
  updated_by: string | null;
}

export interface DictionaryHistoryEntry {
  at: string;
  actor_user_id: string | null;
  actor_name: string | null;
  action: 'create' | 'update' | 'delete';
  entry_id: string;
  term: string;
  before: DictionaryEntry | null;
  after: DictionaryEntry | null;
}

export type DictionaryInputResult =
  | { ok: true; entry: Omit<DictionaryEntry, 'id'> }
  | { ok: false; field: string };

function cleanWord(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const word = value.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!word || word.length > SEARCH_DICTIONARY_TERM_MAX) return null;
  return word;
}

/** Validates one store entry from a request body; `before` fills fields a partial update leaves out. */
export function normalizeDictionaryInput(
  input: unknown,
  before?: Omit<DictionaryEntry, 'id'>,
): DictionaryInputResult {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const term = raw.term === undefined && before ? before.term : cleanWord(raw.term);
  if (!term || compactSearchText(term).length < 2) return { ok: false, field: 'term' };
  let synonyms = before?.synonyms ?? [];
  if (raw.synonyms !== undefined) {
    if (!Array.isArray(raw.synonyms) || raw.synonyms.length > SEARCH_DICTIONARY_MAX_SYNONYMS) {
      return { ok: false, field: 'synonyms' };
    }
    const cleaned: string[] = [];
    const seen = new Set([compactSearchText(term)]);
    for (const value of raw.synonyms) {
      const word = cleanWord(value);
      if (word === null) return { ok: false, field: 'synonyms' };
      const key = compactSearchText(word);
      if (key.length < 2 || seen.has(key)) continue;
      seen.add(key);
      cleaned.push(word);
    }
    synonyms = cleaned;
  }
  if (synonyms.length === 0) return { ok: false, field: 'synonyms' };
  const kind = raw.kind === undefined && before ? before.kind : raw.kind;
  if (!DICTIONARY_KINDS.includes(kind as DictionaryKind)) return { ok: false, field: 'kind' };
  const enabled = raw.enabled === undefined ? (before?.enabled ?? true) : raw.enabled;
  if (typeof enabled !== 'boolean') return { ok: false, field: 'enabled' };
  return { ok: true, entry: { term, synonyms, kind: kind as DictionaryKind, enabled } };
}

export function guestSearchDictionary(words: unknown): readonly DictionaryEntry[] {
  if (!Array.isArray(words)) return GLOBAL_SEARCH_DICTIONARY;
  const entries = [...GLOBAL_SEARCH_DICTIONARY];
  for (const word of words.slice(0, SEARCH_DICTIONARY_MAX_ENTRIES)) {
    const result = normalizeDictionaryInput(word);
    if (result.ok && result.entry.enabled) {
      entries.push({ id: `menu:${entries.length}`, ...result.entry });
    }
  }
  return entries;
}

/** Stored entries with anything malformed dropped, so a bad row never breaks search. */
export function readStoreDictionaryValue(
  stored: string | null | undefined,
): StoreDictionaryEntry[] {
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    if (!Array.isArray(parsed)) return [];
    const entries: StoreDictionaryEntry[] = [];
    for (const row of parsed) {
      if (!row || typeof row.id !== 'string') continue;
      const result = normalizeDictionaryInput(row);
      if (!result.ok) continue;
      entries.push({
        id: row.id,
        ...result.entry,
        updated_at: typeof row.updated_at === 'string' ? row.updated_at : '',
        updated_by: typeof row.updated_by === 'string' ? row.updated_by : null,
      });
    }
    return entries.slice(0, SEARCH_DICTIONARY_MAX_ENTRIES);
  } catch {
    return [];
  }
}

/** Store entries whose term and words repeat another entry's: the manager sees them before saving. */
export function findDictionaryDuplicates(
  candidate: Pick<DictionaryEntry, 'term' | 'synonyms'> & { id?: string },
  entries: readonly DictionaryEntry[],
): { id: string; term: string; word: string }[] {
  const words = new Set([candidate.term, ...candidate.synonyms].map(compactSearchText));
  const found: { id: string; term: string; word: string }[] = [];
  for (const entry of entries) {
    if (entry.id === candidate.id) continue;
    for (const word of [entry.term, ...entry.synonyms]) {
      if (words.has(compactSearchText(word))) {
        found.push({ id: entry.id, term: entry.term, word });
        break;
      }
    }
  }
  return found;
}

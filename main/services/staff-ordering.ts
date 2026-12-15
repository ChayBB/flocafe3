import { randomUUID } from 'crypto';
import type { getDatabase } from '../db';
import { now } from '../db';
import {
  STAFF_ORDERING_FEATURES_KEY,
  readStaffOrderingFeaturesValue,
  type StaffOrderingFeatures,
} from '../../shared/staff-ordering';
import {
  SEARCH_DICTIONARY_HISTORY_KEY,
  SEARCH_DICTIONARY_HISTORY_MAX,
  SEARCH_DICTIONARY_KEY,
  SEARCH_DICTIONARY_MAX_ENTRIES,
  readStoreDictionaryValue,
  type DictionaryHistoryEntry,
  type StoreDictionaryEntry,
} from '../../shared/smart-search-dictionary';
import type { DictionaryEntry } from '../../shared/smart-search';

type Db = ReturnType<typeof getDatabase>;

function readSetting(db: Db, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string }
    | undefined;
  return row?.value;
}

function writeSetting(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now());
}

export function readStaffOrderingFeatures(db: Db): StaffOrderingFeatures {
  return readStaffOrderingFeaturesValue(readSetting(db, STAFF_ORDERING_FEATURES_KEY));
}

export function writeStaffOrderingFeatures(db: Db, features: StaffOrderingFeatures): void {
  writeSetting(db, STAFF_ORDERING_FEATURES_KEY, JSON.stringify(features));
}

export function readStoreDictionary(db: Db): StoreDictionaryEntry[] {
  return readStoreDictionaryValue(readSetting(db, SEARCH_DICTIONARY_KEY));
}

export function activeSearchWords(db: Db, features: StaffOrderingFeatures): DictionaryEntry[] {
  if (!features.foodDictionary) return [];
  return readStoreDictionary(db)
    .filter((entry) => entry.enabled)
    .map(({ id, term, synonyms, kind, enabled }) => ({ id, term, synonyms, kind, enabled }));
}

export function guestSearchWords(db: Db, target: 'local' | 'cloud' = 'local') {
  const features = readStaffOrderingFeatures(db);
  if (target === 'local' && !features.posGuestSearch) return [];
  return activeSearchWords(db, features).map(({ term, synonyms, kind }) => ({
    term,
    synonyms,
    kind,
  }));
}

export function readDictionaryHistory(db: Db): DictionaryHistoryEntry[] {
  try {
    const parsed = JSON.parse(readSetting(db, SEARCH_DICTIONARY_HISTORY_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export class DictionaryError extends Error {
  constructor(
    readonly code: 'not_found' | 'too_many',
    readonly status: number,
  ) {
    super(code);
  }
}

type Actor = { userId: string | null; name: string | null };

function plain(entry: StoreDictionaryEntry | null): DictionaryEntry | null {
  if (!entry) return null;
  const { id, term, synonyms, kind, enabled } = entry;
  return { id, term, synonyms, kind, enabled };
}

/** Applies one change to the store dictionary and records who made it, in one transaction. */
export function changeStoreDictionary(
  db: Db,
  actor: Actor,
  change:
    | { action: 'create'; entry: Omit<DictionaryEntry, 'id'> }
    | { action: 'update'; id: string; entry: Omit<DictionaryEntry, 'id'> }
    | { action: 'delete'; id: string },
): StoreDictionaryEntry | null {
  return db.transaction(() => {
    const entries = readStoreDictionary(db);
    const at = now();
    let before: StoreDictionaryEntry | null = null;
    let after: StoreDictionaryEntry | null = null;
    if (change.action === 'create') {
      if (entries.length >= SEARCH_DICTIONARY_MAX_ENTRIES)
        throw new DictionaryError('too_many', 400);
      after = {
        id: `store:${randomUUID()}`,
        ...change.entry,
        updated_at: at,
        updated_by: actor.userId,
      };
      entries.push(after);
    } else {
      const position = entries.findIndex((entry) => entry.id === change.id);
      if (position < 0) throw new DictionaryError('not_found', 404);
      before = entries[position];
      if (change.action === 'update') {
        after = { id: before.id, ...change.entry, updated_at: at, updated_by: actor.userId };
        entries[position] = after;
      } else {
        entries.splice(position, 1);
      }
    }
    writeSetting(db, SEARCH_DICTIONARY_KEY, JSON.stringify(entries));
    const history = readDictionaryHistory(db);
    history.unshift({
      at,
      actor_user_id: actor.userId,
      actor_name: actor.name,
      action: change.action,
      entry_id: (after ?? before)!.id,
      term: (after ?? before)!.term,
      before: plain(before),
      after: plain(after),
    });
    writeSetting(
      db,
      SEARCH_DICTIONARY_HISTORY_KEY,
      JSON.stringify(history.slice(0, SEARCH_DICTIONARY_HISTORY_MAX)),
    );
    return after;
  })();
}

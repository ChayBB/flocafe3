import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import {
  DictionaryError,
  changeStoreDictionary,
  readDictionaryHistory,
  readStaffOrderingFeatures,
  readStoreDictionary,
  writeStaffOrderingFeatures,
} from '../services/staff-ordering';
import { normalizeStaffOrderingFeatures } from '../../shared/staff-ordering';
import {
  GLOBAL_SEARCH_DICTIONARY,
  findDictionaryDuplicates,
  normalizeDictionaryInput,
} from '../../shared/smart-search-dictionary';

const router = Router();

function actorOf(req: Request): { userId: string | null; name: string | null } {
  const userId = (req as Request & { user?: { userId?: string } }).user?.userId ?? null;
  if (!userId) return { userId: null, name: null };
  const row = getDatabase().prepare('SELECT name FROM users WHERE id = ?').get(userId) as
    | { name: string }
    | undefined;
  return { userId, name: row?.name ?? null };
}

function fail(res: Response, error: unknown) {
  if (error instanceof DictionaryError) return res.status(error.status).json({ error: error.code });
  res.locals.postHogError = error;
  console.error('[API] Staff ordering failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

/** What the Server App menu needs: the store's switches and the words search should know. */
router.get('/', requirePermission('catalog.view'), (_req, res) => {
  try {
    const db = getDatabase();
    const features = readStaffOrderingFeatures(db);
    const store = features.foodDictionary
      ? readStoreDictionary(db)
          .filter((entry) => entry.enabled)
          .map(({ id, term, synonyms, kind, enabled }) => ({ id, term, synonyms, kind, enabled }))
      : [];
    res.json({ features, dictionary: [...GLOBAL_SEARCH_DICTIONARY, ...store] });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/settings', requirePermission('settings.view'), (_req, res) => {
  try {
    res.json({ features: readStaffOrderingFeatures(getDatabase()) });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const result = normalizeStaffOrderingFeatures(req.body, readStaffOrderingFeatures(db));
    if (!result.ok) return res.status(400).json({ error: 'invalid_setting', field: result.field });
    writeStaffOrderingFeatures(db, result.features);
    res.json({ features: result.features });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/dictionary', requirePermission('catalog.manage'), (_req, res) => {
  try {
    const db = getDatabase();
    res.json({
      global: GLOBAL_SEARCH_DICTIONARY,
      store: readStoreDictionary(db),
      history: readDictionaryHistory(db).slice(0, 50),
    });
  } catch (error) {
    fail(res, error);
  }
});

function duplicatesFor(entry: { term: string; synonyms: string[] }, id?: string) {
  return findDictionaryDuplicates({ ...entry, id }, [
    ...GLOBAL_SEARCH_DICTIONARY,
    ...readStoreDictionary(getDatabase()),
  ]);
}

router.post('/dictionary', requirePermission('catalog.manage'), (req, res) => {
  try {
    const result = normalizeDictionaryInput(req.body);
    if (!result.ok) return res.status(400).json({ error: 'invalid_entry', field: result.field });
    const duplicates = duplicatesFor(result.entry);
    const entry = changeStoreDictionary(getDatabase(), actorOf(req), {
      action: 'create',
      entry: result.entry,
    });
    res.status(201).json({ entry, duplicates });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/dictionary/:id', requirePermission('catalog.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const id = String(req.params.id);
    const current = readStoreDictionary(db).find((entry) => entry.id === id);
    if (!current) return res.status(404).json({ error: 'not_found' });
    const result = normalizeDictionaryInput(req.body, current);
    if (!result.ok) return res.status(400).json({ error: 'invalid_entry', field: result.field });
    const duplicates = duplicatesFor(result.entry, id);
    const entry = changeStoreDictionary(db, actorOf(req), {
      action: 'update',
      id,
      entry: result.entry,
    });
    res.json({ entry, duplicates });
  } catch (error) {
    fail(res, error);
  }
});

router.delete('/dictionary/:id', requirePermission('catalog.manage'), (req, res) => {
  try {
    changeStoreDictionary(getDatabase(), actorOf(req), {
      action: 'delete',
      id: String(req.params.id),
    });
    res.json({ ok: true });
  } catch (error) {
    fail(res, error);
  }
});

export { router as staffOrderingRoutes };

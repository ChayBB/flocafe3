import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import {
  orderedProducts,
  readQuickOrderPrefs,
  readQuickOrderSettings,
  writeQuickOrderPrefs,
  writeQuickOrderSettings,
} from '../services/quick-order';
import { normalizeQuickOrderPrefs, normalizeQuickOrderSettings } from '../../shared/quick-order';

const router = Router();

function userIdOf(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Quick order failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

/** Everything the Server App's Quick Order strip needs for the signed-in staff member, in one call. */
router.get('/', requirePermission('catalog.view'), (req, res) => {
  try {
    const db = getDatabase();
    const settings = readQuickOrderSettings(db);
    const prefs = readQuickOrderPrefs(db, userIdOf(req), settings.maxPinnedItems);
    res.json({ settings, prefs, ...orderedProducts(db, settings) });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/prefs', requirePermission('catalog.view'), (req, res) => {
  try {
    const db = getDatabase();
    const userId = userIdOf(req);
    const settings = readQuickOrderSettings(db);
    const before = readQuickOrderPrefs(db, userId, settings.maxPinnedItems);
    const body = settings.personalPinsEnabled ? req.body : { ...req.body, pins: undefined };
    const result = normalizeQuickOrderPrefs(body, before, settings.maxPinnedItems);
    if (!result.ok) return res.status(400).json({ error: 'invalid_setting', field: result.field });
    writeQuickOrderPrefs(db, userId, result.prefs);
    res.json({ prefs: result.prefs });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/store-pins', requirePermission('catalog.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const result = normalizeQuickOrderSettings(
      { storePins: req.body?.product_ids },
      readQuickOrderSettings(db),
    );
    if (!result.ok) return res.status(400).json({ error: 'invalid_setting', field: result.field });
    writeQuickOrderSettings(db, result.settings);
    res.json({ settings: result.settings });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/settings', requirePermission('settings.view'), (_req, res) => {
  try {
    res.json({ settings: readQuickOrderSettings(getDatabase()) });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const result = normalizeQuickOrderSettings(req.body, readQuickOrderSettings(db));
    if (!result.ok) return res.status(400).json({ error: 'invalid_setting', field: result.field });
    writeQuickOrderSettings(db, result.settings);
    res.json({ settings: result.settings });
  } catch (error) {
    fail(res, error);
  }
});

export { router as quickOrderRoutes };

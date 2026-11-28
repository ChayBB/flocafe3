import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import {
  BestsellerBusyError,
  activeBestsellerRunId,
  recalculateBestsellers,
} from '../services/bestseller';
import { salesWindow } from '../services/sales-analytics';
import { GUEST_USER_ID } from '../../shared/guest-user';
import {
  MANAGER_BADGES,
  normalizeSmartMenuSettings,
  type ManagerBadge,
} from '../../shared/smart-menu';
import {
  deleteUpsellRule,
  listUpsellRules,
  normalizeUpsellRule,
  readSmartMenuSettings,
  recommendationReport,
  recordRecommendationEvents,
  saveUpsellRule,
  setManagerBadge,
  setSoldOut,
  smartMenuPayload,
  writeSmartMenuSettings,
} from '../services/smart-menu';

const router = Router();
const ANALYTICS_INPUTS = ['enabled', 'trending', 'frequentlyBoughtTogether'] as const;

function actorId(req: Request): string | null {
  return (req as Request & { user?: { userId?: string } }).user?.userId ?? null;
}

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Smart menu failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

function lastRun() {
  const db = getDatabase();
  const runId = activeBestsellerRunId(db);
  return runId
    ? (db
        .prepare(
          `SELECT id, status, window_end_date, basket_count, trending_count, fbt_count, finished_at
           FROM bestseller_runs WHERE id = ?`,
        )
        .get(runId) ?? null)
    : null;
}

router.get('/settings', requirePermission('settings.view'), (_req, res) => {
  try {
    res.json({ settings: readSmartMenuSettings(getDatabase()), last_run: lastRun() });
  } catch (error) {
    fail(res, error);
  }
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const before = readSmartMenuSettings(db);
    const result = normalizeSmartMenuSettings(req.body, before);
    if (!result.ok) return res.status(400).json({ error: 'invalid_setting', field: result.field });
    writeSmartMenuSettings(db, result.settings);
    const changed = ANALYTICS_INPUTS.some(
      (key) => JSON.stringify(before[key]) !== JSON.stringify(result.settings[key]),
    );
    let recalculated = false;
    if (changed) {
      try {
        recalculateBestsellers(db, { trigger: 'settings', actorUserId: actorId(req) });
        recalculated = true;
      } catch (error) {
        if (!(error instanceof BestsellerBusyError)) {
          console.error('[Smart menu] Recalculation after a settings change failed:', error);
        }
      }
    }
    res.json({ settings: result.settings, recalculated, last_run: lastRun() });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/preview', requirePermission('reports.view'), (_req, res) => {
  try {
    const db = getDatabase();
    const runId = activeBestsellerRunId(db);
    if (!runId) return res.json({ last_run: null, trending: [], pairs: [] });
    const trending = db
      .prepare(
        `SELECT t.*, p.name AS product_name, c.name AS category_name FROM trending_rankings t
         JOIN products p ON p.id = t.product_id LEFT JOIN categories c ON c.id = t.category_id
         WHERE t.run_id = ? ORDER BY c.name, t.rank`,
      )
      .all(runId);
    const pairs = db
      .prepare(
        `SELECT f.*, a.name AS product_name, b.name AS related_product_name FROM fbt_pairs f
         JOIN products a ON a.id = f.product_id JOIN products b ON b.id = f.related_product_id
         WHERE f.run_id = ? ORDER BY a.name, f.rank LIMIT 300`,
      )
      .all(runId);
    res.json({ last_run: lastRun(), trending, pairs });
  } catch (error) {
    fail(res, error);
  }
});

/** Badges, related items and rules for staff menus; a lookup, never an aggregation. */
router.get('/menu-meta', requirePermission('catalog.view'), (_req, res) => {
  try {
    res.json(smartMenuPayload(getDatabase(), 'staff'));
  } catch (error) {
    fail(res, error);
  }
});

router.put('/products/:id', requirePermission('catalog.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const body = (req.body ?? {}) as { managerBadge?: unknown; soldOut?: unknown };
    if (
      body.managerBadge !== undefined &&
      body.managerBadge !== null &&
      !(MANAGER_BADGES as readonly unknown[]).includes(body.managerBadge)
    ) {
      return res.status(400).json({ error: 'invalid_setting', field: 'managerBadge' });
    }
    if (body.soldOut !== undefined && typeof body.soldOut !== 'boolean') {
      return res.status(400).json({ error: 'invalid_setting', field: 'soldOut' });
    }
    const id = String(req.params.id);
    let found = Boolean(
      db.prepare('SELECT 1 FROM products WHERE id = ? AND deleted_at IS NULL').get(id),
    );
    if (found && body.managerBadge !== undefined) {
      found = setManagerBadge(db, id, body.managerBadge as ManagerBadge | null);
    }
    if (found && body.soldOut !== undefined) found = setSoldOut(db, id, body.soldOut, actorId(req));
    if (!found) return res.status(404).json({ error: 'Product not found' });
    res.json(
      db
        .prepare(
          'SELECT id, manager_badge, sold_out_at, first_activated_at FROM products WHERE id = ?',
        )
        .get(id),
    );
  } catch (error) {
    fail(res, error);
  }
});

router.get('/upsell-rules', requirePermission('catalog.view'), (_req, res) => {
  try {
    res.json({ rules: listUpsellRules(getDatabase()) });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/upsell-rules', requirePermission('catalog.manage'), (req, res) => {
  try {
    const result = normalizeUpsellRule(req.body);
    if (!result.ok) return res.status(400).json({ error: 'invalid_rule', field: result.field });
    res.status(201).json(saveUpsellRule(getDatabase(), result.rule, actorId(req)));
  } catch (error) {
    fail(res, error);
  }
});

router.put('/upsell-rules/:id', requirePermission('catalog.manage'), (req, res) => {
  try {
    const result = normalizeUpsellRule(req.body);
    if (!result.ok) return res.status(400).json({ error: 'invalid_rule', field: result.field });
    const rule = saveUpsellRule(getDatabase(), result.rule, actorId(req), String(req.params.id));
    if (!rule) return res.status(404).json({ error: 'Rule not found' });
    res.json(rule);
  } catch (error) {
    fail(res, error);
  }
});

router.delete('/upsell-rules/:id', requirePermission('catalog.manage'), (req, res) => {
  try {
    if (!deleteUpsellRule(getDatabase(), String(req.params.id), actorId(req))) {
      return res.status(404).json({ error: 'Rule not found' });
    }
    res.status(204).end();
  } catch (error) {
    fail(res, error);
  }
});

router.post('/events', requirePermission('catalog.view'), (req, res) => {
  try {
    const events = Array.isArray(req.body?.events) ? req.body.events : null;
    if (!events || events.length > 100) return res.status(400).json({ error: 'invalid_events' });
    const source = actorId(req) === GUEST_USER_ID ? 'guest' : 'staff';
    res.json(
      recordRecommendationEvents(
        getDatabase(),
        events,
        source,
        source === 'staff' ? actorId(req) : null,
      ),
    );
  } catch (error) {
    fail(res, error);
  }
});

router.get('/report', requirePermission('reports.view'), (req, res) => {
  try {
    const db = getDatabase();
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    const window = salesWindow(db, days);
    res.json({
      window: { start: window.startDate, end: window.endDate },
      ...recommendationReport(db, window.start, window.end),
    });
  } catch (error) {
    fail(res, error);
  }
});

export { router as smartMenuRoutes };

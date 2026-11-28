import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import { invalidateGuestMenu } from '../lib/guest-menu-cache';
import {
  BestsellerBusyError,
  activeBestsellerRanks,
  aggregateNetSales,
  bestsellerMenuPayload,
  bestsellerWindow,
  lastSuccessfulBestsellerRun,
  latestBestsellerRun,
  nextScheduledBestsellerRun,
  isExcludedFromBestseller,
  rankBestsellers,
  readBestsellerSettings,
  recalculateBestsellers,
  writeBestsellerSettings,
} from '../services/bestseller';
import { normalizeBestsellerSettings, type BestsellerSettings } from '../../shared/bestseller';

const router = Router();
const PREVIEW_LIMIT = 100;
const RANKING_INPUTS: (keyof BestsellerSettings)[] = [
  'enabled',
  'lookbackDays',
  'minimumQuantity',
  'maximumRank',
  'rankingScope',
  'excludedProductIds',
  'excludedCategoryIds',
];

function actorId(req: Request): string | null {
  return (req as Request & { user?: { userId?: string } }).user?.userId ?? null;
}

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  console.error('[API] Bestseller failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

function statusBody() {
  const db = getDatabase();
  return {
    settings: readBestsellerSettings(db),
    last_run: latestBestsellerRun(db),
    last_success: lastSuccessfulBestsellerRun(db),
    next_run: nextScheduledBestsellerRun(db),
  };
}

router.get('/settings', requirePermission('settings.view'), (_req, res) => {
  try {
    res.json(statusBody());
  } catch (error) {
    fail(res, error);
  }
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const db = getDatabase();
    const current = readBestsellerSettings(db);
    const result = normalizeBestsellerSettings(req.body, current);
    if (!result.ok) {
      return res
        .status(400)
        .json({ code: 'invalid_setting', field: result.field, error: `Invalid ${result.field}` });
    }
    writeBestsellerSettings(db, result.settings);
    invalidateGuestMenu();
    const rankingChanged = RANKING_INPUTS.some(
      (key) => JSON.stringify(current[key]) !== JSON.stringify(result.settings[key]),
    );
    if (rankingChanged && result.settings.enabled) {
      try {
        recalculateBestsellers(db, { trigger: 'settings', actorUserId: actorId(req) });
      } catch (error) {
        if (!(error instanceof BestsellerBusyError)) {
          console.error('[Bestseller] Recalculation after a settings change failed:', error);
        }
      }
    }
    res.json(statusBody());
  } catch (error) {
    fail(res, error);
  }
});

router.post('/recalculate', requirePermission('settings.manage'), (req, res) => {
  try {
    recalculateBestsellers(getDatabase(), { trigger: 'manual', actorUserId: actorId(req) });
    res.json(statusBody());
  } catch (error) {
    if (error instanceof BestsellerBusyError) {
      return res.status(409).json({ code: 'bestseller_busy', error: error.message });
    }
    res.status(500).json({ code: 'bestseller_failed', error: 'Could not calculate bestsellers' });
    console.error('[Bestseller] Manual calculation failed:', error);
  }
});

/** Managers see sold quantities and why an item has no badge; public menus never do. */
router.get('/preview', requirePermission('reports.view'), (_req, res) => {
  try {
    const db = getDatabase();
    const settings = readBestsellerSettings(db);
    const window = bestsellerWindow(db, settings.lookbackDays);
    const rows = aggregateNetSales(db, window.start, window.end);
    const ranked = new Map(rankBestsellers(rows, settings).map((item) => [item.product_id, item]));
    const active = activeBestsellerRanks(db);
    res.json({
      window: { start_date: window.startDate, end_date: window.endDate },
      rows: rows.slice(0, PREVIEW_LIMIT).map((row) => {
        const item = ranked.get(row.product_id);
        return {
          product_id: row.product_id,
          product_name: row.product_name,
          category_name: row.category_name,
          net_quantity: row.net_quantity,
          rank: item?.rank ?? null,
          status: !settings.enabled
            ? 'disabled'
            : item
              ? 'badge'
              : isExcludedFromBestseller(row, settings)
                ? 'excluded'
                : row.net_quantity < settings.minimumQuantity
                  ? 'below_minimum'
                  : 'outside_top_n',
          active_rank: active[row.product_id] ?? null,
        };
      }),
    });
  } catch (error) {
    fail(res, error);
  }
});

/** Badge look and ranks for the staff menu; empty unless the staff menu is switched on. */
router.get('/badges', requirePermission('catalog.view'), (_req, res) => {
  try {
    const payload = bestsellerMenuPayload(getDatabase(), 'staff');
    res.json(payload ?? { badge: null, ranks: {} });
  } catch (error) {
    fail(res, error);
  }
});

export { router as bestsellerRoutes };

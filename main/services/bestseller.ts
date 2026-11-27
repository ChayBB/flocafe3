import type { getDatabase } from '../db';
import {
  dayBoundsInTimezone,
  getDatabase as database,
  now,
  tenantBusinessDayStartTime,
} from '../db';
import { formatStoreLocalDateTime } from '../../shared/business-date';
import {
  BESTSELLER_SETTINGS_KEY,
  bestsellerBadgeConfig,
  parseStoredBestsellerSettings,
  type BestsellerBadgeConfig,
  type BestsellerSettings,
} from '../../shared/bestseller';
import { clockNow } from '../lib/clock';
import { invalidateGuestMenu } from '../lib/guest-menu-cache';
import { currentBusinessDate, storeTimezone } from './attendance';

type Db = ReturnType<typeof getDatabase>;

export type BestsellerTrigger = 'scheduled' | 'startup' | 'manual' | 'settings';

export const ACTIVE_RUN_KEY = 'bestseller_active_run_id';
export const LAST_SCHEDULED_DATE_KEY = 'bestseller_last_scheduled_date';
const CHECK_INTERVAL_MS = 60_000;
const FAILURE_RETRY_MS = 15 * 60_000;
const KEPT_RUNS = 30;

export interface NetSalesRow {
  product_id: string;
  product_name: string;
  category_id: string | null;
  category_name: string | null;
  net_quantity: number;
}

export interface RankedItem {
  product_id: string;
  category_id: string | null;
  rank: number;
  net_quantity: number;
}

export interface BestsellerRun {
  id: number;
  trigger: BestsellerTrigger;
  status: 'running' | 'success' | 'failed';
  window_start_date: string | null;
  window_end_date: string | null;
  ranked_count: number | null;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export class BestsellerBusyError extends Error {
  constructor() {
    super('A bestseller calculation is already running');
  }
}

function setting(db: Db, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
    | { value: string | null }
    | undefined;
  return row?.value ?? null;
}

function writeSetting(db: Db, key: string, value: string): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now());
}

export function readBestsellerSettings(db: Db): BestsellerSettings {
  return parseStoredBestsellerSettings(setting(db, BESTSELLER_SETTINGS_KEY));
}

export function writeBestsellerSettings(db: Db, settings: BestsellerSettings): void {
  writeSetting(db, BESTSELLER_SETTINGS_KEY, JSON.stringify(settings));
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The last `lookbackDays` complete business days, as dates and as half-open UTC bounds. */
export function bestsellerWindow(
  db: Db,
  lookbackDays: number,
  today: string = currentBusinessDate(db),
) {
  const timezone = storeTimezone(db);
  const startTime = tenantBusinessDayStartTime(db);
  const startDate = addDays(today, -lookbackDays);
  const endDate = addDays(today, -1);
  return {
    startDate,
    endDate,
    start: dayBoundsInTimezone(startDate, timezone, startTime)[0],
    end: dayBoundsInTimezone(endDate, timezone, startTime)[1],
  };
}

/**
 * Net quantity per menu item on bills paid in `[start, end)`. Voided and refunded lines are
 * already flipped to a terminal status and their mirror `void_adjustment` rows are skipped, so
 * nothing is subtracted twice. Split bills count each line through its `bill_items` share.
 */
export function aggregateNetSales(db: Db, start: string, end: string): NetSalesRow[] {
  return db
    .prepare(
      `WITH paid AS MATERIALIZED (
         SELECT b.id, b.order_id, b.split_group_id FROM bills b
         JOIN orders o ON o.id = b.order_id
         WHERE b.payment_status IN ('paid', 'partially_refunded')
           AND b.paid_at >= ? AND b.paid_at < ?
           AND o.status != 'cancelled'
       )
       SELECT oi.product_id, p.name AS product_name, p.category_id, c.name AS category_name,
         SUM(CASE WHEN paid.split_group_id IS NULL OR paid.split_group_id = ''
                  THEN oi.quantity ELSE bi.quantity END) AS net_quantity
       FROM paid
       JOIN order_items oi ON oi.order_id = paid.order_id
       LEFT JOIN bill_items bi ON bi.bill_id = paid.id AND bi.order_item_id = oi.id
       JOIN products p ON p.id = oi.product_id AND p.is_active = 1 AND p.deleted_at IS NULL
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE COALESCE(oi.status, 'pending') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
         AND (paid.split_group_id IS NULL OR paid.split_group_id = '' OR bi.bill_id IS NOT NULL)
         AND (p.category_id IS NULL OR (c.is_active = 1 AND c.deleted_at IS NULL))
       GROUP BY oi.product_id
       HAVING net_quantity > 0
       ORDER BY net_quantity DESC, oi.product_id`,
    )
    .all(start, end) as NetSalesRow[];
}

/** Top items per category (or store-wide) at or above the minimum; ties go to the lower item ID. */
export function rankBestsellers(
  rows: NetSalesRow[],
  settings: Pick<BestsellerSettings, 'minimumQuantity' | 'maximumRank' | 'rankingScope'>,
): RankedItem[] {
  const buckets = new Map<string, NetSalesRow[]>();
  for (const row of rows) {
    if (row.net_quantity < settings.minimumQuantity) continue;
    const key = settings.rankingScope === 'store' ? '' : (row.category_id ?? '');
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  const ranked: RankedItem[] = [];
  for (const bucket of buckets.values()) {
    bucket.sort(
      (a, b) =>
        b.net_quantity - a.net_quantity ||
        (a.product_id < b.product_id ? -1 : a.product_id > b.product_id ? 1 : 0),
    );
    bucket.slice(0, settings.maximumRank).forEach((row, index) => {
      ranked.push({
        product_id: row.product_id,
        category_id: settings.rankingScope === 'store' ? null : row.category_id,
        rank: index + 1,
        net_quantity: row.net_quantity,
      });
    });
  }
  return ranked;
}

let inFlight = false;

/**
 * Computes a new snapshot and makes it the active one in a single transaction. A failure is
 * recorded on its run row and leaves the previous snapshot in place.
 */
export function recalculateBestsellers(
  db: Db,
  options: { trigger: BestsellerTrigger; actorUserId?: string | null; today?: string },
): BestsellerRun {
  if (inFlight) throw new BestsellerBusyError();
  inFlight = true;
  try {
    const settings = readBestsellerSettings(db);
    const window = bestsellerWindow(db, settings.lookbackDays, options.today);
    const runId = Number(
      db
        .prepare(
          `INSERT INTO bestseller_runs
             (trigger, actor_user_id, status, window_start_date, window_end_date, settings_json, started_at)
           VALUES (?, ?, 'running', ?, ?, ?, ?)`,
        )
        .run(
          options.trigger,
          options.actorUserId ?? null,
          window.startDate,
          window.endDate,
          JSON.stringify(settings),
          now(),
        ).lastInsertRowid,
    );
    try {
      db.transaction(() => {
        const ranked = rankBestsellers(aggregateNetSales(db, window.start, window.end), settings);
        const insert = db.prepare(
          `INSERT INTO bestseller_rankings (run_id, product_id, category_id, rank, net_quantity)
           VALUES (?, ?, ?, ?, ?)`,
        );
        for (const item of ranked) {
          insert.run(runId, item.product_id, item.category_id, item.rank, item.net_quantity);
        }
        db.prepare(
          `UPDATE bestseller_runs SET status = 'success', ranked_count = ?, finished_at = ? WHERE id = ?`,
        ).run(ranked.length, now(), runId);
        writeSetting(db, ACTIVE_RUN_KEY, String(runId));
        db.prepare('DELETE FROM bestseller_rankings WHERE run_id != ?').run(runId);
        db.prepare(
          `DELETE FROM bestseller_runs WHERE id NOT IN
             (SELECT id FROM bestseller_runs ORDER BY id DESC LIMIT ?)`,
        ).run(KEPT_RUNS);
      })();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      db.prepare(
        `UPDATE bestseller_runs SET status = 'failed', error = ?, finished_at = ? WHERE id = ?`,
      ).run(message.slice(0, 500), now(), runId);
      throw error;
    }
    invalidateGuestMenu();
    return db.prepare('SELECT * FROM bestseller_runs WHERE id = ?').get(runId) as BestsellerRun;
  } finally {
    inFlight = false;
  }
}

export function activeBestsellerRunId(db: Db): number | null {
  const id = Number(setting(db, ACTIVE_RUN_KEY));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** Product ID -> rank of the active snapshot; a lookup, never an aggregation. */
export function activeBestsellerRanks(db: Db): Record<string, number> {
  const runId = activeBestsellerRunId(db);
  if (!runId) return {};
  const rows = db
    .prepare('SELECT product_id, rank FROM bestseller_rankings WHERE run_id = ?')
    .all(runId) as { product_id: string; rank: number }[];
  return Object.fromEntries(rows.map((row) => [row.product_id, row.rank]));
}

export type BestsellerSurface = 'qr' | 'staff';

export interface BestsellerMenuPayload {
  badge: BestsellerBadgeConfig;
  ranks: Record<string, number>;
}

/** Guest QR menus need both the customer-menu and QR-ordering switches on. */
export function surfaceEnabled(settings: BestsellerSettings, surface: BestsellerSurface): boolean {
  if (!settings.enabled) return false;
  return surface === 'staff'
    ? settings.showOnStaffMenu
    : settings.showOnCustomerMenu && settings.showOnQrOrdering;
}

export function bestsellerMenuPayload(
  db: Db,
  surface: BestsellerSurface,
): BestsellerMenuPayload | null {
  const settings = readBestsellerSettings(db);
  if (!surfaceEnabled(settings, surface)) return null;
  return { badge: bestsellerBadgeConfig(settings), ranks: activeBestsellerRanks(db) };
}

/** Adds `bestseller_rank` to guest menu products and the badge look to the menu itself. */
export function attachBestsellers<T extends { products: Record<string, unknown>[] }>(
  db: Db,
  menu: T,
): T & { bestseller_badge?: BestsellerBadgeConfig } {
  const payload = bestsellerMenuPayload(db, 'qr');
  if (!payload) return menu;
  return {
    ...menu,
    bestseller_badge: payload.badge,
    products: menu.products.map((product) => {
      const rank = payload.ranks[String(product.id)];
      return rank ? { ...product, bestseller_rank: rank } : product;
    }),
  };
}

export function latestBestsellerRun(db: Db): BestsellerRun | null {
  return (
    (db.prepare('SELECT * FROM bestseller_runs ORDER BY id DESC LIMIT 1').get() as
      | BestsellerRun
      | undefined) ?? null
  );
}

export function lastSuccessfulBestsellerRun(db: Db): BestsellerRun | null {
  const runId = activeBestsellerRunId(db);
  if (!runId) return null;
  return (
    (db.prepare('SELECT * FROM bestseller_runs WHERE id = ?').get(runId) as
      | BestsellerRun
      | undefined) ?? null
  );
}

function localClock(db: Db, instant: Date): { date: string; time: string } {
  const stamp = formatStoreLocalDateTime(instant, storeTimezone(db));
  return { date: stamp.slice(0, 10), time: stamp.slice(11, 16) };
}

/** Next automatic run as a store-local `YYYY-MM-DD HH:MM`, or null when automatic refresh is off. */
export function nextScheduledBestsellerRun(db: Db, instant: Date = clockNow()): string | null {
  const settings = readBestsellerSettings(db);
  if (!settings.enabled || !settings.autoRefresh) return null;
  const local = localClock(db, instant);
  const last = setting(db, LAST_SCHEDULED_DATE_KEY);
  const doneToday = last !== null && last >= local.date;
  return `${doneToday ? addDays(local.date, 1) : local.date} ${settings.refreshTime}`;
}

/** Due once per local day after the refresh time; a missed day is caught up once, not per day. */
export function isBestsellerRunDue(db: Db, instant: Date = clockNow()): boolean {
  const settings = readBestsellerSettings(db);
  if (!settings.enabled || !settings.autoRefresh) return false;
  const local = localClock(db, instant);
  if (activeBestsellerRunId(db) === null) return true;
  const last = setting(db, LAST_SCHEDULED_DATE_KEY);
  return local.time >= settings.refreshTime && (last === null || last < local.date);
}

let retryAt = 0;

export function runBestsellerIfDue(
  db: Db,
  trigger: 'scheduled' | 'startup',
  instant: Date = clockNow(),
): BestsellerRun | null {
  if (instant.getTime() < retryAt || !isBestsellerRunDue(db, instant)) return null;
  try {
    const run = recalculateBestsellers(db, { trigger });
    const local = localClock(db, instant);
    if (local.time >= readBestsellerSettings(db).refreshTime) {
      writeSetting(db, LAST_SCHEDULED_DATE_KEY, local.date);
    }
    retryAt = 0;
    return run;
  } catch (error) {
    if (error instanceof BestsellerBusyError) return null;
    retryAt = instant.getTime() + FAILURE_RETRY_MS;
    throw error;
  }
}

export function resetBestsellerSchedulerForTests(): void {
  retryAt = 0;
  inFlight = false;
}

let checkHandle: ReturnType<typeof setInterval> | null = null;

function checkSafely(trigger: 'scheduled' | 'startup'): void {
  try {
    runBestsellerIfDue(database(), trigger);
  } catch (error) {
    console.error('[Bestseller] Calculation failed; the previous ranking stays:', error);
  }
}

export function startBestsellerScheduler(intervalMs: number = CHECK_INTERVAL_MS): void {
  stopBestsellerScheduler();
  checkSafely('startup');
  checkHandle = setInterval(() => checkSafely('scheduled'), intervalMs);
  checkHandle.unref?.();
}

export function stopBestsellerScheduler(): void {
  if (checkHandle) {
    clearInterval(checkHandle);
    checkHandle = null;
  }
}

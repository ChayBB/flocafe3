import type { getDatabase } from '../db';
import { now } from '../db';
import { TERMINAL_ITEM_STATUSES } from '../../shared/order-item-status';
import {
  DEFAULT_QUICK_ORDER_PREFS,
  QUICK_ORDER_SETTINGS_KEY,
  cleanProductIds,
  readQuickOrderSettingsValue,
  type QuickOrderPanelState,
  type QuickOrderPrefs,
  type QuickOrderSettings,
  type QuickOrderTab,
} from '../../shared/quick-order';

type Db = ReturnType<typeof getDatabase>;

export function readQuickOrderSettings(db: Db): QuickOrderSettings {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(QUICK_ORDER_SETTINGS_KEY) as { value: string } | undefined;
  return readQuickOrderSettingsValue(row?.value);
}

export function writeQuickOrderSettings(db: Db, settings: QuickOrderSettings): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(QUICK_ORDER_SETTINGS_KEY, JSON.stringify(settings), now());
}

export function readQuickOrderPrefs(
  db: Db,
  userId: string,
  maxPinnedItems: number,
): QuickOrderPrefs {
  const row = db
    .prepare(
      'SELECT panel_state, last_tab, pins_json FROM staff_quick_order_prefs WHERE user_id = ?',
    )
    .get(userId) as { panel_state: string; last_tab: string; pins_json: string | null } | undefined;
  if (!row) return DEFAULT_QUICK_ORDER_PREFS;
  let pins: string[] | null = null;
  if (row.pins_json) {
    try {
      pins = cleanProductIds(JSON.parse(row.pins_json), maxPinnedItems);
    } catch {
      pins = null;
    }
  }
  return {
    panelState: row.panel_state as QuickOrderPanelState,
    lastTab: row.last_tab as QuickOrderTab,
    pins,
  };
}

export function writeQuickOrderPrefs(db: Db, userId: string, prefs: QuickOrderPrefs): void {
  db.prepare(
    `INSERT INTO staff_quick_order_prefs (user_id, panel_state, last_tab, pins_json, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET panel_state = excluded.panel_state,
       last_tab = excluded.last_tab, pins_json = excluded.pins_json, updated_at = excluded.updated_at`,
  ).run(
    userId,
    prefs.panelState,
    prefs.lastTab,
    prefs.pins === null ? null : JSON.stringify(prefs.pins),
    now(),
  );
}

const SOLD_ITEM_FILTER = `o.status != 'cancelled'
  AND oi.status NOT IN (${TERMINAL_ITEM_STATUSES.map(() => '?').join(', ')})
  AND p.deleted_at IS NULL AND p.is_active = 1`;

/** The store's most ordered items over the lookback window, and the items ordered most recently. */
export function orderedProducts(
  db: Db,
  settings: QuickOrderSettings,
): { frequent: string[]; recent: string[] } {
  const frequent = settings.frequent.enabled
    ? (
        db
          .prepare(
            `SELECT oi.product_id
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             JOIN products p ON p.id = oi.product_id
             WHERE o.created_at >= datetime(?, ?) AND ${SOLD_ITEM_FILTER}
             GROUP BY oi.product_id
             ORDER BY SUM(oi.quantity) DESC, oi.product_id
             LIMIT ?`,
          )
          .all(
            now(),
            `-${settings.frequent.lookbackDays} days`,
            ...TERMINAL_ITEM_STATUSES,
            settings.frequent.limit,
          ) as { product_id: string }[]
      ).map((row) => String(row.product_id))
    : [];
  const recent = settings.recent.enabled
    ? (
        db
          .prepare(
            `SELECT oi.product_id
             FROM order_items oi
             JOIN orders o ON o.id = oi.order_id
             JOIN products p ON p.id = oi.product_id
             WHERE o.created_at >= datetime(?, '-30 days') AND ${SOLD_ITEM_FILTER}
             GROUP BY oi.product_id
             ORDER BY MAX(oi.created_at) DESC, MAX(oi.id) DESC
             LIMIT ?`,
          )
          .all(now(), ...TERMINAL_ITEM_STATUSES, settings.recent.limit) as { product_id: string }[]
      ).map((row) => String(row.product_id))
    : [];
  return { frequent, recent };
}

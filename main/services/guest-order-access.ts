import { getDatabase, getSettingValue, now as sqlNow, upsertSettings } from '../db';
import { clockNow } from '../lib/clock';
import { currentBusinessDate } from './attendance';
import {
  defaultOrderAccessConfig,
  evaluateStoreAccess,
  parseOrderAccessConfig,
  validateOrderAccess,
  type ManualOrderAccessState,
  type OrderAccessCode,
  type OrderAccessConfig,
  type OrderAccessDecision,
  type OrderAccessState,
  type StoreAccessVerdict,
  type TableAccess,
} from '../../shared/order-access-rules';

export const ORDER_ACCESS_CONFIG_KEY = 'order_access_config';

type Db = ReturnType<typeof getDatabase>;

function storedConfig(): unknown {
  const raw = getSettingValue(ORDER_ACCESS_CONFIG_KEY);
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return { invalid: true };
  }
}

/** True once the day close for the current business date is recorded; the next business day reopens. */
export function businessDayClosed(db: Db = getDatabase()): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM cash_closures WHERE business_date = ? AND scope = 'day'")
      .get(currentBusinessDate(db)),
  );
}

export interface StoreOrderAccess extends StoreAccessVerdict {
  business_date: string;
  configured: boolean;
  /** What the settings page edits: the stored config, or the defaults when none is stored. */
  config: OrderAccessConfig;
}

/**
 * The store's ordering state now. With `at`, the weekly hours are judged at that instant (when the
 * guest ordered) while a pause, close or day close still applies now.
 */
export function storeOrderAccess(options: { at?: Date } = {}): StoreOrderAccess {
  const db = getDatabase();
  const raw = storedConfig();
  const closed = businessDayClosed(db);
  const evaluate = (instant: Date) =>
    evaluateStoreAccess({ config: raw, now: instant, businessDayClosed: closed });
  const current = evaluate(clockNow());
  const hoursOnly = current.code === null || current.code === 'OUTSIDE_BUSINESS_HOURS';
  const verdict = options.at && hoursOnly ? evaluate(options.at) : current;
  return {
    state: verdict.state,
    code: verdict.code,
    business_date: currentBusinessDate(db),
    configured: raw !== null,
    config: parseOrderAccessConfig(raw) ?? defaultOrderAccessConfig(getSettingValue('timezone')),
  };
}

/**
 * Every guest order passes here before it reaches the bill: table-QR orders from the Server App
 * (directly or through the relay) and cloud orders the POS ingests.
 * `scope: 'staff'` is staff accepting an order by hand: only a stale cloud order is still refused.
 */
export function checkGuestOrderAccess(input: {
  table: TableAccess;
  placedAt?: Date;
  scope?: 'guest' | 'staff';
}): OrderAccessDecision {
  const access = storeOrderAccess(input.placedAt ? { at: input.placedAt } : {});
  const order = input.placedAt
    ? { createdAt: input.placedAt, maxAgeS: access.config.max_order_age_s, now: clockNow() }
    : undefined;
  if (input.scope === 'staff') {
    return validateOrderAccess({ store: { state: 'OPEN', code: null }, table: 'open', order });
  }
  return validateOrderAccess({ store: access, table: input.table, order });
}

export class OrderAccessConfigError extends Error {}

export interface OrderAccessAuditRow {
  id: number;
  actor_user_id: string | null;
  actor_name: string | null;
  action: 'state_changed' | 'settings_changed';
  from_state: string | null;
  to_state: string | null;
  details_json: string | null;
  created_at: string;
}

/** Saves the settings page; every change is audited against the signed-in actor. */
export function updateOrderAccessConfig(
  input: Partial<Omit<OrderAccessConfig, 'v'>>,
  actor: string,
): StoreOrderAccess {
  const db = getDatabase();
  db.transaction(() => {
    const before = storeOrderAccess();
    const merged = parseOrderAccessConfig({ ...before.config, ...input, v: 1 });
    if (!merged) throw new OrderAccessConfigError('Invalid ordering settings');
    upsertSettings({ [ORDER_ACCESS_CONFIG_KEY]: JSON.stringify(merged) });
    const withoutState = (config: OrderAccessConfig) => JSON.stringify({ ...config, manual_state: undefined });
    const settings = withoutState(merged);
    const insert = db.prepare(
      `INSERT INTO order_access_audit (actor_user_id, action, from_state, to_state, details_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    );
    if (merged.manual_state !== before.config.manual_state) {
      insert.run(actor, 'state_changed', before.config.manual_state, merged.manual_state, null, sqlNow());
    }
    if (!before.configured || settings !== withoutState(before.config)) {
      insert.run(actor, 'settings_changed', null, null, settings, sqlNow());
    }
  })();
  return storeOrderAccess();
}

export function setManualOrderAccessState(state: ManualOrderAccessState, actor: string) {
  return updateOrderAccessConfig({ manual_state: state }, actor);
}

export function orderAccessAudit(limit = 50): OrderAccessAuditRow[] {
  return getDatabase()
    .prepare(
      `SELECT a.id, a.actor_user_id, u.name AS actor_name, a.action, a.from_state, a.to_state,
              a.details_json, a.created_at
       FROM order_access_audit a LEFT JOIN users u ON u.id = a.actor_user_id
       ORDER BY a.id DESC LIMIT ?`,
    )
    .all(Math.max(1, Math.min(200, Math.trunc(limit) || 50))) as OrderAccessAuditRow[];
}

/**
 * What the heartbeat carries so the cloud judges the same rules between beats: the stored config
 * as-is (an invalid one stays invalid, so the cloud fails closed too) and the day-close flag.
 */
export function orderAccessSnapshot(): {
  state: OrderAccessState;
  code: OrderAccessCode | null;
  business_date: string;
  business_day_closed: boolean;
  config: unknown;
} {
  const access = storeOrderAccess();
  return {
    state: access.state,
    code: access.code,
    business_date: access.business_date,
    business_day_closed: businessDayClosed(),
    config: storedConfig(),
  };
}

import type { Sql, TransactionSql } from 'postgres';
import { LEGACY_INSTALLATION, stateKey, type StateStore } from './heartbeat';
import type { MonitorSettings, StoredState } from './pos-status';
import {
  DEFAULT_MAX_ORDER_AGE_S,
  evaluateStoreAccess,
  parseOrderAccessConfig,
  validateOrderAccess,
  type OrderAccessDecision,
  type StoreAccessVerdict,
  type TableAccess,
} from './order-access-rules';

type Db = Sql | TransactionSql;

export interface CloudStoreAccess {
  store: StoreAccessVerdict;
  lastSeenAt: Date | null;
  offlineAfterS: number;
  maxOrderAgeS: number;
}

/**
 * The branch's ordering state as the POS last reported it. No report, or one older than the
 * offline threshold, means the POS is unavailable; a report the rules cannot read fails closed.
 * A POS too old to send the snapshot, or the heartbeat at all, is treated as an unconfigured store
 * (open, no hours); without a heartbeat its connector poll decides whether it is online.
 */
export async function readCloudStoreAccess(
  db: Db,
  options: {
    store: StateStore;
    settings: { get(): Promise<MonitorSettings> };
    tenantId: string;
    branchId: string;
    installationId: string | null;
    now: Date;
  },
): Promise<CloudStoreAccess> {
  const { tenantId, branchId, now } = options;
  const settings = await options.settings.get();
  const offlineAfterS = settings.offline_after_s;
  const unknown = (): CloudStoreAccess => ({
    store: { state: 'UNKNOWN', code: 'STORE_STATUS_UNKNOWN' },
    lastSeenAt: now,
    offlineAfterS,
    maxOrderAgeS: DEFAULT_MAX_ORDER_AGE_S,
  });
  const installations = options.installationId
    ? [options.installationId]
    : (await db<{ id: string }[]>`
        SELECT id FROM connector_installations
        WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND revoked_at IS NULL`)
        .map((row) => row.id)
        .concat(LEGACY_INSTALLATION);
  let states: (StoredState | null)[];
  try {
    states = await options.store.readMany(
      installations.map((installationId) => stateKey({ tenantId, branchId, installationId })),
    );
  } catch {
    return unknown();
  }
  let latest: StoredState | null = null;
  for (const state of states) {
    if (state && (!latest || Date.parse(state.received_at) > Date.parse(latest.received_at))) latest = state;
  }
  if (!latest) {
    // A POS build without the heartbeat never writes state; its connector poll is the only liveness signal.
    const polledAt = await lastConnectorPoll(db, tenantId, branchId, options.installationId);
    return {
      store: { state: polledAt ? 'OPEN' : 'UNKNOWN', code: null },
      lastSeenAt: polledAt,
      offlineAfterS,
      maxOrderAgeS: DEFAULT_MAX_ORDER_AGE_S,
    };
  }
  const lastSeenAt = new Date(latest.received_at);
  if (!Number.isFinite(lastSeenAt.getTime())) return unknown();
  const snapshot = latest.heartbeat.order_access;
  const config = snapshot ? snapshot.config : null;
  return {
    store: evaluateStoreAccess({ config, now, businessDayClosed: snapshot?.business_day_closed === true }),
    lastSeenAt,
    offlineAfterS,
    maxOrderAgeS: parseOrderAccessConfig(config)?.max_order_age_s ?? DEFAULT_MAX_ORDER_AGE_S,
  };
}

async function lastConnectorPoll(db: Db, tenantId: string, branchId: string, installationId: string | null): Promise<Date | null> {
  const [row] = await db<{ last_seen_at: Date | null }[]>`
    SELECT max(last_seen_at) AS last_seen_at FROM connector_installations
    WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND revoked_at IS NULL
      AND (${installationId}::uuid IS NULL OR id = ${installationId}::uuid)`;
  const seen = row?.last_seen_at ? new Date(row.last_seen_at) : null;
  return seen && Number.isFinite(seen.getTime()) ? seen : null;
}

export function decideCloudOrder(access: CloudStoreAccess, table: TableAccess, now: Date): OrderAccessDecision {
  return validateOrderAccess({
    store: access.store,
    pos: { lastSeenAt: access.lastSeenAt, offlineAfterS: access.offlineAfterS, now },
    table,
  });
}

/**
 * Orders the POS never took in time: never fetched by the connector means EXPIRED (it cannot be
 * on the POS); fetched but never acknowledged means DELIVERY_UNKNOWN until the POS acknowledges
 * or rejects it under the same order id, so a lost ACK never becomes a second kitchen ticket.
 */
export async function expireStaleOrders(
  db: Db,
  { tenantId, branchId }: { tenantId: string; branchId: string },
  maxOrderAgeS: number,
): Promise<number> {
  const expired = await db`
    UPDATE orders o SET status = CASE WHEN o.pos_fetched_at IS NULL THEN 'expired' ELSE 'delivery_unknown' END,
      reject_reason = CASE WHEN o.pos_fetched_at IS NULL THEN 'ORDER_EXPIRED' ELSE o.reject_reason END
    WHERE o.tenant_id = ${tenantId} AND o.branch_id = ${branchId}
      AND o.status IN ('created', 'sent_to_pos')
      AND o.created_at < clock_timestamp() - make_interval(secs => ${maxOrderAgeS})
    RETURNING o.id, o.status`;
  const gone = expired.filter((row) => row.status === 'expired').map((row) => row.id as string);
  if (gone.length) {
    await db`
      UPDATE connector_deliveries d SET status = 'expired', last_error = 'ORDER_EXPIRED'
      FROM outbox_events e
      WHERE (e.id, e.tenant_id, e.branch_id) = (d.event_id, d.tenant_id, d.branch_id)
        AND d.tenant_id = ${tenantId} AND d.branch_id = ${branchId} AND d.status = 'pending'
        AND e.kind = 'order.created' AND e.payload->>'order_id' = ANY(${gone}::text[])`;
  }
  return expired.length;
}

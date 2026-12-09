import { Elysia, t } from 'elysia';
import { Value } from '@sinclair/typebox/value';
import type { Sql } from 'postgres';
import type Redis from 'ioredis';
import type { ConnectorIdentity } from './connector-auth';
import { readConnectorJson } from './connector-json';
import { attemptLimiter } from './pairing';
import { inTenant } from './tenant-scope';
import {
  deriveStatus,
  resolveSettings,
  SERVICE_KEYS,
  statusFingerprint,
  type Heartbeat,
  type MonitorSettings,
  type StoredState,
} from './pos-status';

const MAX_HEARTBEAT_BYTES = 8_192;
const STATE_TTL_S = 7 * 86_400;
const SETTINGS_CACHE_MS = 30_000;

export const stateKey = (scope: { tenantId: string; branchId: string; installationId: string }) =>
  `pos:state:${scope.tenantId}:${scope.branchId}:${scope.installationId}`;

export interface StateStore {
  read(key: string): Promise<StoredState | null>;
  readMany(keys: string[]): Promise<(StoredState | null)[]>;
  write(key: string, state: StoredState): Promise<void>;
}

const parseState = (raw: string | null): StoredState | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as StoredState;
  } catch {
    return null;
  }
};

export function redisStateStore(redis: Redis): StateStore {
  return {
    read: async (key) => parseState(await redis.get(key)),
    readMany: async (keys) => (keys.length ? (await redis.mget(...keys)).map(parseState) : []),
    write: async (key, state) => {
      await redis.set(key, JSON.stringify(state), 'EX', STATE_TTL_S);
    },
  };
}

/** Monitor settings with a short in-process cache; an edit applies within the cache window. */
export function monitorSettingsLoader(sql: Sql) {
  let cached: { at: number; value: MonitorSettings } | null = null;
  return {
    async get(): Promise<MonitorSettings> {
      if (cached && Date.now() - cached.at < SETTINGS_CACHE_MS) return cached.value;
      const [row] = await sql<{ settings: unknown }[]>`SELECT settings FROM monitor_settings WHERE id`;
      cached = { at: Date.now(), value: resolveSettings(row?.settings) };
      return cached.value;
    },
    invalidate() {
      cached = null;
    },
  };
}
export type SettingsLoader = ReturnType<typeof monitorSettingsLoader>;

export interface HistoryRow {
  tenantId: string;
  branchId: string;
  installationId: string;
  status: string;
  health: string;
  reason: string | null;
  snapshot: Record<string, unknown>;
}

const ServiceState = t.Union(['ok', 'warning', 'error', 'unknown', 'off'].map((s) => t.Literal(s)));
const Service = t.Object({
  status: ServiceState,
  detail: t.Optional(t.String({ maxLength: 120 })),
  at: t.Optional(t.String({ maxLength: 40 })),
});
const Percent = t.Union([t.Null(), t.Number({ minimum: 0, maximum: 100 })]);
const Count = t.Union([t.Null(), t.Integer({ minimum: 0, maximum: 1_000_000_000 })]);

export const HeartbeatBody = t.Object({
  v: t.Literal(1),
  sent_at: t.String({ maxLength: 40 }),
  app_version: t.String({ minLength: 1, maxLength: 40 }),
  device: t.Object({
    os: t.String({ maxLength: 40 }),
    os_release: t.Optional(t.String({ maxLength: 60 })),
    arch: t.Optional(t.String({ maxLength: 20 })),
    device_name: t.Optional(t.String({ maxLength: 64 })),
    uptime_s: t.Optional(t.Integer({ minimum: 0 })),
  }),
  health: t.Object({
    cpu_percent: Percent,
    ram_used_percent: Percent,
    ram_total_mb: Count,
    disk_used_percent: Percent,
    disk_free_mb: Count,
  }),
  business_open: t.Union([t.Null(), t.Boolean()]),
  services: t.Partial(t.Object(Object.fromEntries(SERVICE_KEYS.map((key) => [key, Service])))),
  sync: t.Optional(t.Object({
    outbox_pending: t.Optional(Count),
    outbox_oldest_s: t.Optional(Count),
    report_last_success_at: t.Optional(t.Union([t.Null(), t.String({ maxLength: 40 })])),
  })),
  kitchen_standard_minutes: t.Optional(t.Integer({ minimum: 1, maximum: 240 })),
  order_admission: t.Optional(t.Object({
    state: t.Union([t.Literal('OPEN'), t.Literal('PAUSED'), t.Literal('CLOSING'), t.Literal('CLOSED')]),
    business_date: t.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}$' }),
  })),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/**
 * Connector side: a paired POS reports its health. Tenant, branch and device come only from the
 * token. The latest state goes to Redis; Postgres gets a row only when the status changes.
 */
export function connectorHeartbeat(options: {
  authorize(request: Request): Promise<ConnectorIdentity | null>;
  store: StateStore;
  settings: { get(): Promise<MonitorSettings> };
  recordHistory(row: HistoryRow): Promise<void>;
  recordDevice(scope: { tenantId: string; branchId: string; installationId: string }, appVersion: string, device: Heartbeat['device']): Promise<void>;
  recordOrderAdmission?: (
    scope: { tenantId: string; branchId: string; installationId: string },
    heartbeat: Heartbeat & { order_admission: NonNullable<Heartbeat['order_admission']> },
    receivedAt: string,
    offlineAfterSeconds: number,
  ) => Promise<void>;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const limiter = attemptLimiter(6, 60_000, now);
  // Authenticate before validating, so callers without a token learn nothing about the payload.
  return new Elysia().post('/api/v1/connectors/heartbeat', async ({ request }) => {
    const identity = await options.authorize(request);
    if (!identity) return json({ code: 'unauthorized' }, 401);
    if (!identity.installationId) return json({ code: 'installation_required' }, 403);
    const payload = await readConnectorJson(request, MAX_HEARTBEAT_BYTES);
    if (payload.kind === 'too_large') return json({ code: 'too_large' }, 413);
    if (payload.kind === 'invalid') return json({ code: 'invalid_heartbeat' }, 422);
    const body = payload.value;
    if (!Value.Check(HeartbeatBody, body)) return json({ code: 'invalid_heartbeat' }, 422);
    if (!limiter.allow(identity.installationId)) return json({ code: 'too_many_heartbeats' }, 429);
    const scope = { tenantId: identity.tenantId, branchId: identity.branchId, installationId: identity.installationId };
    const settings = await options.settings.get();
    const at = now();
    const heartbeat = Value.Clean(HeartbeatBody, body) as Heartbeat;
    const key = stateKey(scope);
    let previous: StoredState | null;
    const next: StoredState = { received_at: new Date(at).toISOString(), heartbeat };
    try {
      if (heartbeat.order_admission) {
        await options.recordOrderAdmission?.(
          scope, { ...heartbeat, order_admission: heartbeat.order_admission }, next.received_at, settings.offline_after_s,
        );
      }
      previous = await options.store.read(key);
      await options.store.write(key, next);
    } catch {
      return json({ code: 'state_unavailable' }, 503);
    }
    const before = deriveStatus({ paired: true, state: previous, now: at }, settings);
    const after = deriveStatus({ paired: true, state: next, now: at }, settings);
    if (statusFingerprint(before) !== statusFingerprint(after)) {
      await options.recordHistory({
        ...scope,
        status: after.status,
        health: after.health,
        reason: previous ? (before.status === after.status ? 'services_changed' : `from_${before.status}`) : 'first_heartbeat',
        snapshot: { health: heartbeat.health, issues: after.issues, sync: heartbeat.sync ?? null, business_open: heartbeat.business_open },
      }).catch(() => {});
    }
    const prior = previous?.heartbeat;
    if (!prior || prior.app_version !== heartbeat.app_version || JSON.stringify(prior.device) !== JSON.stringify(heartbeat.device)) {
      await options.recordDevice(scope, heartbeat.app_version, heartbeat.device).catch(() => {});
    }
    return json({
      ok: true,
      received_at: next.received_at,
      interval_s: settings.heartbeat_interval_s,
      warning_after_s: settings.warning_after_s,
      offline_after_s: settings.offline_after_s,
    });
  }, { parse: 'none' });
}

export const postgresOrderAdmission = (sql: Sql): NonNullable<Parameters<typeof connectorHeartbeat>[0]['recordOrderAdmission']> =>
  (scope, heartbeat, receivedAt, offlineAfterSeconds) => inTenant(sql, scope, async (tx) => {
    const state = heartbeat.order_admission.state;
    const ready = state === 'OPEN' && heartbeat.business_open === true &&
      (['local_api', 'database', 'qr_connector', 'qr_ordering'] as const)
        .every((key) => heartbeat.services[key]?.status === 'ok');
    const readyUntil = ready
      ? new Date(Date.parse(receivedAt) + offlineAfterSeconds * 1000).toISOString()
      : null;
    await tx`
      UPDATE branches SET order_admission_state = ${state}, order_admission_received_at = ${receivedAt}
      WHERE tenant_id = ${scope.tenantId} AND id = ${scope.branchId}
        AND (order_admission_received_at IS NULL OR order_admission_received_at < ${receivedAt})
    `;
    await tx`
      UPDATE connector_installations
      SET qr_readiness_received_at = ${receivedAt}, qr_ready_until = ${readyUntil}
      WHERE id = ${scope.installationId} AND tenant_id = ${scope.tenantId}
        AND branch_id = ${scope.branchId} AND revoked_at IS NULL
        AND (qr_readiness_received_at IS NULL OR qr_readiness_received_at < ${receivedAt})
    `;
  });

export const postgresHistory = (sql: Sql) => async (row: HistoryRow) => {
  await sql`
    INSERT INTO pos_status_history (tenant_id, branch_id, installation_id, status, health, reason, snapshot)
    VALUES (${row.tenantId}, ${row.branchId}, ${row.installationId}, ${row.status}, ${row.health}, ${row.reason}, ${sql.json(row.snapshot as never)})`;
};

export const postgresDevice = (sql: Sql) =>
  async (scope: { tenantId: string; branchId: string; installationId: string }, appVersion: string, device: Heartbeat['device']) => {
    await sql`
      UPDATE connector_installations SET app_version = ${appVersion}, device_info = ${sql.json(device as never)}
      WHERE id = ${scope.installationId} AND tenant_id = ${scope.tenantId} AND branch_id = ${scope.branchId}`;
  };

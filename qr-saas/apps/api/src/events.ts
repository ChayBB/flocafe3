import { Elysia } from 'elysia';
import type { Sql } from 'postgres';
import { randomUUID } from 'node:crypto';
import type { ConnectorIdentity } from './connector-auth';
import { readConnectorJson } from './connector-json';
import { attemptLimiter } from './pairing';

export type Severity = 'info' | 'warning' | 'error' | 'critical';

const MAX_BATCH_BYTES = 65_536;
const MAX_BATCH_EVENTS = 100;
const MAX_FUTURE_MS = 10 * 60_000;
const MAX_PAST_MS = 30 * 86_400_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Event types a POS may send, with the severity the Cloud assigns and the metadata keys it keeps.
 * Severity is decided here so a device cannot escalate its own events.
 */
export const POS_EVENT_TYPES: Record<string, { severity: Severity; keys: readonly string[] }> = {
  'pos.started': { severity: 'info', keys: ['app_version'] },
  'pos.operation_failed': { severity: 'error', keys: ['reason_code', 'operation', 'stage', 'capture_point'] },
  'order.created': { severity: 'info', keys: ['source', 'item_count'] },
  'order.cancelled': { severity: 'warning', keys: ['source'] },
  'order.item_voided': { severity: 'warning', keys: ['item_count'] },
  'order.completed': { severity: 'info', keys: ['source'] },
  'order.failed': { severity: 'error', keys: ['reason_code', 'operation', 'stage'] },
  'kitchen.started': { severity: 'info', keys: ['standard_minutes'] },
  'kitchen.ready': { severity: 'info', keys: ['elapsed_s'] },
  'kitchen.served': { severity: 'info', keys: [] },
  'bill.refunded': { severity: 'warning', keys: ['scope'] },
  'payment.failed': { severity: 'error', keys: ['reason_code', 'operation', 'stage'] },
  'printer.job_sent': { severity: 'info', keys: ['kind'] },
  'printer.job_failed': { severity: 'error', keys: ['kind', 'failure_class'] },
  'qr.order_acked': { severity: 'info', keys: ['latency_s'] },
  'qr.order_failed': { severity: 'error', keys: ['reason_code'] },
  'security.order_access_denied': { severity: 'warning', keys: ['reason_code', 'channel', 'repeat_count'] },
  'sync.failed': { severity: 'warning', keys: ['reason_code', 'http_status'] },
  'sync.recovered': { severity: 'info', keys: ['down_s'] },
  'sync.outbox_rejected': { severity: 'warning', keys: ['rejected'] },
  'sync.outbox_dropped': { severity: 'warning', keys: ['dropped'] },
};

export const CLOUD_EVENT_TYPES = ['pos.status_changed', 'security.pos_revoked', 'security.pairing_used', 'security.order_access_denied'] as const;

const SECRET_LIKE = [
  /bearer\s+\S+/i,
  /(token|secret|password|passwd|api[_-]?key|authorization)\s*[:=]/i,
  /[A-Za-z0-9+/_]{32,}={0,2}/,
  /\b\d{13,19}\b/,
];
const looksSecret = (value: string) => SECRET_LIKE.some((pattern) => pattern.test(value));

const shortText = (value: unknown, max: number): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, max);
  return trimmed && !looksSecret(trimmed) ? trimmed : null;
};

/** Keeps only allowlisted keys with scalar values; strings that look like secrets are dropped. */
export function cleanMetadata(raw: unknown, keys: readonly string[]): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const key of keys) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === null || typeof value === 'boolean') out[key] = value;
    else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'string') {
      const text = shortText(value, 80);
      if (text !== null) out[key] = text;
    }
  }
  return out;
}

export interface EventRow {
  tenant_id: string;
  branch_id: string;
  event_id: string;
  installation_id: string | null;
  event_type: string;
  schema_version: number;
  source: 'pos' | 'cloud';
  severity: Severity;
  occurred_at: Date;
  correlation_id: string | null;
  order_ref: string | null;
  bill_ref: string | null;
  actor_ref: string | null;
  message: string | null;
  metadata: Record<string, unknown>;
}

export type EventResult = { event_id: string | null; result: 'accepted' | 'duplicate' | 'rejected'; reason?: string };

/** Validates one POS event; tenant, branch and device always come from the token. */
export function normalizeEvent(raw: unknown, identity: { tenantId: string; branchId: string; installationId: string }, at: number): EventRow | { reason: string; event_id: string | null } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { reason: 'invalid_event', event_id: null };
  const event = raw as Record<string, unknown>;
  const eventId = typeof event.event_id === 'string' && UUID.test(event.event_id) ? event.event_id.toLowerCase() : null;
  if (!eventId) return { reason: 'invalid_event_id', event_id: null };
  const spec = typeof event.type === 'string' ? POS_EVENT_TYPES[event.type] : undefined;
  if (!spec || !Object.hasOwn(POS_EVENT_TYPES, event.type as string)) return { reason: 'unknown_type', event_id: eventId };
  if (event.v !== undefined && event.v !== 1) return { reason: 'unsupported_version', event_id: eventId };
  const occurred = typeof event.occurred_at === 'string' ? Date.parse(event.occurred_at) : NaN;
  if (!Number.isFinite(occurred)) return { reason: 'invalid_time', event_id: eventId };
  const metadata: Record<string, unknown> = cleanMetadata(event.metadata, spec.keys);
  let occurredAt = occurred;
  if (occurred > at + MAX_FUTURE_MS || occurred < at - MAX_PAST_MS) {
    occurredAt = at;
    metadata.clock_adjusted = true;
  }
  return {
    tenant_id: identity.tenantId,
    branch_id: identity.branchId,
    event_id: eventId,
    installation_id: identity.installationId,
    event_type: event.type as string,
    schema_version: 1,
    source: 'pos',
    severity: spec.severity,
    occurred_at: new Date(occurredAt),
    correlation_id: shortText(event.correlation_id, 80),
    order_ref: shortText(event.order_ref, 80),
    bill_ref: shortText(event.bill_ref, 80),
    actor_ref: shortText(event.actor_ref, 80),
    message: shortText(event.message, 200),
    metadata,
  };
}

export interface EventSink {
  insert(rows: EventRow[]): Promise<Set<string>>;
}

export const postgresEventSink = (sql: Sql): EventSink => ({
  async insert(rows) {
    if (!rows.length) return new Set();
    const inserted = await sql<{ event_id: string }[]>`
      INSERT INTO pos_events ${sql(rows.map((row) => ({ ...row, metadata: sql.json(row.metadata as never) })) as never)}
      ON CONFLICT DO NOTHING RETURNING event_id`;
    return new Set(inserted.map((row) => row.event_id));
  },
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

/** Connector side: a paired POS uploads a batch from its local outbox; each event gets its own result. */
export function connectorEvents(options: {
  authorize(request: Request): Promise<ConnectorIdentity | null>;
  sink: EventSink;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const limiter = attemptLimiter(30, 60_000, now);
  return new Elysia().post('/api/v1/connectors/events', async ({ request }) => {
    const identity = await options.authorize(request);
    if (!identity) return json({ code: 'unauthorized' }, 401);
    if (!identity.installationId) return json({ code: 'installation_required' }, 403);
    const payload = await readConnectorJson(request, MAX_BATCH_BYTES);
    if (payload.kind === 'too_large') return json({ code: 'too_large' }, 413);
    if (payload.kind === 'invalid') return json({ code: 'invalid_batch' }, 422);
    const body = payload.value;
    const events = (body as { events?: unknown })?.events;
    if ((body as { v?: unknown })?.v !== 1 || !Array.isArray(events) || events.length === 0) return json({ code: 'invalid_batch' }, 422);
    if (events.length > MAX_BATCH_EVENTS) return json({ code: 'too_many_events' }, 413);
    if (!limiter.allow(identity.installationId)) return json({ code: 'too_many_requests' }, 429);
    const at = now();
    const scope = { tenantId: identity.tenantId, branchId: identity.branchId, installationId: identity.installationId };
    const results: EventResult[] = [];
    const rows: EventRow[] = [];
    const seen = new Set<string>();
    for (const item of events) {
      const normalized = normalizeEvent(item, scope, at);
      if ('reason' in normalized) {
        results.push({ event_id: normalized.event_id, result: 'rejected', reason: normalized.reason });
      } else if (seen.has(normalized.event_id)) {
        results.push({ event_id: normalized.event_id, result: 'duplicate' });
      } else {
        seen.add(normalized.event_id);
        rows.push(normalized);
        results.push({ event_id: normalized.event_id, result: 'accepted' });
      }
    }
    let inserted: Set<string>;
    try {
      inserted = await options.sink.insert(rows);
    } catch {
      return json({ code: 'events_unavailable' }, 503);
    }
    for (const result of results) {
      if (result.result === 'accepted' && result.event_id && !inserted.has(result.event_id)) result.result = 'duplicate';
    }
    return json({ ok: true, results });
  }, { parse: 'none' });
}

/** Records an event the Cloud observed itself (status change, revoke, pairing). Never throws. */
export async function recordCloudEvent(sql: Sql, event: {
  tenantId: string;
  branchId: string;
  installationId?: string | null;
  type: typeof CLOUD_EVENT_TYPES[number];
  severity: Severity;
  message?: string | null;
  actorRef?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await postgresEventSink(sql).insert([{
      tenant_id: event.tenantId,
      branch_id: event.branchId,
      event_id: randomUUID(),
      installation_id: event.installationId ?? null,
      event_type: event.type,
      schema_version: 1,
      source: 'cloud',
      severity: event.severity,
      occurred_at: new Date(),
      correlation_id: null,
      order_ref: null,
      bill_ref: null,
      actor_ref: event.actorRef ?? null,
      message: event.message?.slice(0, 200) ?? null,
      metadata: event.metadata ?? {},
    }]);
  } catch {
    // Monitoring must never break the action that produced the event.
  }
}

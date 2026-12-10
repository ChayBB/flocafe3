import { readConnectorJson } from './connector-json';
import { connectorLiveSnapshots } from './business-live';
import { expect, test } from 'bun:test';
import { cleanMetadata, connectorEvents, normalizeEvent, type EventRow, type EventSink } from './events';
import { decodeCursor, encodeCursor, TRANSITIONS } from './incident-center';
import { dedupeKey, evaluateRules, ramTracker, resolveThreshold, validateThreshold, type Rule, type RuleInputs } from './incidents';
import { can } from './permissions';
import { DEFAULT_MONITOR_SETTINGS, type StoredState } from './pos-status';

const scope = { tenantId: '11111111-1111-4111-8111-111111111111', branchId: '22222222-2222-4222-8222-222222222222', installationId: '33333333-3333-4333-8333-333333333333' };
const NOW = Date.parse('2026-12-05T12:00:00Z');
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const event = (n: number, patch: Record<string, unknown> = {}) => ({ event_id: id(n), type: 'order.created', occurred_at: '2026-12-05T11:59:00Z', ...patch });

function eventsHarness(options: { identity?: unknown; failSink?: boolean; existing?: string[] } = {}) {
  const stored: EventRow[] = [];
  const existing = new Set(options.existing ?? []);
  const sink: EventSink = {
    insert: async (rows) => {
      if (options.failSink) throw Error('down');
      const fresh = rows.filter((row) => !existing.has(row.event_id));
      fresh.forEach((row) => { existing.add(row.event_id); stored.push(row); });
      return new Set(fresh.map((row) => row.event_id));
    },
  };
  const app = connectorEvents({
    authorize: async (request) => (request.headers.get('authorization') === 'Bearer good'
      ? (options.identity === undefined ? scope : options.identity) as never : null),
    sink,
    now: () => NOW,
  });
  const send = (payload: unknown, token = 'good') => app.handle(new Request('http://localhost/api/v1/connectors/events', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: typeof payload === 'string' ? payload : JSON.stringify(payload),
  }));
  return { stored, send };
}

test('events: tenant and branch come from the token, severity from the Cloud, results per event', async () => {
  const h = eventsHarness({ existing: [id(2)] });
  const response = await h.send({ v: 1, events: [
    event(1, { tenant_id: 'evil', severity: 'critical', metadata: { source: 'qr', item_count: 3, card: '4111111111111111', extra: 'x' } }),
    event(2),
    event(1),
    event(3, { type: 'security.pos_revoked' }),
    { event_id: 'not-a-uuid', type: 'order.created', occurred_at: '2026-12-05T11:59:00Z' },
    event(4, { occurred_at: 'yesterday' }),
  ] });
  expect(response.status).toBe(200);
  const { results } = await response.json() as { results: { event_id: string | null; result: string; reason?: string }[] };
  expect(results.map((r) => r.result)).toEqual(['accepted', 'duplicate', 'duplicate', 'rejected', 'rejected', 'rejected']);
  expect(results[3].reason).toBe('unknown_type');
  expect(results[4].reason).toBe('invalid_event_id');
  expect(h.stored).toHaveLength(1);
  expect(h.stored[0]).toMatchObject({ tenant_id: scope.tenantId, branch_id: scope.branchId, installation_id: scope.installationId, severity: 'info', source: 'pos' });
  expect(h.stored[0].metadata).toEqual({ source: 'qr', item_count: 3 });
});

test('event validation isolates unsupported schemas and uses UTF-8 byte size', async () => {
  const h = eventsHarness();
  const response = await h.send({ v: 1, events: [event(1, { v: 2 }), event(2, { type: 'constructor' }), event(3)] });
  const { results } = await response.json() as { results: { reason?: string }[] };
  expect(results.map((entry) => entry.reason ?? null)).toEqual(['unsupported_version', 'unknown_type', null]);
  expect(h.stored.map((row) => row.event_id)).toEqual([id(3)]);
  expect((await h.send({ v: 1, events: [event(4, { message: 'ก'.repeat(25_000) })] })).status).toBe(413);
});

test('connector byte limits apply to streamed payloads and permit UTF-8 across chunks', async () => {
  const bytes = new TextEncoder().encode(JSON.stringify({ text: 'ก' }));
  const stream = new ReadableStream({ start(controller) {
    controller.enqueue(bytes.slice(0, 10));
    controller.enqueue(bytes.slice(10));
    controller.close();
  } });
  expect(await readConnectorJson(new Request('http://localhost', { method: 'POST', body: stream }), bytes.length))
    .toEqual({ kind: 'json', value: { text: 'ก' } });
  expect(await readConnectorJson(new Request('http://localhost', { method: 'POST', body: bytes }), bytes.length - 1))
    .toEqual({ kind: 'too_large' });
});

test('live snapshot rejects unrecognized fields and authenticates before reading', async () => {
  const path = 'http://localhost/api/v1/connectors/business-live';
  const app = connectorLiveSnapshots(undefined as never, async (request) =>
    request.headers.has('authorization') ? scope : null);
  const send = (body: string, authenticated: boolean) => app.handle(new Request(path, {
    method: 'POST', headers: authenticated ? { authorization: 'fixture' } : {}, body,
  }));
  expect((await send('bad JSON', false)).status).toBe(401);
  expect((await send('ก'.repeat(40_000), true)).status).toBe(413);
  const unexpected = { v: 1, captured_at: new Date().toISOString(), currency: 'THB', truncated: false,
    kitchen: { pending: 0, preparing: 0, ready: 0, overdue: 0 }, orders: [], unsupported: true };
  expect((await send(JSON.stringify(unexpected), true)).status).toBe(422);
});

test('events: auth before validation, size and count limits, sink failure', async () => {
  const anonymous = await eventsHarness().send({}, 'bad');
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toEqual({ code: 'unauthorized' });
  expect((await eventsHarness({ identity: { ...scope, installationId: null } }).send({ v: 1, events: [event(1)] })).status).toBe(403);
  expect((await eventsHarness().send('{nope')).status).toBe(422);
  expect((await eventsHarness().send({ v: 1, events: [] })).status).toBe(422);
  expect((await eventsHarness().send({ v: 1, events: Array.from({ length: 101 }, (_, n) => event(n + 1)) })).status).toBe(413);
  expect((await eventsHarness().send({ v: 1, events: [event(1, { message: 'x'.repeat(70_000) })] })).status).toBe(413);
  expect((await eventsHarness({ failSink: true }).send({ v: 1, events: [event(1)] })).status).toBe(503);
  const flood = eventsHarness();
  const statuses: number[] = [];
  for (let n = 0; n < 31; n += 1) statuses.push((await flood.send({ v: 1, events: [event(n + 1)] })).status);
  expect(statuses.at(-1)).toBe(429);
});

test('events: secrets and long values are dropped, skewed clocks are clamped', () => {
  expect(cleanMetadata({ reason_code: 'Bearer abc.def', stage: 'token=abc', operation: 'pay' }, ['reason_code', 'stage', 'operation'])).toEqual({ operation: 'pay' });
  expect(cleanMetadata({ kind: 'A'.repeat(40) }, ['kind'])).toEqual({});
  const row = normalizeEvent(event(9, { occurred_at: '2030-01-01T00:00:00Z', correlation_id: id(5), message: 'password: hunter2' }), scope, NOW);
  expect('reason' in row).toBe(false);
  if ('reason' in row) return;
  expect(row.occurred_at.getTime()).toBe(NOW);
  expect(row.metadata.clock_adjusted).toBe(true);
  expect(row.correlation_id).toBe(id(5));
  expect(row.message).toBeNull();
});

const rules = (patch: Partial<Record<string, Partial<Rule>>> = {}): Rule[] => ([
  ['pos_offline', 'critical'], ['qr_ack_delay', 'error'], ['qr_retry_exceeded', 'error'], ['printer_errors', 'error'],
  ['sync_delay', 'warning'], ['disk_high', 'warning'], ['ram_high', 'warning'], ['kitchen_overdue', 'warning'],
] as const).map(([key, severity]) => ({ rule_key: key, enabled: true, severity, threshold: resolveThreshold(key, {}), ...patch[key] }));

const state = (ageS: number, patch: Record<string, unknown> = {}): StoredState => ({
  received_at: new Date(NOW - ageS * 1000).toISOString(),
  heartbeat: {
    v: 1, sent_at: '', app_version: '3.14.0', device: { os: 'win32' }, business_open: true, services: {},
    health: { cpu_percent: 5, ram_used_percent: 40, ram_total_mb: 8000, disk_used_percent: 40, disk_free_mb: 100_000 },
    ...patch,
  } as StoredState['heartbeat'],
});
const branch = (n: number, s: StoredState | null) => ({ tenant_id: scope.tenantId, branch_id: id(n), installation_id: id(100 + n), state: s });
const inputs = (patch: Partial<RuleInputs> = {}): RuleInputs => ({
  now: NOW, settings: DEFAULT_MONITOR_SETTINGS, branches: [], ackDelays: [], qrFailures: [], printerStreaks: [], kitchenOverdue: [], ...patch,
});

test('rules: offline, disk, sync and counted rules raise one finding each; offline suppresses ack delay', () => {
  const { findings, evaluated } = evaluateRules(rules(), inputs({
    branches: [
      branch(1, state(600)),
      branch(2, state(10, { health: { cpu_percent: 1, ram_used_percent: 10, ram_total_mb: 1, disk_used_percent: 95, disk_free_mb: 1 }, sync: { outbox_oldest_s: 400 } })),
      branch(3, state(10)),
    ],
    ackDelays: [{ tenant_id: scope.tenantId, branch_id: id(1), value: 4, oldest: 90 }, { tenant_id: scope.tenantId, branch_id: id(3), value: 1, oldest: 45 }],
    qrFailures: [{ tenant_id: scope.tenantId, branch_id: id(3), value: 2 }],
    printerStreaks: [{ tenant_id: scope.tenantId, branch_id: id(3), value: 3 }],
    kitchenOverdue: [{ tenant_id: scope.tenantId, branch_id: id(2), value: 2, oldest: 31 }],
  }), ramTracker());
  const keys = findings.map((f) => `${f.rule_key}:${f.branch_id.slice(-1)}`).sort();
  expect(keys).toEqual(['disk_high:2', 'kitchen_overdue:2', 'pos_offline:1', 'printer_errors:3', 'qr_ack_delay:3', 'sync_delay:2']);
  expect(findings.find((f) => f.rule_key === 'pos_offline')?.severity).toBe('critical');
  expect(evaluated.size).toBe(8);
});

test('rules: a failed input skips its rules so nothing auto-resolves; disabled rules raise nothing', () => {
  const { findings, evaluated } = evaluateRules(rules({ pos_offline: { enabled: false } }), inputs({
    branches: null, printerStreaks: null, ackDelays: [{ tenant_id: scope.tenantId, branch_id: id(1), value: 4 }],
  }), ramTracker());
  expect(findings).toEqual([]);
  expect(evaluated.has('pos_offline')).toBe(false);
  expect(evaluated.has('qr_ack_delay')).toBe(false);
  expect(evaluated.has('printer_errors')).toBe(false);
  expect(evaluated.has('kitchen_overdue')).toBe(true);
});

test('rules: memory must stay high for the sustain window', () => {
  const ram = ramTracker();
  const high = (now: number, used: number) => evaluateRules(rules(), inputs({
    now, branches: [branch(1, { ...state(0, { health: { cpu_percent: 1, ram_used_percent: used, ram_total_mb: 1, disk_used_percent: 1, disk_free_mb: 1 } }), received_at: new Date(now).toISOString() })],
  }), ram).findings.filter((f) => f.rule_key === 'ram_high').length;
  expect(high(NOW, 95)).toBe(0);
  expect(high(NOW + 200_000, 95)).toBe(0);
  expect(high(NOW + 300_000, 95)).toBe(1);
  expect(high(NOW + 315_000, 50)).toBe(0);
  expect(high(NOW + 330_000, 95)).toBe(0);
});

test('thresholds, dedupe keys, cursors, transitions and permissions', () => {
  expect(validateThreshold('qr_ack_delay', { after_s: 5 })).toBe('threshold_out_of_range');
  expect(validateThreshold('qr_ack_delay', { other: 5 })).toBe('unknown_threshold');
  expect(validateThreshold('ram_high', { percent: 85, sustain_s: 0 })).toBeNull();
  expect(resolveThreshold('disk_high', { percent: 2 })).toEqual({ percent: 90 });
  expect(dedupeKey({ rule_key: 'pos_offline', tenant_id: 't', branch_id: 'b' })).toBe('pos_offline:t:b');
  const cursor = encodeCursor('2026-12-05T12:00:00.000Z', id(7));
  expect(decodeCursor(cursor)).toEqual({ at: '2026-12-05T12:00:00.000Z', id: id(7) });
  expect(decodeCursor('garbage')).toBeNull();
  expect(TRANSITIONS.ack).toEqual(['open']);
  expect(TRANSITIONS.resolve).not.toContain('resolved');
  expect(can('support', 'incidents.manage')).toBe(true);
  expect(can('owner', 'incidents.manage')).toBe(false);
  expect(can('manager', 'monitor.read')).toBe(false);
});

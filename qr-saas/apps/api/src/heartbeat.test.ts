import { expect, test } from 'bun:test';
import { connectorHeartbeat, stateKey, type HistoryRow, type StateStore } from './heartbeat';
import { pageRows, summarize, type BranchRow } from './control-center';
import { can } from './permissions';
import { DEFAULT_MONITOR_SETTINGS, type StoredState } from './pos-status';

const scope = { tenantId: '11111111-1111-4111-8111-111111111111', branchId: '22222222-2222-4222-8222-222222222222', installationId: '33333333-3333-4333-8333-333333333333' };
const body = (patch: Record<string, unknown> = {}) => ({
  v: 1, sent_at: '2026-12-05T12:00:00Z', app_version: '3.14.0', device: { os: 'win32' },
  health: { cpu_percent: 5, ram_used_percent: 40, ram_total_mb: 8192, disk_used_percent: 40, disk_free_mb: 200_000 },
  business_open: true, services: { database: { status: 'ok' } }, ...patch,
});

function harness(options: { identity?: typeof scope | { tenantId: string; branchId: string; installationId: null } | null; failStore?: boolean } = {}) {
  const memory = new Map<string, StoredState>();
  const history: HistoryRow[] = [];
  const devices: string[] = [];
  let clock = Date.parse('2026-12-05T12:00:00Z');
  const store: StateStore = {
    read: async (key) => { if (options.failStore) throw Error('down'); return memory.get(key) ?? null; },
    readMany: async (keys) => keys.map((key) => memory.get(key) ?? null),
    write: async (key, state) => { memory.set(key, state); },
  };
  const app = connectorHeartbeat({
    authorize: async (request) => (request.headers.get('authorization') === 'Bearer good-token-0123456789abcdef'
      ? (options.identity === undefined ? scope : options.identity) : null),
    store,
    settings: { get: async () => DEFAULT_MONITOR_SETTINGS },
    recordHistory: async (row) => { history.push(row); },
    recordDevice: async (_scope, version) => { devices.push(version); },
    now: () => clock,
  });
  const send = (payload: unknown, token = 'good-token-0123456789abcdef') => app.handle(new Request('http://localhost/api/v1/connectors/heartbeat', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(payload),
  }));
  return { memory, history, devices, send, advance: (s: number) => { clock += s * 1000; } };
}

test('heartbeat stores latest state in the token scope and writes history only on change', async () => {
  const h = harness();
  const first = await h.send({ ...body(), tenant_id: 'ignored' });
  expect(first.status).toBe(200);
  expect(await first.json()).toMatchObject({ ok: true, interval_s: 30, warning_after_s: 60, offline_after_s: 120 });
  expect(h.memory.get(stateKey(scope))?.heartbeat.app_version).toBe('3.14.0');
  expect(h.memory.get(stateKey(scope))?.heartbeat).not.toHaveProperty('tenant_id');
  expect(h.history.map((row) => row.reason)).toEqual(['first_heartbeat']);
  h.advance(30);
  await h.send(body({ health: { ...body().health, cpu_percent: 50 } }));
  expect(h.history).toHaveLength(1);
  expect(h.devices).toEqual(['3.14.0']);
  h.advance(30);
  await h.send(body({ services: { database: { status: 'error', detail: 'locked' } } }));
  expect(h.history.at(-1)).toMatchObject({ status: 'online', health: 'error', reason: 'services_changed' });
  h.advance(600);
  await h.send(body({ services: { database: { status: 'error', detail: 'locked' } } }));
  expect(h.history.at(-1)?.reason).toBe('from_offline');
});

test('heartbeat rejects bad tokens, legacy tokens, bad payloads and floods', async () => {
  expect((await harness().send(body(), 'wrong-token-0123456789abcdef')).status).toBe(401);
  const anonymous = await harness().send({}, 'wrong-token-0123456789abcdef');
  expect(anonymous.status).toBe(401);
  expect(await anonymous.json()).toEqual({ code: 'unauthorized' });
  expect(await (await harness().send({ v: 1 })).json()).toEqual({ code: 'invalid_heartbeat' });
  expect((await harness({ identity: { tenantId: scope.tenantId, branchId: scope.branchId, installationId: null } }).send(body())).status).toBe(403);
  expect((await harness().send(body({ health: { cpu_percent: 500 } }))).status).toBe(422);
  expect((await harness({ failStore: true }).send(body())).status).toBe(503);
  const h = harness();
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await h.send(body())).status);
  expect(codes.at(-1)).toBe(429);
});

const row = (patch: Partial<BranchRow>): BranchRow => ({
  tenant_id: 't', tenant_name: 'Shop', branch_id: 'b', branch_name: 'Main', installation_id: 'i', pos_label: null,
  paired_at: null, last_seen_at: null, app_version: null, code_expires_at: null, modules: {},
  status: 'online', health: 'ok', colour: 'green', last_heartbeat_at: null, issues: [], waiting_sync: false, ...patch,
});

test('branch table pages, filters and puts problems first', () => {
  const rows = [
    row({ branch_name: 'A', status: 'online', last_seen_at: new Date('2026-11-01T10:00:00Z') }),
    row({ branch_name: 'B', status: 'offline', colour: 'red', last_seen_at: new Date('2026-11-01T09:00:00Z') }),
    row({ branch_name: 'C', status: 'not_paired', installation_id: null }),
    row({ branch_name: 'D', status: 'online', health: 'warning', waiting_sync: true }),
  ];
  expect(pageRows(rows, { page: 1, size: 2 }).rows.map((r) => r.branch_name)).toEqual(['B', 'D']);
  expect(pageRows(rows, { page: 2, size: 2 })).toMatchObject({ total: 4, page: 2 });
  expect(pageRows(rows, { status: 'waiting_sync', page: 1, size: 10 }).rows.map((r) => r.branch_name)).toEqual(['D']);
  expect(pageRows(rows, { status: 'registered', page: 1, size: 10 }).rows.map((r) => r.branch_name)).toEqual(['B', 'D', 'A']);
  expect(pageRows(rows, { sort: 'branch', dir: 'desc', page: 1, size: 10 }).rows[0].branch_name).toBe('D');
  expect(pageRows(rows, { sort: 'last_contact', dir: 'desc', page: 1, size: 10 }).rows.slice(0, 2).map((r) => r.branch_name)).toEqual(['A', 'B']);
  expect(summarize(rows)).toEqual({ pos: { online: 2, warning: 0, offline: 1, closed: 0, unknown: 0 }, health_issues: 1, waiting_sync: 1 });
});

test('support reads monitoring and manages POS links but not shops, users or finance', () => {
  expect(can('support', 'monitor.read')).toBe(true);
  expect(can('support', 'pos.revoke')).toBe(true);
  expect(can('support', 'shops.write')).toBe(false);
  expect(can('support', 'users.manage')).toBe(false);
  expect(can('support', 'monitor.settings')).toBe(false);
  expect(can('support', 'owner.self')).toBe(false);
  expect(can('owner', 'monitor.read')).toBe(false);
  expect(can('manager', 'shops.read')).toBe(false);
  expect(can('manager', 'business.read')).toBe(true);
  expect(can('manager', 'owner.self')).toBe(false);
  expect(can('support', 'business.read')).toBe(false);
  expect(can('admin', 'monitor.settings')).toBe(true);
  expect(can('nobody', 'shops.read')).toBe(false);
});

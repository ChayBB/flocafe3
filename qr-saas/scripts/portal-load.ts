import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Elysia } from 'elysia';
import Redis from 'ioredis';
import postgres from 'postgres';
import { sha256, token } from '../packages/shared/src/index';
import { connectorLiveSnapshots } from '../apps/api/src/business-live';
import { connectorAuthorizer } from '../apps/api/src/connector-auth';
import { connectorEvents, postgresEventSink } from '../apps/api/src/events';
import { connectorHeartbeat, monitorSettingsLoader, postgresDevice, postgresHistory, redisStateStore, stateKey, type StateStore } from '../apps/api/src/heartbeat';
import { applyFindings, evaluateRules, loadInputs, loadRules, pruneMonitoring, ramTracker } from '../apps/api/src/incidents';
import { portal } from '../apps/api/src/portal';
import { createSession } from '../apps/api/src/portal-auth';

assert(process.env.QR_NOTIFICATION_TEST_DATABASE_URL, 'Set QR_NOTIFICATION_TEST_DATABASE_URL');
const databaseUrl = new URL(process.env.QR_NOTIFICATION_TEST_DATABASE_URL);
const redisUrl = process.env.QR_NOTIFICATION_TEST_REDIS_URL;
const loopback = (url: URL) => url.hostname === '127.0.0.1';
assert(loopback(databaseUrl) && databaseUrl.pathname.endsWith('_test'), 'Use an isolated loopback database ending in _test');
assert(!redisUrl || loopback(new URL(redisUrl)), 'Use a loopback Redis instance');

const seconds = Number(process.env.PORTAL_LOAD_SECONDS ?? 30);
assert(Number.isInteger(seconds) && seconds >= 15 && seconds <= 600);
const schema = `portal_load_${randomUUID().replaceAll('-', '')}`;
const setup = postgres(databaseUrl.href, { max: 1, onnotice: () => {} });
const scoped = new URL(databaseUrl);
scoped.searchParams.set('options', `-csearch_path=${schema},public`);
const sql = postgres(scoped.href, { max: 12, onnotice: () => {} });
const redis = redisUrl ? new Redis(redisUrl, { keyPrefix: `${schema}:` }) : null;
const memory = new Map<string, Awaited<ReturnType<StateStore['read']>>>();
const store: StateStore = redis ? redisStateStore(redis) : {
  read: async (key) => memory.get(key) ?? null,
  readMany: async (keys) => keys.map((key) => memory.get(key) ?? null),
  write: async (key, state) => { memory.set(key, state); },
};
let stopServer: (() => Promise<unknown>) | undefined;
type Metric = { samples: number[]; errors: number; statuses: Record<string, number> };
const metrics = new Map<string, Metric>();
let peak = 0;
let skipped = 0;
const outstanding = new Set<Promise<void>>();
let redisKeys: string[] = [];
const p = '/api/v1/portal';
const connectors = '/api/v1/connectors';
const data = (at: string) => ({
  v: 1, sent_at: at, app_version: '3.14.14-test', device: { os: 'windows' },
  health: { cpu_percent: 20, ram_used_percent: 40, ram_total_mb: 8192, disk_used_percent: 35, disk_free_mb: 30000 },
  business_open: true, services: { database: { status: 'ok' }, kds: { status: 'ok' } },
});

try {
  if (redis) await redis.ping();
  await setup.unsafe(`CREATE SCHEMA ${schema}`);
  const migrations = [...new Bun.Glob('*.sql').scanSync('db/migrations')].sort();
  const migrate = async (files: string[]) => {
    for (const file of files) await sql.begin(async (tx) => { await tx.unsafe(await Bun.file(`db/migrations/${file}`).text()); });
  };
  await migrate(migrations.filter((name) => name < '026'));
  const [legacyShop] = await sql`INSERT INTO tenants(name) VALUES ('Upgrade fixture') RETURNING id`;
  const [legacyBranch] = await sql`INSERT INTO branches(tenant_id,name) VALUES(${legacyShop.id},'Pre-V1 branch') RETURNING id`;
  const [legacyUser] = await sql`INSERT INTO portal_users(email,display_name,role,tenant_id)
    VALUES ('owner@example.test','Existing owner','owner',${legacyShop.id}) RETURNING id`;
  const ownerSession = await createSession(sql, legacyUser.id);
  await sql`INSERT INTO branch_daily_reports(tenant_id,branch_id,business_date,report)
    VALUES(${legacyShop.id},${legacyBranch.id},current_date,${sql.json({v:1,currency:'THB',sales:{net:47,bills:1}})})`;
  await migrate(migrations.filter((name) => name >= '026'));
  assert.equal((await sql`SELECT report->'sales'->>'net' AS net FROM branch_daily_reports WHERE branch_id=${legacyBranch.id}`)[0].net, '47');

  await sql`INSERT INTO tenants(name) SELECT 'Load shop ' || i FROM generate_series(1,24) i`;
  await sql`INSERT INTO branches(tenant_id,name)
    SELECT t.id, 'Branch ' || i FROM tenants t CROSS JOIN generate_series(1,40) i
    WHERE t.id <> ${legacyShop.id} OR i < 40`;
  const branches = await sql<{ tenant_id: string; id: string }[]>`SELECT tenant_id,id FROM branches ORDER BY id`;
  assert.equal(branches.length, 1000);
  const credentials = branches.map(({ tenant_id, id }) => ({ tenant_id, branch_id: id, secret: token() }));
  await sql`INSERT INTO connector_installations ${sql(credentials.map(({ tenant_id, branch_id, secret }) => ({
    tenant_id, branch_id, label: 'Load fixture', token_hash: sha256(secret), scopes: ['orders.read', 'catalog.write'],
  })), 'tenant_id', 'branch_id', 'label', 'token_hash', 'scopes')}`;
  redisKeys = (await sql<{ tenant_id: string; branch_id: string; id: string }[]>`SELECT tenant_id,branch_id,id FROM connector_installations`)
    .map(({ tenant_id, branch_id, id }) => stateKey({ tenantId: tenant_id, branchId: branch_id, installationId: id }));
  await sql`
    INSERT INTO branch_daily_reports (tenant_id, branch_id, business_date, report)
    SELECT b.tenant_id, b.id, current_date - d, '{"v":1,"currency":"THB","sales":{"net":100,"bills":2}}'::jsonb
    FROM branches b CROSS JOIN generate_series(0, 13) d ON CONFLICT DO NOTHING`;
  await sql`
    INSERT INTO pos_events (tenant_id, branch_id, event_id, installation_id, event_type, source, severity, occurred_at)
    SELECT c.tenant_id, c.branch_id, gen_random_uuid(), c.id, 'order.created', 'pos', 'info', now() - d * interval '1 hour'
    FROM connector_installations c CROSS JOIN generate_series(1, 30) d`;
  await sql`
    INSERT INTO pos_events (tenant_id, branch_id, event_id, event_type, source, severity, occurred_at)
    SELECT ${legacyShop.id}, ${legacyBranch.id}, gen_random_uuid(), 'order.created', 'pos', 'info', now() - interval '91 days'
    FROM generate_series(1, 5001)`;
  const [revoked] = await sql`INSERT INTO connector_installations(tenant_id,branch_id,label,token_hash,scopes,revoked_at)
    VALUES(${legacyShop.id},${legacyBranch.id},'Retired fixture',${sha256(token())},ARRAY['catalog.write'],now() - interval '8 days')
    RETURNING id`;
  await sql`INSERT INTO branch_live_snapshots(tenant_id,branch_id,installation_id,captured_at,snapshot)
    VALUES(${legacyShop.id},${legacyBranch.id},${revoked.id},now() - interval '8 days','{}')`;
  assert.deepEqual(await pruneMonitoring(sql), { removed: 5001, backlog: true });
  assert.equal((await sql`SELECT count(*)::int AS total FROM branch_live_snapshots WHERE installation_id = ${revoked.id}`)[0].total, 0);
  assert.deepEqual(await pruneMonitoring(sql), { removed: 1, backlog: false });
  assert.equal((await sql`SELECT count(*)::int AS total FROM pos_events`)[0].total, 30_000);
  const [admin] = await sql`INSERT INTO portal_users(email,display_name,role) VALUES('admin@example.test','Load admin','admin') RETURNING id`;
  const adminSession = await createSession(sql, admin.id);
  const authorizer = connectorAuthorizer(sql);
  const settings = monitorSettingsLoader(sql);
  const history = postgresHistory(sql);
  const eventSink = postgresEventSink(sql);
  const ram = ramTracker();
  const app = new Elysia().use(portal({ sql, publicOrigin: 'https://portal.example.test', monitor: { settings, store } }))
    .use(connectorHeartbeat({ authorize: (request) => authorizer(request, 'orders.read'), store, settings,
      recordHistory: history, recordDevice: postgresDevice(sql) }))
    .use(connectorEvents({ authorize: (request) => authorizer(request, 'orders.read'), sink: eventSink }))
    .use(connectorLiveSnapshots(sql, (request) => authorizer(request, 'catalog.write')))
    .listen({ hostname: '127.0.0.1', port: 0 });
  stopServer = () => app.stop();
  const base = `http://127.0.0.1:${app.server!.port}`;
  const get = (path: string, session: string) => fetch(base + path, { headers: { cookie: `flo_portal=${session}` } });
  assert.equal((await get(`${p}/owner/live/${branches.find((row) => row.tenant_id !== legacyShop.id)!.id}`, ownerSession)).status, 404);
  const summary = await (await get(`${p}/cc/overview`, adminSession)).json() as { branches: number };
  assert.equal(summary.branches, 1000);

  const [{ day }] = await sql`SELECT to_char(current_date, 'YYYY-MM-DD') AS day`;
  const reportUrl = `${p}/owner/reports?from=${day}&to=${day}`;
  const existingReport = await (await get(`${reportUrl}&branch=${legacyBranch.id}`, ownerSession)).json() as { current: { net: number } };
  assert.equal(existingReport.current.net, 47);
  assert.equal((await get(`${p}/cc/events`, ownerSession)).status, 403);
  const [manager] = await sql`INSERT INTO portal_users(email,display_name,role,tenant_id)
    VALUES ('manager@example.test','Assigned manager','manager',${legacyShop.id}) RETURNING id`;
  const managerSession = await createSession(sql, manager.id);
  const assignment = async (branch_ids: string[]) => fetch(base + `${p}/admin/users/${manager.id}/branches`, {
    method: 'POST', headers: { cookie: `flo_portal=${adminSession}`, 'x-flo-portal': '1', 'content-type': 'application/json' },
    body: JSON.stringify({ branch_ids }),
  });
  assert.equal((await assignment([legacyBranch.id])).status, 200);
  const otherBranch = branches.find((row) => row.tenant_id === legacyShop.id && row.id !== legacyBranch.id)!;
  const foreignBranch = branches.find((row) => row.tenant_id !== legacyShop.id)!;
  assert.equal((await assignment([foreignBranch.id])).status, 404);
  assert.equal((await get(`${reportUrl}&branch=${otherBranch.id}`, managerSession)).status, 404);
  assert.equal((await get(`${p}/owner/live/${otherBranch.id}`, managerSession)).status, 404);
  assert.equal((await get(`${p}/owner/live/${legacyBranch.id}`, managerSession)).status, 200);
  assert.equal((await assignment([])).status, 200);
  assert.equal((await get(`${p}/owner/live/${legacyBranch.id}`, managerSession)).status, 404);

  const rollback = portal({ sql, publicOrigin: 'https://portal.example.test' });
  const oldReport = await rollback.handle(new Request(`http://localhost${reportUrl}&branch=${legacyBranch.id}`,
    { headers: { cookie: `flo_portal=${ownerSession}` } }));
  assert.equal(oldReport.status, 200);
  assert.equal((await oldReport.json() as { current: { net: number } }).current.net, 47);


  const [incident] = await sql`
    INSERT INTO incidents (tenant_id, branch_id, rule_key, dedupe_key, severity, title)
    VALUES (${legacyShop.id}, ${legacyBranch.id}, 'disk_high', 'audit-rollback-test', 'warning', 'Audit rollback test')
    RETURNING id`;
  const mutation = (path: string, body: object) => fetch(base + p + path, {
    method: 'POST', headers: { cookie: `flo_portal=${adminSession}`, 'x-flo-portal': '1', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  await sql`ALTER TABLE portal_audit ADD CONSTRAINT reject_test_audit
    CHECK (action NOT IN ('incident_ack', 'alert_rule_changed', 'monitor_settings_changed'))`;
  assert.equal((await mutation(`/cc/incidents/${incident.id}/ack`, {})).status, 500);
  assert.equal((await mutation('/cc/alert-rules/disk_high', { enabled: false })).status, 500);
  assert.equal((await mutation('/cc/settings', { settings: { heartbeat_interval_s: 45 } })).status, 500);
  assert.equal((await sql`SELECT status FROM incidents WHERE id = ${incident.id}`)[0].status, 'open');
  assert.equal((await sql`SELECT enabled FROM alert_rules WHERE rule_key = 'disk_high'`)[0].enabled, true);
  assert.equal((await sql`SELECT coalesce((settings->>'heartbeat_interval_s')::int, 30) AS interval_s FROM monitor_settings WHERE id`)[0].interval_s, 30);
  await sql`ALTER TABLE portal_audit DROP CONSTRAINT reject_test_audit`;
  assert.equal((await mutation(`/cc/incidents/${incident.id}/ack`, {})).status, 200);
  assert.equal((await sql`SELECT count(*)::int AS total FROM portal_audit WHERE action = 'incident_ack'`)[0].total, 1);

  const track = (name: string, work: () => Promise<number>) => {
    if (outstanding.size >= 240) { skipped += 1; return; }
    const metric = metrics.get(name) ?? { samples: [], errors: 0, statuses: {} };
    metrics.set(name, metric);
    const started = performance.now();
    const flight = (async () => {
      let result = 0;
      try { result = await work(); } catch {}
      metric.samples.push(performance.now() - started);
      metric.statuses[result] = (metric.statuses[result] ?? 0) + 1;
      if (result !== 200) metric.errors += 1;
    })();
    outstanding.add(flight);
    peak = Math.max(peak, outstanding.size);
    void flight.finally(() => outstanding.delete(flight));
  };
  const post = (path: string, at: number, payload: object) => async () => {
    const response = await fetch(base + connectors + path, { method: 'POST',
      headers: { authorization: `Bearer ${credentials[at % credentials.length].secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(payload) });
    await response.arrayBuffer();
    return response.status;
  };
  const reads = (path: string, session: string) => async () => {
    const response = await get(path, session);
    await response.arrayBuffer();
    return response.status;
  };
  const started = performance.now();
  for (let step = 0; step < seconds * 10; step += 1) {
    await Bun.sleep(Math.max(0, started + step * 100 - performance.now()));
    const at = new Date().toISOString();
    for (let i = 0; i < 10; i += 1) track('live_write', post('/business-live', step * 10 + i, {
      v: 1, captured_at: at, currency: 'THB', truncated: false,
      orders: Array.from({ length: 5 }, (_, id) => ({
        id: id + 1, reference: `ORD-${id + 1}`, table: String(id + 1), staff: 'Test staff', channel: 'dine_in',
        status: 'preparing', payment: 'unpaid', total: 240, placed_at: at, updated_at: at,
        timeline: [{ stage: 'received', at }], items_truncated: false,
        items: Array.from({ length: 4 }, (_, line) => ({
          id: id * 4 + line + 1, name: 'Fixture item', quantity: 1, status: line % 2 ? 'pending' : 'preparing',
          station: 'Fixture station', received_at: at, overdue: false, kitchen: true,
        })),
      })),
      kitchen: { pending: 10, preparing: 10, ready: 0, overdue: 0 },
    }));
    const number = step % 3 === 0 ? 4 : 3;
    for (let i = 0; i < number; i += 1) {
      const device = step * 3 + Math.ceil(step / 3) + i;
      track('heartbeat', post('/heartbeat', device, data(at)));
      track('event_batch', post('/events', device, { v: 1, events: Array.from({ length: 3 }, () =>
        ({ event_id: randomUUID(), type: 'order.created', occurred_at: at, metadata: { item_count: 2 } })) }));
    }
    if (step % 10 === 0) {
      track('overview', reads(`${p}/cc/overview`, adminSession));
      track('branch_page', reads(`${p}/cc/branches?sort=status&page=1&size=25`, adminSession));
      track('event_page', reads(`${p}/cc/events?size=50`, adminSession));
      track('owner_reports', reads(reportUrl, ownerSession));
      track('live_read', reads(`${p}/owner/live/${legacyBranch.id}`, ownerSession));
    }
    if (step % 150 === 149) track('incident_cycle', async () => {
      const rules = await loadRules(sql);
      const inputs = await loadInputs(sql, store, await settings.get(), rules, Date.now());
      const result = evaluateRules(rules, inputs, ram);
      await applyFindings(sql, result.findings, result.evaluated);
      return 200;
    });
  }
  await Promise.all(outstanding);
  const duration_ms = Math.round(performance.now() - started);
  const percent = (values: number[], p: number) => Math.round(values[Math.min(values.length - 1, Math.ceil(values.length * p) - 1)]);
  const workloads = Object.fromEntries([...metrics].map(([name, { samples, errors, statuses }]) => {
    samples.sort((a, b) => a - b);
    return [name, { requests: samples.length, errors, statuses, p50_ms: percent(samples, 0.5), p95_ms: percent(samples, 0.95),
      p99_ms: percent(samples, 0.99), max_ms: percent(samples, 1) }];
  }));
  const [storage] = await sql`SELECT (SELECT count(*)::int FROM pos_events) AS event_rows,
    pg_total_relation_size('pos_events')::float8 AS event_bytes`;
  console.log(JSON.stringify({ branches: 1000, tenants: 25, state_store: redis ? 'redis' : 'memory',
    seeded_report_days: 14_000, seeded_events: 30_000, live_orders_per_snapshot: 5, storage,
    workload_seconds: seconds, duration_ms, peak_in_flight: peak, skipped, workloads }, null, 2));
  assert(skipped === 0 && [...metrics.values()].every(({ errors }) => errors === 0), 'Load requests failed or were skipped');
} finally {
  await stopServer?.();
  if (redis) {
    if (redisKeys.length) await redis.del(...redisKeys).catch(() => {});
    await redis.quit().catch(() => redis.disconnect());
  }
  await sql.end();
  await setup.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await setup.end();
}

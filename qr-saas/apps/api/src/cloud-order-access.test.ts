import { describe, expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { decideCloudOrder, expireStaleOrders, readCloudStoreAccess } from './cloud-order-access';
import { acknowledgeDelivery, recordOrderRejection } from './connector-ack';
import { evaluateStoreAccess, validateOrderAccess, type OrderAccessState, type TableAccess } from './order-access-rules';
import { DEFAULT_MONITOR_SETTINGS, type StoredState } from './pos-status';
import type { StateStore } from './heartbeat';

const vectors = await Bun.file(new URL('../../../../tests/fixtures/order-access-vectors.json', import.meta.url)).json();
const testUrl = process.env.QR_NOTIFICATION_TEST_DATABASE_URL;

describe('shared order access vectors (qr-saas copy)', () => {
  test('store verdicts', () => {
    for (const vector of vectors.store) {
      const config = vector.config === null ? null : vector.config === 'garbage' ? { v: 2 } : vectors.configs[vector.config];
      expect({ name: vector.name, ...evaluateStoreAccess({ config, now: new Date(vector.now), businessDayClosed: vector.closed }) })
        .toEqual({ name: vector.name, state: vector.state, code: vector.code });
    }
  });
  test('decisions', () => {
    const now = new Date('2026-12-07T05:00:00Z');
    const ago = (s: number) => new Date(now.getTime() - s * 1000);
    const codes: Record<string, string | null> = { OPEN: null, PAUSED: 'STORE_PAUSED', CLOSED: 'STORE_CLOSED' };
    for (const vector of vectors.decisions) {
      const decision = validateOrderAccess({
        store: { state: vector.store as OrderAccessState, code: codes[vector.store] as never },
        table: vector.table as TableAccess,
        ...(vector.pos ? { pos: { lastSeenAt: vector.pos.lastSeenAgoS === null ? null : ago(vector.pos.lastSeenAgoS), offlineAfterS: vector.pos.offlineAfterS, now } } : {}),
        ...(vector.order ? { order: { createdAt: ago(vector.order.ageS), maxAgeS: vector.order.maxAgeS, now } } : {}),
      });
      expect({ name: vector.name, decision }).toEqual({ name: vector.name, decision: vector.ok ? { ok: true } : { ok: false, code: vector.code } });
    }
  });
});

const tenantId = randomUUID();
const branchId = randomUUID();
const installationId = randomUUID();
const settings = { get: async () => DEFAULT_MONITOR_SETTINGS };
const now = new Date('2026-12-07T05:00:00Z');
function storeWith(state: StoredState | null | 'throws'): StateStore {
  return {
    read: async () => (state === 'throws' ? Promise.reject(new Error('down')) : state),
    readMany: async (keys) => (state === 'throws' ? Promise.reject(new Error('down')) : keys.map(() => state)),
    write: async () => {},
  };
}
function beat(ageS: number, orderAccess?: unknown): StoredState {
  return {
    received_at: new Date(now.getTime() - ageS * 1000).toISOString(),
    heartbeat: {
      v: 1, sent_at: now.toISOString(), app_version: 'test', device: { os: 'win32' },
      health: { cpu_percent: null, ram_used_percent: null, ram_total_mb: null, disk_used_percent: null, disk_free_mb: null },
      business_open: true, services: {},
      ...(orderAccess === undefined ? {} : { order_access: orderAccess as never }),
    },
  };
}
const snapshot = (config: unknown, closed = false) => ({ state: 'OPEN', code: null, business_date: '2026-12-07', business_day_closed: closed, config });
const configured = (overrides: Record<string, unknown>) => ({ ...vectors.configs.paused, manual_state: 'OPEN', ...overrides });
const pollDb = (polledAgoS: number | null) =>
  (async () => [{ last_seen_at: polledAgoS === null ? null : new Date(now.getTime() - polledAgoS * 1000) }]) as never;
async function decide(state: StoredState | null | 'throws', table: TableAccess = 'open', polledAgoS: number | null = null) {
  const access = await readCloudStoreAccess(pollDb(polledAgoS), { store: storeWith(state), settings, tenantId, branchId, installationId, now });
  return { access, decision: decideCloudOrder(access, table, now) };
}

describe('cloud order admission from the POS heartbeat', () => {
  test('P0-03: no heartbeat or a stale one refuses with POS_UNAVAILABLE', async () => {
    expect((await decide(null)).decision).toEqual({ ok: false, code: 'POS_UNAVAILABLE' });
    expect((await decide(beat(121, snapshot(null)))).decision).toEqual({ ok: false, code: 'POS_UNAVAILABLE' });
    expect((await decide(beat(30, snapshot(null)))).decision).toEqual({ ok: true });
  });
  test('P0-02: pause, close, day close and an unreadable config refuse; unknown fails closed', async () => {
    expect((await decide(beat(5, snapshot(configured({ manual_state: 'PAUSED' }))))).decision).toEqual({ ok: false, code: 'STORE_PAUSED' });
    expect((await decide(beat(5, snapshot(configured({ manual_state: 'CLOSED' }))))).decision).toEqual({ ok: false, code: 'STORE_CLOSED' });
    expect((await decide(beat(5, snapshot(null, true)))).decision).toEqual({ ok: false, code: 'BUSINESS_SESSION_CLOSED' });
    expect((await decide(beat(5, snapshot({ invalid: true })))).decision).toEqual({ ok: false, code: 'STORE_STATUS_UNKNOWN' });
    expect((await decide('throws')).decision).toEqual({ ok: false, code: 'STORE_STATUS_UNKNOWN' });
  });
  test('a POS too old to send the snapshot is treated as an unconfigured store', async () => {
    expect((await decide(beat(5))).decision).toEqual({ ok: true });
  });
  test('a POS without the heartbeat is online while its connector keeps polling', async () => {
    expect((await decide(null, 'open', 10)).decision).toEqual({ ok: true });
    expect((await decide(null, 'not_open', 10)).decision).toEqual({ ok: false, code: 'TABLE_NOT_OPEN' });
    expect((await decide(null, 'open', 121)).decision).toEqual({ ok: false, code: 'POS_UNAVAILABLE' });
    expect((await decide(beat(121, snapshot(null)), 'open', 10)).decision).toEqual({ ok: false, code: 'POS_UNAVAILABLE' });
  });
  test('P0-01: hours come from the POS config, evaluated at the moment of the order', async () => {
    // 2026-12-07T05:00Z is Monday 12:00 in Bangkok; the overnight window opens 16:00.
    const { access, decision } = await decide(beat(5, snapshot(vectors.configs.overnight)));
    expect(decision).toEqual({ ok: false, code: 'OUTSIDE_BUSINESS_HOURS' });
    expect(access.maxOrderAgeS).toBe(600);
  });
  test('P0-04: table verdicts surface their codes once the store is open', async () => {
    expect((await decide(beat(5, snapshot(null)), 'not_open')).decision).toEqual({ ok: false, code: 'TABLE_NOT_OPEN' });
    expect((await decide(beat(5, snapshot(null)), 'session_expired')).decision).toEqual({ ok: false, code: 'TABLE_SESSION_EXPIRED' });
  });
});

test.skipIf(!testUrl)('P0-05: stale orders expire or become DELIVERY_UNKNOWN; late ACK and POS rejection reconcile by order id', async () => {
  const url = new URL(testUrl!);
  if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test')) throw Error('Use a loopback test database');
  const sql = postgres(testUrl!, { max: 1, onnotice: () => {} });
  const schema = `p0_${randomUUID().replaceAll('-', '')}`;
  try {
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    await sql.unsafe(`SET search_path TO ${schema}, public`);
    for (const file of [...new Bun.Glob('*.sql').scanSync('db/migrations')].sort()) {
      await sql.begin(async (tx) => { await tx.unsafe(await Bun.file(`db/migrations/${file}`).text()); });
    }
    const [tenant] = await sql`INSERT INTO tenants(name) VALUES ('P0 fixture') RETURNING id`;
    const [branch] = await sql`INSERT INTO branches(tenant_id,name) VALUES (${tenant.id},'A') RETURNING id`;
    const scope = { tenantId: tenant.id as string, branchId: branch.id as string, installationId: null };
    const [table] = await sql`INSERT INTO dining_tables(tenant_id,branch_id,name,pos_table_id)
      VALUES (${tenant.id},${branch.id},'08','pos-08') RETURNING id`;
    const [session] = await sql`INSERT INTO table_sessions(tenant_id,branch_id,table_id,token_hash,expires_at)
      VALUES (${tenant.id},${branch.id},${table.id},${randomUUID()},now() + interval '1 hour') RETURNING id`;
    const placeOrder = async (ageS: number, fetched: boolean) => {
      const [order] = await sql`INSERT INTO orders(tenant_id,branch_id,table_session_id,total_satang,created_at,pos_fetched_at)
        VALUES (${tenant.id},${branch.id},${session.id},100,now() - make_interval(secs => ${ageS}),
          ${fetched ? sql`now()` : null}) RETURNING id`;
      const [event] = await sql`INSERT INTO outbox_events(tenant_id,branch_id,kind,payload)
        VALUES (${tenant.id},${branch.id},'order.created',${sql.json({ version: 1, order_id: order.id })}) RETURNING id`;
      await sql`INSERT INTO connector_deliveries(event_id,tenant_id,branch_id) VALUES (${event.id},${tenant.id},${branch.id})`;
      return { orderId: order.id as string, eventId: event.id as string };
    };
    const status = async (orderId: string) =>
      (await sql`SELECT o.status, o.reject_reason, d.status AS delivery FROM orders o
        JOIN outbox_events e ON e.payload->>'order_id' = o.id::text JOIN connector_deliveries d ON d.event_id = e.id
        WHERE o.id = ${orderId}`)[0];

    const fresh = await placeOrder(30, false);
    const neverFetched = await placeOrder(700, false);
    const fetchedNoAck = await placeOrder(700, true);
    const fetchedThenRefused = await placeOrder(700, true);
    expect(await expireStaleOrders(sql, scope, 600)).toBe(3);
    expect(await status(fresh.orderId)).toEqual({ status: 'created', reject_reason: null, delivery: 'pending' });
    expect(await status(neverFetched.orderId)).toEqual({ status: 'expired', reject_reason: 'ORDER_EXPIRED', delivery: 'expired' });
    expect(await status(fetchedNoAck.orderId)).toEqual({ status: 'delivery_unknown', reject_reason: null, delivery: 'pending' });
    expect(await expireStaleOrders(sql, scope, 600)).toBe(0);

    // The POS committed it but the ACK was lost: the late ACK settles DELIVERY_UNKNOWN, and a replay is idempotent.
    const receipt = { event_id: fetchedNoAck.eventId, cloud_order_id: fetchedNoAck.orderId, pos_receipt_id: randomUUID(), pos_order_number: 'ORD-1' };
    expect(await acknowledgeDelivery(sql, scope, receipt)).toBe('accepted');
    expect(await acknowledgeDelivery(sql, scope, receipt)).toBe('accepted');
    expect(await acknowledgeDelivery(sql, scope, { ...receipt, pos_receipt_id: randomUUID() })).toBe('conflict');
    expect(await status(fetchedNoAck.orderId)).toEqual({ status: 'pos_accepted', reject_reason: null, delivery: 'acknowledged' });
    expect(await recordOrderRejection(sql, scope, { event_id: fetchedNoAck.eventId, cloud_order_id: fetchedNoAck.orderId, reason: 'ORDER_EXPIRED' }))
      .toBe('conflict');

    // The POS refused it at ingestion: EXPIRED for the guest, and the refusal is idempotent.
    const refusal = { event_id: fetchedThenRefused.eventId, cloud_order_id: fetchedThenRefused.orderId, reason: 'ORDER_EXPIRED' };
    expect(await recordOrderRejection(sql, scope, refusal)).toBe('rejected');
    expect(await recordOrderRejection(sql, scope, refusal)).toBe('rejected');
    expect(await status(fetchedThenRefused.orderId)).toEqual({ status: 'expired', reject_reason: 'ORDER_EXPIRED', delivery: 'rejected' });
    expect(await acknowledgeDelivery(sql, scope, { ...receipt, event_id: refusal.event_id, cloud_order_id: refusal.cloud_order_id, pos_receipt_id: randomUUID() }))
      .toBe('conflict');

    const paused = await placeOrder(10, true);
    expect(await recordOrderRejection(sql, scope, { event_id: paused.eventId, cloud_order_id: paused.orderId, reason: 'STORE_PAUSED' })).toBe('rejected');
    expect(await status(paused.orderId)).toEqual({ status: 'rejected', reject_reason: 'STORE_PAUSED', delivery: 'rejected' });
  } finally {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await sql.end();
  }
});

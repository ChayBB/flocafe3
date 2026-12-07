/**
 * QR order access on the POS: store state, day close, audit, local table sessions, the heartbeat
 * snapshot and the security-event throttle, against an isolated temporary database.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-access.test.ts
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-access-test-'));
process.env.FLO_E2E_DB_PATH = path.join(tempRoot, 'flo.db');
process.env.FLO_QR_CLOUD_DIR = path.join(tempRoot, 'qr-cloud');
const originalLoad = Module._load;
Module._load = function (request: string) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => tempRoot, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  return originalLoad.apply(this, arguments as never);
};

const assert = require('node:assert/strict');
const { initDatabase, closeDatabase, getDatabase, upsertSettings } = require('../main/db');

async function main() {
  initDatabase();
  const db = getDatabase();
  assert.ok(
    path.resolve(db.name).startsWith(path.resolve(tempRoot)),
    `test must run on a temporary database, not ${db.name}`,
  );
  upsertSettings({ country: 'TH', currency: 'THB', timezone: 'Asia/Bangkok' });

  const express = require('express');
  const jwt = require('jsonwebtoken');
  const { requireAuth } = require('../main/server');
  const { setServerPort } = require('../main/server-state');
  const { getJWTSecret } = require('../main/security/jwt-secret');
  const { orderRoutes } = require('../main/routes/orders');
  const { qrCloudRoutes } = require('../main/routes/qr-cloud');
  const { placeGuestOrder } = require('../main/lib/guest-order-placement');
  const access = require('../main/services/guest-order-access');
  const sessions = require('../main/lib/guest-table-session');
  const { createDenialThrottle } = require('../shared/order-access-rules');
  const { buildHeartbeat } = require('../main/services/qr-cloud/heartbeat');
  const { currentBusinessDate } = require('../main/services/attendance');

  db.prepare('INSERT INTO users (id, name, password, role) VALUES (?, ?, ?, ?)').run(
    'owner-1',
    'Owner One',
    'unused',
    'owner',
  );
  db.prepare('INSERT INTO users (id, name, password, role) VALUES (?, ?, ?, ?)').run(
    'server-1',
    'Server One',
    'unused',
    'server',
  );
  db.prepare('INSERT INTO tables (id, number) VALUES (?, ?), (?, ?)').run('t-1', 'A1', 't-2', 'A2');
  db.prepare("INSERT INTO products (id, name, price) VALUES ('p-1', 'Tea', 40)").run();

  const app = express();
  app.use(express.json(), requireAuth);
  app.use('/api/orders', orderRoutes);
  app.use('/api/qr-cloud', qrCloudRoutes);
  let tickets = 0;
  app.post('/api/printers/print-kot', (_req: unknown, res: { sendStatus(s: number): void }) => {
    tickets++;
    res.sendStatus(204);
  });
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  const { port } = server.address();
  setServerPort(port);
  const auth = (userId: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${jwt.sign({ userId }, getJWTSecret(), { expiresIn: '1m' })}`,
  });
  const orders = () => (db.prepare('SELECT COUNT(*) AS n FROM orders').get() as { n: number }).n;
  const items = () =>
    (db.prepare('SELECT COUNT(*) AS n FROM order_items').get() as { n: number }).n;
  const place = (key: string, extra: Record<string, unknown> = {}) =>
    placeGuestOrder(undefined, {
      tableId: 't-1',
      key,
      note: null,
      items: [{ product_id: 'p-1', quantity: 1 }],
      access: { table: 'open' },
      ...extra,
    });
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  };

  try {
    // P0-02: an unconfigured store keeps taking orders after the update.
    assert.deepEqual(
      { state: access.storeOrderAccess().state, configured: access.storeOrderAccess().configured },
      { state: 'OPEN', configured: false },
    );
    const first = await place('order-open-1');
    assert.equal(first.kind, 'placed', JSON.stringify(first));
    await settle();
    assert.equal(tickets, 1);

    // Settings: only settings.manage may change it; the change is audited against the actor.
    const forbidden = await fetch(`http://127.0.0.1:${port}/api/qr-cloud/order-access`, {
      method: 'PUT',
      headers: auth('server-1'),
      body: JSON.stringify({ manual_state: 'PAUSED' }),
    });
    assert.equal(forbidden.status, 403);
    const paused = await fetch(`http://127.0.0.1:${port}/api/qr-cloud/order-access`, {
      method: 'PUT',
      headers: auth('owner-1'),
      body: JSON.stringify({ manual_state: 'PAUSED' }),
    });
    assert.equal(paused.status, 200, await paused.clone().text());
    const pausedBody = await paused.json();
    assert.equal(pausedBody.access.state, 'PAUSED');
    assert.deepEqual(
      pausedBody.audit.map((row: { action: string; from_state: string | null; to_state: string | null; actor_name: string }) => [
        row.action,
        row.from_state,
        row.to_state,
        row.actor_name,
      ]),
      [
        ['settings_changed', null, null, 'Owner One'],
        ['state_changed', 'OPEN', 'PAUSED', 'Owner One'],
      ],
    );

    // A paused store refuses a new guest order before the bill or the kitchen sees it.
    const ordersBefore = orders();
    const itemsBefore = items();
    const refused = await place('order-paused-1');
    assert.deepEqual(
      { kind: refused.kind, code: refused.code, status: refused.status },
      { kind: 'failed', code: 'STORE_PAUSED', status: 409 },
    );
    await settle();
    assert.equal(orders(), ordersBefore);
    assert.equal(items(), itemsBefore);
    assert.equal(tickets, 1, 'a refused order prints no kitchen ticket');
    // A retry of an order that went through before the pause still answers from its stored result.
    const replay = await place('order-open-1');
    assert.equal(replay.kind, 'placed');
    assert.equal(replay.replayed, true);
    // Staff approving a held order is a deliberate staff action and is not blocked by the pause.
    const staffPlaced = await place('order-staff-1', { access: { table: 'open', scope: 'staff' } });
    assert.equal(staffPlaced.kind, 'placed');

    const invalid = await fetch(`http://127.0.0.1:${port}/api/qr-cloud/order-access`, {
      method: 'PUT',
      headers: auth('owner-1'),
      body: JSON.stringify({ timezone: 'not/a-zone' }),
    });
    assert.equal(invalid.status, 400);

    // P0-01: hours with an overnight window and a cutoff, evaluated in the store timezone.
    const everyDay = Array.from({ length: 7 }, () => ({ opens: '00:00', closes: '00:00' }));
    access.updateOrderAccessConfig(
      { manual_state: 'OPEN', hours_enabled: true, days: everyDay, cutoff_minutes: 0 },
      'owner-1',
    );
    assert.equal(access.storeOrderAccess().state, 'OPEN');
    const closedAllWeek = Array.from({ length: 7 }, () => null);
    closedAllWeek[0] = { opens: '03:00', closes: '03:01' };
    access.updateOrderAccessConfig({ days: closedAllWeek }, 'owner-1');
    assert.deepEqual(access.storeOrderAccess({ at: new Date('2026-12-06T21:00:00Z') }).code, 'OUTSIDE_BUSINESS_HOURS');
    // Hours are judged when the cloud guest ordered: a Monday 03:00 order passes, age aside.
    const mondayInWindow = new Date('2026-12-06T20:00:30Z');
    assert.equal(access.storeOrderAccess({ at: mondayInWindow }).code, null);
    access.updateOrderAccessConfig({ hours_enabled: false }, 'owner-1');

    // P0-05: a cloud order older than the maximum age is refused, even for staff.
    const old = new Date(Date.now() - 11 * 60_000);
    assert.deepEqual(access.checkGuestOrderAccess({ table: 'open', placedAt: old }), {
      ok: false,
      code: 'ORDER_EXPIRED',
    });
    assert.deepEqual(
      access.checkGuestOrderAccess({ table: 'open', placedAt: old, scope: 'staff' }),
      { ok: false, code: 'ORDER_EXPIRED' },
    );
    assert.deepEqual(
      access.checkGuestOrderAccess({ table: 'open', placedAt: new Date(Date.now() - 60_000) }),
      { ok: true },
    );

    // P0-02: the day close closes ordering for that business date only.
    db.prepare(
      `INSERT INTO cash_closures (scope, business_date, period_start, period_end, expected_cash_cents,
         counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
         bill_count, refund_count, z_number, closed_by)
       VALUES ('day', ?, '', '', 0, 0, 0, 0, 0, 0, 0, 0, 1, 'owner-1')`,
    ).run(currentBusinessDate(db));
    assert.deepEqual(
      { state: access.storeOrderAccess().state, code: access.storeOrderAccess().code },
      { state: 'CLOSED', code: 'BUSINESS_SESSION_CLOSED' },
    );
    const afterClose = await place('order-after-close');
    assert.equal(afterClose.code, 'BUSINESS_SESSION_CLOSED');
    db.prepare("UPDATE cash_closures SET business_date = '2000-01-01'").run();
    assert.equal(access.storeOrderAccess().state, 'OPEN', 'the next business date reopens');

    // Heartbeat carries the stored config; an unreadable config makes the cloud fail closed.
    const beat = buildHeartbeat({ cloudUrl: 'https://cloud.example.test' }, 'test', {
      connectorState: () => 'idle',
      localApiRunning: () => true,
      kdsRunning: () => true,
    });
    assert.equal(beat.order_access.state, 'OPEN');
    assert.equal(beat.order_access.config.max_order_age_s, 600);
    upsertSettings({ [access.ORDER_ACCESS_CONFIG_KEY]: '{not json' });
    assert.equal(access.storeOrderAccess().state, 'UNKNOWN');
    assert.equal((await place('order-unknown')).code, 'STORE_STATUS_UNKNOWN');
    assert.deepEqual(access.orderAccessSnapshot().config, { invalid: true });
    db.prepare('DELETE FROM settings WHERE key = ?').run(access.ORDER_ACCESS_CONFIG_KEY);

    // P0-04: a static sticker grants nothing; ending or renewing a session revokes its tokens.
    assert.equal(sessions.guestTableAccess(db, 't-2', undefined), 'not_open');
    const session = sessions.openGuestTableSession(db, 't-2', 'server-1');
    const token = sessions.addGuestDevice(db, session.id, 'slip');
    assert.equal(sessions.guestTableAccess(db, 't-2', token), 'open');
    assert.equal(sessions.guestTableAccess(db, 't-2', 'x'.repeat(32)), 'invalid_session');
    db.prepare("UPDATE guest_table_sessions SET expires_at = '2000-01-01 00:00:00' WHERE id = ?").run(
      session.id,
    );
    assert.equal(sessions.guestTableAccess(db, 't-2', token), 'session_expired');
    assert.equal(sessions.guestTableAccess(db, 't-2', undefined), 'session_expired');
    const renewed = sessions.openGuestTableSession(db, 't-2', 'server-1');
    assert.equal(sessions.guestTableAccess(db, 't-2', token), 'token_expired');
    const second = sessions.addGuestDevice(db, renewed.id, 'slip');
    assert.ok(sessions.closeGuestTableSession(db, 't-2', 'server-1'));
    assert.equal(sessions.guestTableAccess(db, 't-2', second), 'token_expired');
    assert.equal(sessions.guestTableAccess(db, 't-2', undefined), 'not_open');

    // Security events: repeats collapse inside the window and each code is capped per hour.
    const throttle = createDenialThrottle({ windowMs: 1000, maxPerHour: 2 });
    assert.deepEqual(throttle('a', 'STORE_PAUSED', 0), { report: true, repeats: 0 });
    assert.deepEqual(throttle('a', 'STORE_PAUSED', 10), { report: false, repeats: 0 });
    assert.deepEqual(throttle('a', 'STORE_PAUSED', 20), { report: false, repeats: 0 });
    assert.deepEqual(throttle('a', 'STORE_PAUSED', 1500), { report: true, repeats: 2 });
    assert.deepEqual(throttle('b', 'STORE_PAUSED', 1600), { report: false, repeats: 0 });
    assert.deepEqual(throttle('c', 'TABLE_NOT_OPEN', 1600), { report: true, repeats: 0 });

    console.log('Order access checks passed');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

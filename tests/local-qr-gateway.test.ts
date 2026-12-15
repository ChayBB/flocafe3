/**
 * Local QR gateway: the Cloud customer API answered by the POS for Mode C, on a guest-only listener.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/local-qr-gateway.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-local-qr-gateway-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.FLO_QR_CLOUD_DIR = path.join(testDir, 'qr-cloud');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-local-qr-gateway';
delete process.env.FLO_LOCAL_QR_GATEWAY_PORT;

const {
  initTestDb,
  seedCategory,
  seedProduct,
  seedTable,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { upsertSettings } = require('../main/db');
const { openGuestTableSession } = require('../main/lib/guest-table-session');
const { GUEST_USER_ID } = require('../main/lib/guest-order');
const { placeGuestOrder, readCommittedCloudOrder } = require('../main/lib/guest-order-placement');
const { randomUUID } = require('node:crypto');
const { openInbox, closeInbox } = require('../main/services/qr-cloud/inbox');

const CLOUD = 'https://order.example.test';
const KEY_OPEN = '11111111-1111-4111-8111-111111111111';
const KEY_CLOSED = '22222222-2222-4222-8222-222222222222';
const KEY_UNKNOWN = '33333333-3333-4333-8333-333333333333';

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });

async function main() {
  console.log('Local QR gateway');
  console.log('='.repeat(60));
  process.env.PORT = String(await freePort());
  process.env.SERVER_APP_PORT = String(await freePort());
  const db = initTestDb();
  const { startServer, stopServer } = require('../main/server');
  const {
    createLocalQrGatewayApp,
    startLocalQrGateway,
    getLocalQrGatewayPort,
  } = require('../main/local-qr-gateway');
  const { localMenuItemId, resetLocalMenuCache } = require('../main/lib/local-qr-gateway-api');

  seedCategory(db, 'c-1', 'Mains');
  seedProduct(db, 'p-rice', 'c-1', 'Fried rice', 60);
  seedProduct(db, 'p-market', 'c-1', 'Market fish', 0);
  seedTable(db, 'tb-open', 1);
  seedTable(db, 'tb-closed', 2);
  upsertSettings({
    currency: 'THB',
    qr_cloud_url: CLOUD,
    qr_cloud_mode: 'integrated',
    qr_cloud_enabled: '0',
  });
  const link = openInbox().prepare(
    'INSERT INTO table_qr_links (cloud_url, pos_table_id, url, expires_at) VALUES (?, ?, ?, ?)',
  );
  link.run(CLOUD, 'tb-open', `${CLOUD}/#table=${KEY_OPEN}`, '9999-12-31T00:00:00Z');
  link.run(CLOUD, 'tb-closed', `${CLOUD}/#table=${KEY_CLOSED}`, '9999-12-31T00:00:00Z');
  openGuestTableSession(db, 'tb-open', null);

  await startLocalQrGateway();
  assertEqualOrThrow(
    getLocalQrGatewayPort(),
    null,
    'without a configured port the gateway stays off',
  );

  await startServer();
  const gateway = http.createServer(createLocalQrGatewayApp());
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const call = async (
    method: string,
    route: string,
    options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
  ) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: {
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
        ...(options.headers ?? {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const join = (tableKey: string) =>
    call('POST', '/api/v1/table-qr/session', { body: { table_key: tableKey } });

  try {
    for (const [method, route] of [
      ['GET', '/api/auth/pin-users'],
      ['POST', '/api/auth/login'],
      ['GET', '/api/orders'],
      ['GET', '/api/guest/menu'],
      ['GET', '/api/settings'],
    ]) {
      const staff = await call(method, route, method === 'POST' ? { body: {} } : {});
      assertEqualOrThrow(staff.status, 404, `${method} ${route} is not served to guests`);
    }

    assertEqualOrThrow((await join(KEY_UNKNOWN)).status, 404, 'an unknown sticker key is refused');
    assertEqualOrThrow(
      (await join(KEY_CLOSED)).status,
      409,
      'an unopened table waits for staff while orders need staff confirmation',
    );

    const joined = await join(KEY_OPEN);
    assertEqualOrThrow(joined.status, 200, 'a sticker at an open table joins its session');
    const token = joined.body.table_token;
    assertOrThrow(/^[A-Za-z0-9_-]{43}$/.test(token), 'the table token has the Cloud token shape');

    const preview = await call('GET', '/api/v1/menu', { headers: { 'X-Flo-Table-Key': KEY_OPEN } });
    assertEqualOrThrow(preview.status, 200, 'the sticker key previews the menu');
    const menu = await call('GET', '/api/v1/menu', { token });
    assertEqualOrThrow(menu.status, 200, 'the table token reads the menu');
    const rice = menu.body.items.find((item: any) => item.pos_product_id === 'p-rice');
    assertEqualOrThrow(rice?.id, localMenuItemId('p-rice'), 'items carry a stable id from the POS');
    assertEqualOrThrow(rice?.price_satang, 6000, 'with the POS price in satang');
    assertEqualOrThrow(
      (await call('GET', '/api/v1/menu', { token: 'x'.repeat(43) })).status,
      401,
      'an unknown token is an invalid session',
    );

    const pixel =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    upsertSettings({ store_logo: `data:image/png;base64,${pixel}` });
    resetLocalMenuCache();
    const branded = await call('GET', '/api/v1/menu', { token });
    const logo = branded.body.branding?.logo;
    assertOrThrow(/^[a-f0-9]{64}\.png$/.test(logo ?? ''), 'the menu names the store logo offline');
    const logoResponse = await fetch(`${base}/api/v1/menu-images/branding/${logo}`);
    assertEqualOrThrow(logoResponse.status, 200, 'the gateway serves the logo itself');
    assertEqualOrThrow(logoResponse.headers.get('content-type'), 'image/png', 'as a PNG');
    assertEqualOrThrow(
      (await fetch(`${base}/api/v1/menu-images/branding/${'0'.repeat(64)}.png`)).status,
      404,
      'only the current logo and cover are served',
    );
    const { readCloudBestsellers } = require('../main/services/qr-cloud/bestsellers');
    assertEqualOrThrow(
      JSON.stringify(branded.body.bestseller_badge),
      JSON.stringify(readCloudBestsellers().badge),
      'the bestseller badge matches what the POS would publish',
    );

    const order = (key: string, body: Record<string, unknown>) =>
      call('POST', '/api/v1/orders', { token, body, headers: { 'Idempotency-Key': key } });
    const cart = {
      menu_revision: menu.body.menu_revision,
      items: [{ menu_item_id: rice.id, quantity: 2 }],
    };

    const stale = await order('stale-key-0001', { ...cart, menu_revision: KEY_UNKNOWN });
    assertEqualOrThrow(stale.status, 409, 'a stale menu revision is refused');
    assertEqualOrThrow(stale.body.error, 'menu revision changed', 'with the Cloud error text');
    const unknown = await order('unknown-item-1', {
      items: [{ menu_item_id: KEY_UNKNOWN, quantity: 1 }],
    });
    assertEqualOrThrow(unknown.status, 400, 'an item not on the menu is refused');
    assertEqualOrThrow(unknown.body.error, 'invalid menu item', 'so the page reloads the menu');

    const first = await order('order-key-0001', cart);
    assertEqualOrThrow(first.status, 200, 'the order is placed');
    assertOrThrow(
      /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(first.body.order_id),
      'the reply carries a UUID order id the Cloud page accepts',
    );
    assertEqualOrThrow(first.body.total_satang, 12000, 'and the total in satang');
    const placed = db
      .prepare(
        `SELECT o.order_number, o.user_id, COUNT(i.id) AS lines, SUM(i.quantity) AS quantity
           FROM orders o JOIN order_items i ON i.order_id = o.id
          WHERE o.table_id = 'tb-open' GROUP BY o.id`,
      )
      .all() as { order_number: string; user_id: string; lines: number; quantity: number }[];
    assertEqualOrThrow(placed.length, 1, 'one POS order exists');
    assertEqualOrThrow(placed[0].user_id, GUEST_USER_ID, 'placed as the audited Guest account');
    assertEqualOrThrow(placed[0].quantity, 2, 'with the ordered quantity');
    assertEqualOrThrow(
      first.body.pos_order_number,
      placed[0].order_number,
      'the POS number returns',
    );

    const replay = await order('order-key-0001', cart);
    assertEqualOrThrow(replay.status, 200, 'a retry with the same key succeeds');
    assertEqualOrThrow(replay.body.replayed, true, 'as a replay');
    assertEqualOrThrow(replay.body.order_id, first.body.order_id, 'with the same order id');
    const after = db
      .prepare(
        "SELECT SUM(i.quantity) AS quantity FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.table_id = 'tb-open'",
      )
      .get() as { quantity: number };
    assertEqualOrThrow(after.quantity, 2, 'and adds nothing to the bill');

    const tooSoon = await order('order-key-0002', cart);
    assertEqualOrThrow(tooSoon.status, 429, 'a new order inside the cooldown is refused');

    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const askStaff = await order('order-key-0004', {
      menu_revision: menu.body.menu_revision,
      items: [{ menu_item_id: localMenuItemId('p-market'), quantity: 1 }],
    });
    assertEqualOrThrow(askStaff.status, 200, 'a zero-priced item is accepted, as the Cloud does');

    const itemCount = () =>
      (
        db
          .prepare(
            "SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.table_id = 'tb-open'",
          )
          .get() as { n: number }
      ).n;
    const posLine = [
      {
        product_id: 'p-rice',
        variant_id: null,
        quantity: 1,
        addons: null,
        special_instructions: null,
      },
    ];
    const before = itemCount();
    const cloudOrderId = randomUUID();
    const cloudAfterLocal = await placeGuestOrder(undefined, {
      tableId: 'tb-open',
      items: posLine,
      note: null,
      key: cloudOrderId,
      source: 'cloud',
      access: { table: 'open' },
      clientKey: 'order-key-0001',
    });
    assertEqualOrThrow(cloudAfterLocal.replayed, true, 'a Cloud copy of a local order replays');
    assertEqualOrThrow(itemCount(), before, 'and adds nothing to the bill');
    assertEqualOrThrow(
      readCommittedCloudOrder(cloudOrderId, 'order-key-0001'),
      placed[0].order_number,
      'the connector finds the committed order for its receipt',
    );

    const cloudFirst = await placeGuestOrder(undefined, {
      tableId: 'tb-open',
      items: posLine,
      note: null,
      key: randomUUID(),
      source: 'cloud',
      access: { table: 'open' },
      clientKey: 'cloud-first-0001',
    });
    assertEqualOrThrow(cloudFirst.replayed, false, 'a Cloud order placed first goes through');
    const afterCloud = itemCount();
    const localRetry = await order('cloud-first-0001', cart);
    assertEqualOrThrow(localRetry.status, 200, 'the same submission retried locally succeeds');
    assertEqualOrThrow(localRetry.body.replayed, true, 'as a replay of the Cloud order');
    assertEqualOrThrow(itemCount(), afterCloud, 'without a second set of items');

    const legacyId = randomUUID();
    const legacy = await placeGuestOrder(undefined, {
      tableId: 'tb-open',
      items: posLine,
      note: null,
      key: legacyId,
      source: 'cloud',
      access: { table: 'open' },
    });
    assertEqualOrThrow(legacy.replayed, false, 'a Cloud order without a page key still places');
    assertEqualOrThrow(
      readCommittedCloudOrder(legacyId),
      placed[0].order_number,
      'and is found by its Cloud order id',
    );

    const history = await call('GET', '/api/v1/table-session/orders', { token });
    assertEqualOrThrow(history.status, 200, 'the table history loads');
    assertEqualOrThrow(history.body.orders[0]?.id, first.body.order_id, 'it lists the sent order');
    assertEqualOrThrow(
      history.body.bill?.order_number,
      placed[0].order_number,
      'with the POS bill',
    );
    assertEqualOrThrow(
      history.body.table_name,
      String((db.prepare("SELECT number FROM tables WHERE id = 'tb-open'").get() as any).number),
      'and the table name',
    );

    const bill = await call('POST', '/api/v1/table-session/bill-request', { token, body: {} });
    assertEqualOrThrow(bill.status, 200, 'the guest asks for the bill');
    const held = await order('order-key-0003', cart);
    assertEqualOrThrow(held.status, 409, 'new items wait while the bill awaits payment');
    assertEqualOrThrow(held.body.code, 'bill_awaiting_payment', 'with the code the page knows');

    upsertSettings({
      qr_cloud_enabled: '1',
      qr_cloud_automatic_since: new Date().toISOString(),
    });
    const opened = await join(KEY_CLOSED);
    assertEqualOrThrow(opened.status, 200, 'with automatic acceptance a scan opens the table');
    const otherTable = await call('POST', '/api/v1/orders', {
      token: opened.body.table_token,
      body: cart,
      headers: { 'Idempotency-Key': 'order-key-0001' },
    });
    assertEqualOrThrow(otherTable.status, 409, "a page key cannot replay another table's order");
    assertEqualOrThrow(otherTable.body.code, 'idempotency_key_reused', 'and says why');

    const { setManualOrderAccessState } = require('../main/services/guest-order-access');
    setManualOrderAccessState('PAUSED', GUEST_USER_ID);
    assertEqualOrThrow(
      (await call('GET', '/api/v1/menu', { token })).body.order_access?.code,
      'STORE_PAUSED',
      'a paused store shows the Cloud code before the guest orders',
    );
    const pausedOrder = await call('POST', '/api/v1/orders', {
      token,
      body: cart,
      headers: { 'Idempotency-Key': 'order-key-paused-01' },
    });
    assertEqualOrThrow(pausedOrder.status, 409, 'a paused store refuses the order as the Cloud does');
    assertEqualOrThrow(pausedOrder.body.code, 'STORE_PAUSED', 'with the shared order-access code');
    setManualOrderAccessState('OPEN', GUEST_USER_ID);
    assertEqualOrThrow(
      (await call('GET', '/api/v1/menu', { token })).body.order_access?.code,
      null,
      'an open store takes orders',
    );

    const { branchQrHost } = require('../main/routes/local-qr-gateway');
    assertEqualOrThrow(branchQrHost(), null, 'shared-domain stickers have no branch host');
    openInbox()
      .prepare('UPDATE table_qr_links SET url = ? WHERE pos_table_id = ?')
      .run(`https://qr-siam.example.test/#table=${KEY_OPEN}`, 'tb-open');
    assertEqualOrThrow(
      branchQrHost(),
      'qr-siam.example.test',
      'the branch host comes from the stickers',
    );
    assertEqualOrThrow(
      (await join(KEY_OPEN)).status,
      200,
      'a branch-host sticker still maps to its table',
    );

    const {
      readLocalQrGatewaySettings,
      saveLocalQrGatewaySettings,
      restartLocalQrGateway,
      localQrGatewayRuntime,
      stopLocalQrGateway,
    } = require('../main/local-qr-gateway');
    assertEqualOrThrow(
      readLocalQrGatewaySettings().enabled,
      false,
      'the gateway is off by default',
    );
    const settingsPort = await freePort();
    saveLocalQrGatewaySettings({ enabled: true, port: settingsPort });
    await restartLocalQrGateway();
    assertEqualOrThrow(
      localQrGatewayRuntime().port,
      settingsPort,
      'turning it on starts the gateway',
    );
    assertEqualOrThrow(
      (
        await fetch(`http://127.0.0.1:${settingsPort}/api/v1/menu`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
      200,
      'the started gateway serves the menu',
    );
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '0.0.0.0', resolve));
    saveLocalQrGatewaySettings({ enabled: true, port: blocker.address().port });
    await restartLocalQrGateway();
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
    assertEqualOrThrow(
      localQrGatewayRuntime().error,
      'EADDRINUSE',
      'a busy port is reported, not thrown',
    );
    assertEqualOrThrow(localQrGatewayRuntime().running, false, 'and the gateway stays off');
    saveLocalQrGatewaySettings({ enabled: false, port: settingsPort });
    await restartLocalQrGateway();
    assertEqualOrThrow(localQrGatewayRuntime().running, false, 'turning it off stops the gateway');
    await stopLocalQrGateway();

    upsertSettings({ guest_qr_ordering_enabled: 'false' });
    resetLocalMenuCache();
    assertEqualOrThrow(
      (await call('GET', '/api/v1/menu', { token })).status,
      403,
      'turning QR ordering off closes the gateway API',
    );
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await stopServer();
    closeInbox();
    closeDatabase();
    Module._load = originalLoad;
  }
  console.log('All local QR gateway checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * Local QR order sync: the gateway serves the Cloud's menu ids while the menus match, and queues
 * each gateway order (with the page's key and body hash) for the Cloud until it is stored.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/local-qr-order-sync.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-local-qr-sync-'));

const cloud: {
  menuIds: unknown;
  batches: any[][];
  respond: (orders: any[]) => unknown;
} = { menuIds: null, batches: [], respond: () => ({ results: [] }) };

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  const loaded = originalLoad.apply(this, arguments as any);
  if (loaded && typeof loaded.postConnectorLocalOrders === 'function') {
    return {
      ...loaded,
      readConnectorMenuIds: async () => cloud.menuIds,
      postConnectorLocalOrders: async (_options: unknown, orders: any[]) => {
        cloud.batches.push(orders);
        const answer = cloud.respond(orders);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  }
  return loaded;
};
process.env.FLO_QR_CLOUD_DIR = path.join(testDir, 'qr-cloud');
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-local-qr-sync';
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
const { openInbox, closeInbox } = require('../main/services/qr-cloud/inbox');

const CLOUD = 'https://order.example.test';
const KEY = '11111111-1111-4111-8111-111111111111';
const CLOUD_RICE = '22222222-2222-4222-8222-222222222222';
const CLOUD_REVISION = '33333333-3333-4333-8333-333333333333';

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
  console.log('Local QR order sync');
  console.log('='.repeat(60));
  process.env.PORT = String(await freePort());
  process.env.SERVER_APP_PORT = String(await freePort());
  const db = initTestDb();
  const { startServer, stopServer } = require('../main/server');
  const { createLocalQrGatewayApp } = require('../main/local-qr-gateway');
  const { resetLocalMenuCache } = require('../main/lib/local-qr-gateway-api');
  const { buildCloudCatalog } = require('../main/services/qr-cloud/catalog');
  const sync = require('../main/services/qr-cloud/local-order-sync');

  seedCategory(db, 'c-1', 'Mains');
  seedProduct(db, 'p-rice', 'c-1', 'Fried rice', 60);
  seedTable(db, 'tb-open', 1);
  upsertSettings({
    currency: 'THB',
    qr_cloud_url: CLOUD,
    qr_cloud_mode: 'integrated',
    qr_cloud_enabled: '1',
    qr_cloud_automatic_since: '2026-01-01T00:00:00Z',
  });
  openInbox()
    .prepare('INSERT INTO table_qr_links (cloud_url, pos_table_id, url, expires_at) VALUES (?, ?, ?, ?)')
    .run(CLOUD, 'tb-open', `${CLOUD}/#table=${KEY}`, '9999-12-31T00:00:00Z');
  openGuestTableSession(db, 'tb-open', null);

  await startServer();
  const gateway = http.createServer(createLocalQrGatewayApp());
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const call = async (method: string, route: string, options: any = {}) => {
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

  try {
    const fingerprint = buildCloudCatalog().fingerprint;
    cloud.menuIds = {
      revision: CLOUD_REVISION,
      revision_hash: fingerprint,
      items: [{ external_id: 'p-rice', id: CLOUD_RICE }],
    };
    assertOrThrow(await sync.refreshCloudMenuIds(), 'the Cloud menu ids are saved');
    resetLocalMenuCache();

    const token = (await call('POST', '/api/v1/table-qr/session', { body: { table_key: KEY } })).body
      .table_token;
    const menu = await call('GET', '/api/v1/menu', { token });
    assertEqualOrThrow(menu.body.menu_revision, CLOUD_REVISION, 'the gateway serves the Cloud revision');
    assertEqualOrThrow(menu.body.items[0].id, CLOUD_RICE, 'and the Cloud item id');

    const body = { menu_revision: CLOUD_REVISION, items: [{ menu_item_id: CLOUD_RICE, quantity: 2 }] };
    const placed = await call('POST', '/api/v1/orders', {
      token,
      body,
      headers: { 'Idempotency-Key': 'page-key-0001' },
    });
    assertEqualOrThrow(placed.status, 200, 'the gateway places the order');
    const replay = await call('POST', '/api/v1/orders', {
      token,
      body,
      headers: { 'Idempotency-Key': 'page-key-0001' },
    });
    assertEqualOrThrow(replay.body.replayed, true, 'a resend replays');
    assertEqualOrThrow(sync.localOrderSyncStatus().pending, 1, 'one order waits for the Cloud');

    cloud.respond = () => new Error('offline');
    assertEqualOrThrow(await sync.syncLocalOrders(), 0, 'offline, nothing is sent');
    assertEqualOrThrow(sync.localOrderSyncStatus().pending, 1, 'and the order keeps waiting');
    assertEqualOrThrow(await sync.syncLocalOrders(), 0, 'a retry waits for its backoff');
    assertEqualOrThrow(cloud.batches.length, 1, 'without calling the Cloud again');

    cloud.respond = (orders) => ({
      results: orders.map((order) => ({ client_key: order.client_key, status: 'stored' })),
    });
    assertEqualOrThrow(await sync.syncLocalOrders(Date.now() + 3_600_000), 1, 'online, it is stored');
    const sent = cloud.batches[cloud.batches.length - 1][0];
    assertEqualOrThrow(sent.client_key, 'page-key-0001', 'with the page key');
    assertEqualOrThrow(sent.pos_table_id, 'tb-open', 'the POS table');
    assertEqualOrThrow(
      sent.request_hash,
      crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex'),
      'and the hash the Cloud computes for the same body',
    );
    assertEqualOrThrow(sent.total_satang, 12000, 'and the total');
    assertEqualOrThrow(sync.localOrderSyncStatus().pending, 0, 'nothing waits once stored');

    upsertSettings({ store_name: 'changed' });
    seedProduct(db, 'p-tea', 'c-1', 'Tea', 20);
    resetLocalMenuCache();
    const changed = await call('GET', '/api/v1/menu', { token });
    assertOrThrow(changed.body.menu_revision !== CLOUD_REVISION, 'a changed menu uses its own revision');

    const inboxModule = require('../main/services/qr-cloud/inbox');
    inboxModule
      .openInbox()
      .prepare('INSERT INTO table_qr_links (cloud_url, pos_table_id, url, expires_at) VALUES (?, ?, ?, ?)')
      .run(CLOUD, 'tb-keep', `${CLOUD}/#table=keep`, '9999-12-31T00:00:00Z');
    const old = inboxModule.openInbox();
    old.exec('DROP TABLE cloud_menu_ids; DROP TABLE local_order_sync;');
    old.pragma('user_version = 9');
    inboxModule.closeInbox();
    const upgraded = inboxModule.openInbox();
    assertEqualOrThrow(upgraded.pragma('user_version', { simple: true }), 10, 'an older inbox is upgraded');
    const tables = upgraded.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    assertOrThrow(
      ['cloud_menu_ids', 'local_order_sync'].every((name) => tables.some((row: any) => row.name === name)),
      'and gains the two sync tables',
    );
    assertEqualOrThrow(
      upgraded.prepare('SELECT COUNT(*) AS n FROM table_qr_links WHERE url LIKE ?').get('%keep').n,
      1,
      'while the existing rows stay',
    );
  } finally {
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    await stopServer();
    closeInbox();
    closeDatabase();
    Module._load = originalLoad;
  }
  console.log('All local QR order sync checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

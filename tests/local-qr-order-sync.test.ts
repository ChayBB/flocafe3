/**
 * Local QR order sync: orders taken on the shop network are queued with the page's key and body
 * hash and sent to the Cloud until it stores them, and the Cloud's menu ids are kept for reuse.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/local-qr-order-sync.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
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

const {
  initTestDb,
  seedCategory,
  seedProduct,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { upsertSettings } = require('../main/db');
const { closeInbox } = require('../main/services/qr-cloud/inbox');

const CLOUD = 'https://order.example.test';
const CLOUD_RICE = '22222222-2222-4222-8222-222222222222';
const CLOUD_REVISION = '33333333-3333-4333-8333-333333333333';

async function main() {
  console.log('Local QR order sync');
  console.log('='.repeat(60));
  const db = initTestDb();
  const { buildCloudCatalog } = require('../main/services/qr-cloud/catalog');
  const sync = require('../main/services/qr-cloud/local-order-sync');

  seedCategory(db, 'c-1', 'Mains');
  seedProduct(db, 'p-rice', 'c-1', 'Fried rice', 60);
  upsertSettings({
    currency: 'THB',
    qr_cloud_url: CLOUD,
    qr_cloud_mode: 'integrated',
    qr_cloud_enabled: '1',
    qr_cloud_automatic_since: '2026-01-01T00:00:00Z',
  });

  try {
    assertEqualOrThrow(sync.readCloudMenuIds(), null, 'no Cloud menu ids before the first fetch');
    const fingerprint = buildCloudCatalog().fingerprint;
    cloud.menuIds = {
      revision: CLOUD_REVISION,
      revision_hash: fingerprint,
      items: [{ external_id: 'p-rice', id: CLOUD_RICE }],
    };
    assertOrThrow(await sync.refreshCloudMenuIds(), 'the Cloud menu ids are saved');
    const saved = sync.readCloudMenuIds();
    assertEqualOrThrow(saved?.revision, CLOUD_REVISION, 'the Cloud revision is kept');
    assertEqualOrThrow(saved?.ids.get('p-rice'), CLOUD_RICE, 'with the Cloud item id');

    const body = { menu_revision: CLOUD_REVISION, items: [{ menu_item_id: CLOUD_RICE, quantity: 2 }] };
    const requestHash = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex');
    sync.queueLocalOrder({
      client_key: 'page-key-0001',
      pos_table_id: 'tb-open',
      request_hash: requestHash,
      items: [{ menu_item_id: CLOUD_RICE, quantity: 2 }],
      total_satang: 12000,
    });
    sync.queueLocalOrder({
      client_key: 'page-key-0001',
      pos_table_id: 'tb-open',
      request_hash: requestHash,
      items: [{ menu_item_id: CLOUD_RICE, quantity: 2 }],
      total_satang: 12000,
    });
    assertEqualOrThrow(sync.localOrderSyncStatus().pending, 1, 'one order waits, a resend is not queued twice');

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
    assertEqualOrThrow(sent.request_hash, requestHash, 'the request hash');
    assertEqualOrThrow(sent.total_satang, 12000, 'and the total');
    assertEqualOrThrow(sync.localOrderSyncStatus().pending, 0, 'nothing waits once stored');

    const { openInbox } = require('../main/services/qr-cloud/inbox');
    openInbox()
      .prepare('INSERT INTO table_qr_links (cloud_url, pos_table_id, url, expires_at) VALUES (?, ?, ?, ?)')
      .run(CLOUD, 'tb-open', `${CLOUD}/#table=keep`, '9999-12-31T00:00:00Z');
    const old = openInbox();
    old.exec('DROP TABLE cloud_menu_ids; DROP TABLE local_order_sync;');
    old.pragma('user_version = 9');
    closeInbox();
    const upgraded = openInbox();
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

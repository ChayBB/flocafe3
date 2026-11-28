/**
 * Integration Test: /api/quick-order serves the Server App's Quick Order strip — store settings,
 * each staff member's own pins and panel state, and the store's frequent and recent items.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/quick-order.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-quick-order-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-quick-order';

const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { now } = require('../main/db');
const { quickOrderRoutes } = require('../main/routes/quick-order');
const { getJWTSecret } = require('../main/routes/auth');
const {
  DEFAULT_QUICK_ORDER_SETTINGS,
  normalizeQuickOrderSettings,
  normalizeQuickOrderPrefs,
  DEFAULT_QUICK_ORDER_PREFS,
} = require('../shared/quick-order');

let orderCount = 0;
function sell(
  db: any,
  productId: string,
  quantity: number,
  opts: { daysAgo?: number; minutesAgo?: number; orderStatus?: string; itemStatus?: string } = {},
) {
  orderCount += 1;
  const at = db
    .prepare('SELECT datetime(?, ?, ?) AS at')
    .get(now(), `-${opts.daysAgo ?? 0} days`, `-${opts.minutesAgo ?? 0} minutes`).at;
  const orderNumber = `ORD-QO-${orderCount}`;
  db.prepare(`INSERT INTO orders (order_number, type, status, subtotal, tax_amount, total, created_at, updated_at)
    VALUES (?, 'dine_in', ?, 0, 0, 0, ?, ?)`).run(
    orderNumber,
    opts.orderStatus ?? 'completed',
    at,
    at,
  );
  const orderId = db.prepare('SELECT id FROM orders WHERE order_number = ?').get(orderNumber).id;
  db.prepare(`INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
    VALUES (?, ?, 'Item', 10, ?, 0, 0, 0, ?, ?, ?)`).run(
    orderId,
    productId,
    quantity,
    opts.itemStatus ?? 'served',
    at,
    at,
  );
}

function seedStaff(db: any, id: string, role: string) {
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
  ).run(id, id, `${id}@test.local`, role, now(), now());
  const token = jwt.sign({ userId: id, email: `${id}@test.local`, role }, getJWTSecret(), {
    expiresIn: '1h',
  });
  return { Authorization: `Bearer ${token}` };
}

const json = (value: unknown) => JSON.stringify(value);

function unitChecks() {
  const tooMany = normalizeQuickOrderSettings({ maxPinnedItems: 99 });
  assertOrThrow(!tooMany.ok, 'maxPinnedItems above 48 is rejected');
  const pins = normalizeQuickOrderSettings({ storePins: ['a', 'a', ' ', 'b', 3] });
  assertEqualOrThrow(
    json(pins.ok && pins.settings.storePins),
    json(['a', 'b', '3']),
    'store pins drop repeats and blanks',
  );
  const memberOn = normalizeQuickOrderSettings({ member: { enabled: true } });
  assertEqualOrThrow(
    memberOn.ok && memberOn.settings.member.enabled,
    false,
    'the member lookup cannot be turned on',
  );
  const badState = normalizeQuickOrderPrefs(
    { panelState: 'floating' },
    DEFAULT_QUICK_ORDER_PREFS,
    24,
  );
  assertOrThrow(!badState.ok, 'an unknown panel state is rejected');
  const overMax = normalizeQuickOrderPrefs({ pins: ['a', 'b', 'c'] }, DEFAULT_QUICK_ORDER_PREFS, 2);
  assertOrThrow(!overMax.ok, 'more pins than the store allows are rejected');
}

async function main() {
  unitChecks();
  const db = initTestDb();
  const { authHeader: ownerHeader } = seedOwnerUser(db);
  const amy = seedStaff(db, 'srv-amy', 'server');
  const ben = seedStaff(db, 'srv-ben', 'server');
  seedCategory(db, 'cat-qo', 'Food');
  for (const id of ['tea', 'rice', 'soup', 'old', 'void', 'gone', 'late']) {
    seedProduct(db, `p-${id}`, 'cat-qo', id, 10);
  }
  sell(db, 'p-rice', 3, { minutesAgo: 30 });
  sell(db, 'p-rice', 2, { minutesAgo: 20 });
  sell(db, 'p-tea', 4, { minutesAgo: 10 });
  sell(db, 'p-soup', 1, { daysAgo: 6 });
  sell(db, 'p-old', 50, { daysAgo: 8 });
  sell(db, 'p-void', 50, { itemStatus: 'cancelled' });
  sell(db, 'p-void', 50, { orderStatus: 'cancelled' });
  sell(db, 'p-gone', 50);
  sell(db, 'p-late', 1, { minutesAgo: 1 });
  db.prepare("UPDATE products SET is_active = 0 WHERE id = 'p-gone'").run();

  const app = createApp({ '/api/quick-order': quickOrderRoutes });
  const { baseUrl, server } = await startServer(app);
  try {
    const anonymous = await api(baseUrl, '/api/quick-order');
    assertEqualOrThrow(anonymous.status, 401, 'quick order needs a signed-in user');

    const first = await api(baseUrl, '/api/quick-order', { headers: amy });
    assertEqualOrThrow(first.status, 200, `quick order responds (${json(first.data)})`);
    assertEqualOrThrow(
      json(first.data.settings),
      json(DEFAULT_QUICK_ORDER_SETTINGS),
      'a store without settings gets the defaults',
    );
    assertEqualOrThrow(
      json(first.data.prefs),
      json(DEFAULT_QUICK_ORDER_PREFS),
      'new staff start closed',
    );
    assertEqualOrThrow(
      json(first.data.frequent),
      json(['p-rice', 'p-tea', 'p-late', 'p-soup']),
      'frequent ranks the last 7 days by quantity; older, cancelled and inactive sales are left out',
    );
    assertEqualOrThrow(
      json(first.data.recent),
      json(['p-late', 'p-tea', 'p-rice', 'p-soup', 'p-old']),
      'recent lists the newest orders of the last 30 days first',
    );

    const denied = await api(baseUrl, '/api/quick-order/store-pins', {
      method: 'PUT',
      headers: amy,
      body: { product_ids: ['p-tea'] },
    });
    assertEqualOrThrow(denied.status, 403, 'a server cannot change the store pins');
    const saved = await api(baseUrl, '/api/quick-order/store-pins', {
      method: 'PUT',
      headers: ownerHeader,
      body: { product_ids: ['p-tea', 'p-rice', 'p-tea'] },
    });
    assertEqualOrThrow(saved.status, 200, 'the owner saves the store pins');
    assertEqualOrThrow(
      json(saved.data.settings.storePins),
      json(['p-tea', 'p-rice']),
      'store pins are stored once each, in order',
    );

    const pinned = await api(baseUrl, '/api/quick-order/prefs', {
      method: 'PUT',
      headers: amy,
      body: { panelState: 'pinned', lastTab: 'recent', pins: ['p-soup', 'p-tea'] },
    });
    assertEqualOrThrow(pinned.status, 200, `staff save their prefs (${json(pinned.data)})`);
    const invalid = await api(baseUrl, '/api/quick-order/prefs', {
      method: 'PUT',
      headers: amy,
      body: { lastTab: 'nope' },
    });
    assertEqualOrThrow(invalid.status, 400, 'an unknown tab is rejected');

    const amyAgain = await api(baseUrl, '/api/quick-order', { headers: amy });
    assertEqualOrThrow(
      json(amyAgain.data.prefs),
      json({ panelState: 'pinned', lastTab: 'recent', pins: ['p-soup', 'p-tea'] }),
      'prefs come back for the same staff member',
    );
    const benFirst = await api(baseUrl, '/api/quick-order', { headers: ben });
    assertEqualOrThrow(
      json(benFirst.data.prefs),
      json(DEFAULT_QUICK_ORDER_PREFS),
      "one staff member's prefs never reach another",
    );

    const reset = await api(baseUrl, '/api/quick-order/prefs', {
      method: 'PUT',
      headers: amy,
      body: { pins: null },
    });
    assertEqualOrThrow(reset.data.prefs.pins, null, 'resetting returns to the store pins');
    assertEqualOrThrow(
      reset.data.prefs.panelState,
      'pinned',
      'resetting pins keeps the panel state',
    );

    await api(baseUrl, '/api/quick-order/settings', {
      method: 'PUT',
      headers: ownerHeader,
      body: { personalPinsEnabled: false, frequent: { lookbackDays: 30 } },
    });
    const ignored = await api(baseUrl, '/api/quick-order/prefs', {
      method: 'PUT',
      headers: ben,
      body: { pins: ['p-tea'] },
    });
    assertEqualOrThrow(ignored.data.prefs.pins, null, 'personal pins are ignored when turned off');
    const wider = await api(baseUrl, '/api/quick-order', { headers: ben });
    assertEqualOrThrow(
      wider.data.frequent[0],
      'p-old',
      'a 30-day lookback brings in sales older than a week',
    );
    console.log('All quick order checks passed');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});

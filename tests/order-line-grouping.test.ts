/**
 * Repeated rounds show as one line on every staff and guest surface, from one shared identity,
 * without touching the stored order items.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-line-grouping.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-line-grouping-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  seedTable,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { guestTableOrder } = require('../main/lib/guest-order');
const { orderItemMergeKey } = require('../shared/print/merge-bill-lines');
const { guestBillLines } = require('../frontend/src/components/server-app/GuestBill');
const { orderedItemLines } = require('../frontend/src/components/server-app/OrderedItems');

function main() {
  const db = initTestDb();
  seedTable(db, 'tb-1', 1);
  const orderId = db
    .prepare(
      `INSERT INTO orders (order_number, table_id, type, status, total) VALUES ('G-1', 'tb-1', 'dine_in', 'pending', 0)`,
    )
    .run().lastInsertRowid;
  const insert = db.prepare(
    `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, special_instructions)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertAddon = db.prepare(
    `INSERT INTO order_item_addons (order_item_id, addon_id, addon_name, price, quantity, created_at)
     VALUES (?, ?, ?, ?, 1, '2026-12-11 03:00:00')`,
  );
  const add = (
    product: string,
    name: string,
    price: number,
    quantity: number,
    status = 'served',
    note: string | null = null,
    addon: [string | null, string, number] | null = null,
    lineTotal = price * quantity,
  ) => {
    const id = Number(
      insert.run(orderId, product, name, price, quantity, lineTotal, lineTotal, status, note)
        .lastInsertRowid,
    );
    if (addon) insertAddon.run(id, ...addon);
    return id;
  };
  const r1 = add('p-kale', 'ผัดผักบุ้ง', 60, 1);
  const r2 = add('p-kale', 'ผัดผักบุ้ง', 60, 2, 'pending');
  const r3 = add('p-kale', 'ผัดผักบุ้ง', 60, 1, 'preparing');
  const noted = add('p-kale', 'ผัดผักบุ้ง', 60, 1, 'served', 'ไม่เผ็ด');
  const cancelled = add('p-kale', 'ผัดผักบุ้ง', 60, 1, 'cancelled');
  const egg = add('p-rice', 'ข้าวผัดกุ้ง', 85, 2, 'served', null, [null, 'ไข่ดาว', 10], 190);
  const egg2 = add('p-rice', 'ข้าวผัดกุ้ง', 85, 1, 'served', null, [null, 'ไข่ดาว', 10], 95);
  const plain = add('p-rice', 'ข้าวผัดกุ้ง', 85, 1);
  const before = JSON.stringify(db.prepare('SELECT * FROM order_items ORDER BY id').all());

  const guest = guestTableOrder(db, 'tb-1');
  assertOrThrow(Boolean(guest), 'the guest page reads the table order');
  const keyOf = (id: number) => guest.items.find((item: any) => item.id === id)?.line_key;
  assertOrThrow(Boolean(keyOf(r1)), 'a priced round gets a line key');
  assertEqualOrThrow(
    keyOf(r1),
    keyOf(r2),
    'rounds of the same dish share a key whatever their kitchen stage',
  );
  assertEqualOrThrow(keyOf(r1), keyOf(r3), 'a third round shares it too');
  assertOrThrow(keyOf(noted) !== keyOf(r1), 'a round with its own note keeps its own key');
  assertEqualOrThrow(keyOf(cancelled), null, 'a cancelled round never merges');
  assertEqualOrThrow(keyOf(egg), keyOf(egg2), 'the same add-on merges');
  assertOrThrow(keyOf(plain) !== keyOf(egg), 'a dish without the add-on stays apart');
  assertOrThrow(
    !JSON.stringify(guest.items).includes('ไม่เผ็ด'),
    'the guest payload does not expose notes through the key',
  );

  const billed = guest.items.filter((item: any) => item.status !== 'cancelled');
  const guestLines = guestBillLines(billed).map((line: any) => [
    line.items.map((item: any) => item.id),
    line.quantity,
    line.total,
  ]);
  assertEqualOrThrow(
    JSON.stringify(guestLines),
    JSON.stringify([
      [[r1, r2, r3], 4, 240],
      [[noted], 1, 60],
      [[egg, egg2], 3, 285],
      [[plain], 1, 85],
    ]),
    'guest bill: ผัดผักบุ้ง ×4 = 240 in one line, other differences apart',
  );
  const guestSum = billed.reduce((sum: number, item: any) => sum + Number(item.total), 0);
  assertEqualOrThrow(
    guestBillLines(billed).reduce((sum: number, line: any) => sum + line.total, 0),
    guestSum,
    'guest bill lines add up to the same amount as the rounds',
  );

  const { attachEffectiveAddons } = require('../main/db');
  const staffItems = attachEffectiveAddons(
    db,
    db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId),
  );
  const staffLines = orderedItemLines(staffItems).map((line: any) =>
    line.items.map((item: any) => item.id),
  );
  assertEqualOrThrow(
    JSON.stringify(staffLines),
    JSON.stringify([[r1, r2, r3], [noted], [cancelled], [egg, egg2], [plain]]),
    'staff phone list groups the same way and keeps the cancelled round on its own line',
  );
  const takeaway = orderedItemLines([
    { ...staffItems[0] },
    { ...staffItems[1], service_change: 'takeaway' },
  ]);
  assertEqualOrThrow(takeaway.length, 2, 'a round changed to takeaway stays on its own line');
  const outOfStock = orderedItemLines([
    { ...staffItems[0] },
    { ...staffItems[1], out_of_stock_at: '2026-12-11 03:00:00', status: 'pending' },
  ]);
  assertEqualOrThrow(outOfStock.length, 2, 'an out-of-stock round stays on its own line');
  assertEqualOrThrow(
    orderItemMergeKey({ ...staffItems[0], user_id: 'someone-else' }),
    orderItemMergeKey(staffItems[0]),
    'who sent the round never splits a line',
  );

  assertEqualOrThrow(
    JSON.stringify(db.prepare('SELECT * FROM order_items ORDER BY id').all()),
    before,
    'grouping reads only: every order item row, id, status and time is unchanged',
  );
  console.log('Order line grouping checks passed');
}

try {
  main();
} finally {
  try {
    closeDatabase();
  } catch {}
  Module._load = originalLoad;
  fs.rmSync(testDir, { recursive: true, force: true });
}

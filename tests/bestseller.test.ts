/**
 * Automatic bestseller badge: migration v152, net paid-sales aggregation (voids, refunds, split
 * bills, cancelled and unpaid orders), ranking rules, atomic snapshots, the daily schedule, the
 * settings API with its permissions, and the guest, staff and Cloud payloads that carry ranks only.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-bestseller-'));

Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => activeTestDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-bestseller';

const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  now,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const {
  initDatabase,
  getDatabase,
  buildIdealSchemaDb,
  dayBoundsInTimezone,
} = require('../main/db');
const { currentBusinessDate } = require('../main/services/attendance');
const { bestsellerRoutes } = require('../main/routes/bestseller');
const {
  ACTIVE_RUN_KEY,
  LAST_SCHEDULED_DATE_KEY,
  activeBestsellerRanks,
  aggregateNetSales,
  attachBestsellers,
  bestsellerMenuPayload,
  bestsellerWindow,
  isBestsellerRunDue,
  nextScheduledBestsellerRun,
  rankBestsellers,
  readBestsellerSettings,
  recalculateBestsellers,
  resetBestsellerSchedulerForTests,
  runBestsellerIfDue,
  writeBestsellerSettings,
} = require('../main/services/bestseller');
const { readCloudBestsellers } = require('../main/services/qr-cloud/bestsellers');
const {
  BESTSELLER_SETTINGS_KEY,
  DEFAULT_BESTSELLER_SETTINGS,
  bestsellerLabel,
  normalizeBestsellerSettings,
  parseStoredBestsellerSettings,
} = require('../shared/bestseller');

// Dates follow the real clock; Bangkok business days start 05:00 local.
let TODAY = '';
let IN_WINDOW = '';
let WINDOW_START = '';
let WINDOW_END = '';
let JUST_BEFORE_WINDOW = '';
const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};
const bounds = (date: string) => dayBoundsInTimezone(date, 'Asia/Bangkok', '05:00');

function setDates(db: any) {
  TODAY = currentBusinessDate(db);
  WINDOW_START = bounds(addDays(TODAY, -7))[0];
  WINDOW_END = bounds(addDays(TODAY, -1))[1];
  IN_WINDOW = bounds(addDays(TODAY, -3))[0];
  JUST_BEFORE_WINDOW = new Date(Date.parse(`${WINDOW_START.replace(' ', 'T')}Z`) - 1000)
    .toISOString()
    .replace('T', ' ')
    .replace(/\..*$/, '');
}

const tables = (db: any): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row: any) => row.name);

function checkValidator() {
  const ok = normalizeBestsellerSettings({ lookbackDays: '14', maximumRank: 10 });
  assertOrThrow(ok.ok, 'numeric strings and allowed ranks are accepted');
  assertEqualOrThrow(ok.settings.lookbackDays, 14, 'lookback becomes a number');
  const bad: [Record<string, unknown>, string][] = [
    [{ lookbackDays: 0 }, 'lookbackDays'],
    [{ lookbackDays: 91 }, 'lookbackDays'],
    [{ minimumQuantity: 0 }, 'minimumQuantity'],
    [{ minimumQuantity: 2.5 }, 'minimumQuantity'],
    [{ maximumRank: 4 }, 'maximumRank'],
    [{ rankingScope: 'branch' }, 'rankingScope'],
    [{ dataSource: 'orders' }, 'dataSource'],
    [{ refreshTime: '6:00' }, 'refreshTime'],
    [{ refreshTime: '24:00' }, 'refreshTime'],
    [{ badgeStyle: 'sparkle' }, 'badgeStyle'],
    [{ badgePosition: 'bottom_right' }, 'badgePosition'],
    [{ badgeLabelTh: '   ' }, 'badgeLabelTh'],
    [{ badgeLabelEn: 'x'.repeat(25) }, 'badgeLabelEn'],
    [{ enabled: 'yes' }, 'enabled'],
    [{ excludedProductIds: 'rice' }, 'excludedProductIds'],
    [{ excludedProductIds: [''] }, 'excludedProductIds'],
    [
      { excludedCategoryIds: Array.from({ length: 501 }, (_, i) => `c${i}`) },
      'excludedCategoryIds',
    ],
  ];
  for (const [input, field] of bad) {
    const result = normalizeBestsellerSettings(input);
    assertOrThrow(!result.ok && result.field === field, `${JSON.stringify(input)} is refused`);
  }
  const lists = normalizeBestsellerSettings({ excludedProductIds: ['rice', 'ice', 'rice'] });
  assertOrThrow(lists.ok, 'exclusion lists are accepted');
  assertEqualOrThrow(
    lists.settings.excludedProductIds.join(),
    'ice,rice',
    'de-duplicated and sorted',
  );
  assertEqualOrThrow(
    DEFAULT_BESTSELLER_SETTINGS.excludedCategoryIds.length,
    0,
    'nothing is excluded by default',
  );
  const rows = [
    { product_id: 'rice', category_id: 'staple', net_quantity: 500 },
    { product_id: 'ice', category_id: 'drink', net_quantity: 400 },
    { product_id: 'beer', category_id: 'drink', net_quantity: 300 },
    { product_id: 'towel', category_id: 'other', net_quantity: 200 },
    { product_id: 'pork', category_id: 'fried', net_quantity: 100 },
  ];
  const ranked = rankBestsellers(rows, {
    minimumQuantity: 50,
    maximumRank: 3,
    rankingScope: 'store',
    excludedProductIds: ['ice', 'rice'],
    excludedCategoryIds: ['other'],
  });
  assertEqualOrThrow(
    ranked.map((item: any) => `${item.rank}:${item.product_id}`).join(),
    '1:beer,2:pork',
    'excluded items and categories never rank, and the rest move up',
  );
  const stored = parseStoredBestsellerSettings('{"lookbackDays":30,"maximumRank":7,"x":1}');
  assertEqualOrThrow(stored.lookbackDays, 30, 'valid stored values are kept');
  assertEqualOrThrow(stored.maximumRank, 5, 'an invalid stored value falls back to its default');
  assertEqualOrThrow(parseStoredBestsellerSettings('not json').enabled, true, 'junk is defaults');
  const badge = { style: 'corner_ribbon', position: 'top_left', label_th: 'ขายดี', label_en: 'Hot' };
  assertEqualOrThrow(bestsellerLabel(badge, 'th'), 'ขายดี', 'Thai menu shows the Thai label');
  assertEqualOrThrow(bestsellerLabel(badge, 'th-TH'), 'ขายดี', 'Thai region tags too');
  assertEqualOrThrow(bestsellerLabel(badge, 'en'), 'Hot', 'English menu shows the English label');
  assertEqualOrThrow(bestsellerLabel(badge, 'zh-Hant'), 'Hot', 'other languages use English');
}

function checkUpgrade() {
  closeDatabase();
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-bestseller-upgrade-'));
  const legacy = buildIdealSchemaDb(151);
  assertOrThrow(!tables(legacy).includes('bestseller_runs'), 'v151 has no bestseller tables');
  legacy
    .prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`)
    .run(BESTSELLER_SETTINGS_KEY, JSON.stringify({ enabled: false, lookbackDays: 30 }));
  legacy.prepare(`INSERT INTO categories (id, name) VALUES ('cat-keep', 'ของทอด')`).run();
  legacy
    .prepare(
      `INSERT INTO products (id, category_id, name, price) VALUES ('p-keep', 'cat-keep', 'ปีกไก่', 59)`,
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacy.serialize());
  legacy.close();

  initDatabase();
  const db = getDatabase();
  assertOrThrow(tables(db).includes('bestseller_runs'), 'upgrade creates bestseller_runs');
  assertOrThrow(tables(db).includes('bestseller_rankings'), 'upgrade creates bestseller_rankings');
  const kept = readBestsellerSettings(db);
  assertEqualOrThrow(kept.enabled, false, 'existing settings are not overwritten on upgrade');
  assertEqualOrThrow(kept.lookbackDays, 30, 'existing lookback is kept');
  assertEqualOrThrow(
    db.prepare("SELECT name FROM products WHERE id = 'p-keep'").get()?.name,
    'ปีกไก่',
    'menu rows survive the upgrade',
  );
  closeDatabase();
}

let orderSeq = 0;
type Line = { product: string; qty: number; status?: string; variant?: string };

/** One order with one bill; `split` gives each line's share on two split bills instead. */
function seedSale(
  db: any,
  lines: Line[],
  options: {
    paidAt?: string;
    payment?: string;
    orderStatus?: string;
    split?: { shares: number[][]; payments: string[] };
  } = {},
) {
  orderSeq += 1;
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, status, created_at, updated_at) VALUES (?, ?, ?, ?)`,
      )
      .run(`BS-${orderSeq}`, options.orderStatus ?? 'completed', IN_WINDOW, IN_WINDOW)
      .lastInsertRowid,
  );
  const itemIds = lines.map((line) => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, variant_id, created_at, updated_at)
           VALUES (?, ?, ?, 10, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          orderId,
          line.product,
          line.product,
          line.qty,
          line.qty * 10,
          line.qty * 10,
          line.status ?? 'served',
          line.variant ?? null,
          IN_WINDOW,
          IN_WINDOW,
        ).lastInsertRowid,
    );
    if (line.status === 'voided' || line.status === 'refunded') {
      db.prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at)
         VALUES (?, ?, ?, -10, ?, ?, ?, 'void_adjustment', ?, ?)`,
      ).run(
        orderId,
        line.product,
        `Void: ${line.product}`,
        line.qty,
        -line.qty * 10,
        -line.qty * 10,
        IN_WINDOW,
        IN_WINDOW,
      );
    }
    return id;
  });
  const paidAt = options.paidAt ?? IN_WINDOW;
  const bill = (payment: string, splitGroup: string | null) =>
    Number(
      db
        .prepare(
          `INSERT INTO bills (bill_number, order_id, total, payment_status, paid_at, split_group_id, created_at, updated_at)
           VALUES (?, ?, 0, ?, ?, ?, ?, ?)`,
        )
        .run(
          `B-${orderSeq}-${Math.random()}`,
          orderId,
          payment,
          payment === 'unpaid' ? null : paidAt,
          splitGroup,
          paidAt,
          paidAt,
        ).lastInsertRowid,
    );
  if (!options.split) {
    bill(options.payment ?? 'paid', null);
    return;
  }
  options.split.payments.forEach((payment, billIndex) => {
    const billId = bill(payment, `split-${orderSeq}`);
    itemIds.forEach((itemId, lineIndex) => {
      const share = options.split!.shares[lineIndex][billIndex];
      if (share > 0) {
        db.prepare(
          'INSERT INTO bill_items (bill_id, order_item_id, quantity) VALUES (?, ?, ?)',
        ).run(billId, itemId, share);
      }
    });
  });
}

function seedMenu(db: any) {
  db.prepare(
    `INSERT OR REPLACE INTO settings (key, value) VALUES ('timezone', 'Asia/Bangkok')`,
  ).run();
  db.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('country', 'TH')`).run();
  db.prepare(
    `INSERT OR REPLACE INTO settings (key, value) VALUES ('business_day_start_time', '05:00')`,
  ).run();
  seedCategory(db, 'cat-a', 'อาหารจานเดียว');
  seedCategory(db, 'cat-b', 'เครื่องดื่ม');
  seedCategory(db, 'cat-off', 'หมวดปิด');
  db.prepare("UPDATE categories SET is_active = 0 WHERE id = 'cat-off'").run();
  for (const id of ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10', 'a11', 'a12']) {
    seedProduct(db, id, 'cat-a', `เมนู ${id}`, 50);
  }
  for (const id of ['b1', 'b2', 'b3', 'b4', 'c1', 'd1', 'd2', 'd3']) {
    seedProduct(db, id, 'cat-b', `เมนู ${id}`, 30);
  }
  seedProduct(db, 'off1', 'cat-off', 'ในหมวดปิด', 30);
  db.prepare("UPDATE products SET is_active = 0 WHERE id = 'a9'").run();
  db.prepare("UPDATE products SET deleted_at = ? WHERE id = 'a11'").run(now());
}

function seedSales(db: any) {
  seedSale(db, [{ product: 'a1', qty: 6 }]);
  seedSale(db, [
    { product: 'a1', qty: 6 },
    { product: 'a2', qty: 12 },
  ]);
  seedSale(db, [{ product: 'a3', qty: 11 }]);
  seedSale(db, [{ product: 'a10', qty: 10 }]);
  seedSale(db, [{ product: 'a4', qty: 9 }]);
  seedSale(db, [{ product: 'a5', qty: 30 }], { payment: 'unpaid' });
  seedSale(db, [{ product: 'a5', qty: 30 }], { payment: 'partial' });
  seedSale(db, [{ product: 'a6', qty: 20, status: 'voided' }]);
  seedSale(db, [{ product: 'a7', qty: 15, status: 'refunded' }], { payment: 'partially_refunded' });
  seedSale(db, [{ product: 'a8', qty: 15 }], { orderStatus: 'cancelled' });
  seedSale(db, [{ product: 'a12', qty: 15, status: 'cancelled' }]);
  seedSale(db, [{ product: 'a9', qty: 50 }]);
  seedSale(db, [{ product: 'a11', qty: 50 }]);
  seedSale(db, [{ product: 'off1', qty: 50 }]);
  // Split bills: each share counts once; an unpaid share does not count.
  seedSale(db, [{ product: 'b1', qty: 10 }], {
    split: { shares: [[4, 6]], payments: ['paid', 'paid'] },
  });
  seedSale(db, [{ product: 'b2', qty: 30 }], {
    split: { shares: [[12, 18]], payments: ['paid', 'unpaid'] },
  });
  seedSale(db, [{ product: 'b3', qty: 20 }], { payment: 'refunded' });
  seedSale(db, [{ product: 'b4', qty: 10 }], { payment: 'partially_refunded' });
  seedSale(db, [
    { product: 'c1', qty: 6, variant: 'v-small' },
    { product: 'c1', qty: 6, variant: 'v-large' },
  ]);
  // Window edges for the 05:00 Bangkok business day.
  seedSale(db, [{ product: 'd1', qty: 40 }], { paidAt: JUST_BEFORE_WINDOW });
  seedSale(db, [{ product: 'd2', qty: 40 }], { paidAt: WINDOW_START });
  seedSale(db, [{ product: 'd3', qty: 40 }], { paidAt: WINDOW_END });
}

function checkAggregation(db: any) {
  const window = bestsellerWindow(db, 7, TODAY);
  assertEqualOrThrow(window.startDate, addDays(TODAY, -7), 'window starts N business days back');
  assertEqualOrThrow(window.endDate, addDays(TODAY, -1), 'window ends yesterday');
  assertEqualOrThrow(window.start, WINDOW_START, 'start bound is 05:00 Bangkok');
  assertEqualOrThrow(window.end, WINDOW_END, 'end bound excludes today');

  const net = Object.fromEntries(
    aggregateNetSales(db, window.start, window.end).map((row: any) => [
      row.product_id,
      row.net_quantity,
    ]),
  );
  assertEqualOrThrow(net.a1, 12, 'paid quantities add up across bills');
  assertEqualOrThrow(net.a5, undefined, 'unpaid and partly paid bills are excluded');
  assertEqualOrThrow(net.a6, undefined, 'a voided line and its adjustment net to nothing');
  assertEqualOrThrow(net.a7, undefined, 'a refunded line is excluded, not subtracted twice');
  assertEqualOrThrow(net.a8, undefined, 'cancelled orders are excluded');
  assertEqualOrThrow(net.a12, undefined, 'cancelled lines are excluded');
  assertEqualOrThrow(net.a9, undefined, 'inactive items are excluded');
  assertEqualOrThrow(net.a11, undefined, 'deleted items are excluded');
  assertEqualOrThrow(net.off1, undefined, 'items in an inactive category are excluded');
  assertEqualOrThrow(net.b1, 10, 'split bill shares count once');
  assertEqualOrThrow(net.b2, 12, 'only the paid split share counts');
  assertEqualOrThrow(net.b3, undefined, 'a fully refunded bill is excluded');
  assertEqualOrThrow(net.b4, 10, 'an amount-only partial refund keeps the quantity');
  assertEqualOrThrow(net.c1, 12, 'variants roll up to their menu item');
  assertEqualOrThrow(net.d1, undefined, 'a sale at 04:59 belongs to the day before the window');
  assertEqualOrThrow(net.d2, 40, 'a sale at 05:00 on the first day is inside');
  assertEqualOrThrow(net.d3, undefined, "today's sales are not counted yet");

  const rows = aggregateNetSales(db, window.start, window.end);
  const byCategory = rankBestsellers(rows, {
    minimumQuantity: 10,
    maximumRank: 3,
    rankingScope: 'category',
  });
  const rankOf = Object.fromEntries(byCategory.map((item: any) => [item.product_id, item.rank]));
  assertEqualOrThrow(rankOf.a1, 1, 'tie at 12 goes to the lower item ID');
  assertEqualOrThrow(rankOf.a2, 2, 'the other tied item ranks next');
  assertEqualOrThrow(rankOf.a3, 3, 'third place');
  assertEqualOrThrow(rankOf.a10, undefined, 'outside the top N gets no badge');
  assertEqualOrThrow(rankOf.a4, undefined, 'below the minimum gets no badge');
  assertEqualOrThrow(rankOf.d2, 1, 'categories rank separately');
  assertEqualOrThrow(
    byCategory.filter((item: any) => item.category_id === 'cat-b').length,
    3,
    'top 3 per category',
  );

  const fewer = rankBestsellers(rows, {
    minimumQuantity: 40,
    maximumRank: 5,
    rankingScope: 'category',
  });
  assertEqualOrThrow(fewer.length, 1, 'fewer winners than the maximum is fine');

  const store = rankBestsellers(rows, {
    minimumQuantity: 10,
    maximumRank: 5,
    rankingScope: 'store',
  });
  assertEqualOrThrow(store.length, 5, 'store-wide ranking keeps one list');
  assertEqualOrThrow(store[0].product_id, 'd2', 'store-wide leader');
  assertOrThrow(
    store.every((item: any) => item.category_id === null),
    'store ranks have no category',
  );
}

function checkSnapshots(db: any) {
  writeBestsellerSettings(db, {
    ...DEFAULT_BESTSELLER_SETTINGS,
    minimumQuantity: 10,
    maximumRank: 3,
  });
  const run = recalculateBestsellers(db, {
    trigger: 'manual',
    actorUserId: 'owner-test-001',
    today: TODAY,
  });
  assertEqualOrThrow(run.status, 'success', 'a calculation succeeds');
  assertEqualOrThrow(run.actor_user_id, 'owner-test-001', 'the run records who asked for it');
  const ranks = activeBestsellerRanks(db);
  assertEqualOrThrow(ranks.a1, 1, 'the active snapshot holds the ranks');
  assertEqualOrThrow(Object.keys(ranks).length, run.ranked_count, 'ranked count matches');

  db.exec('ALTER TABLE bill_items RENAME TO bill_items_hidden');
  let threw = false;
  try {
    recalculateBestsellers(db, { trigger: 'manual', today: TODAY });
  } catch {
    threw = true;
  }
  db.exec('ALTER TABLE bill_items_hidden RENAME TO bill_items');
  assertOrThrow(threw, 'a broken calculation reports its failure');
  const failed = db.prepare('SELECT * FROM bestseller_runs ORDER BY id DESC LIMIT 1').get();
  assertEqualOrThrow(failed.status, 'failed', 'the failed run is recorded');
  assertOrThrow(Boolean(failed.error), 'with its error');
  assertEqualOrThrow(
    Number(db.prepare('SELECT value FROM settings WHERE key = ?').get(ACTIVE_RUN_KEY).value),
    run.id,
    'the last good snapshot stays active',
  );
  assertEqualOrThrow(activeBestsellerRanks(db).a1, 1, 'and keeps serving its ranks');

  const second = recalculateBestsellers(db, { trigger: 'manual', today: TODAY });
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM bestseller_rankings WHERE run_id != ?').get(second.id).n,
    0,
    'older snapshots are dropped once a new one is active',
  );
}

function checkSchedule(db: any) {
  resetBestsellerSchedulerForTests();
  const at = (utc: string) => new Date(`${utc.replace(' ', 'T')}Z`);
  db.prepare('DELETE FROM settings WHERE key = ?').run(LAST_SCHEDULED_DATE_KEY);
  // 2026-11-28 05:59 Bangkok = 22:59 UTC on the 27th.
  assertOrThrow(!isBestsellerRunDue(db, at('2026-11-27 22:59:00')), 'not due before 06:00');
  assertOrThrow(isBestsellerRunDue(db, at('2026-11-27 23:00:00')), 'due at 06:00');
  assertEqualOrThrow(
    nextScheduledBestsellerRun(db, at('2026-11-27 22:00:00')),
    '2026-11-28 06:00',
    'next run today',
  );
  const run = runBestsellerIfDue(db, 'scheduled', at('2026-11-28 03:00:00'));
  assertOrThrow(run && run.trigger === 'scheduled', 'a late check catches up once');
  assertEqualOrThrow(
    db.prepare('SELECT value FROM settings WHERE key = ?').get(LAST_SCHEDULED_DATE_KEY).value,
    '2026-11-28',
    'the day is marked done',
  );
  assertEqualOrThrow(
    runBestsellerIfDue(db, 'scheduled', at('2026-11-28 08:00:00')),
    null,
    'not twice a day',
  );
  assertEqualOrThrow(
    nextScheduledBestsellerRun(db, at('2026-11-28 08:00:00')),
    '2026-11-29 06:00',
    'next run tomorrow',
  );
  assertOrThrow(
    isBestsellerRunDue(db, at('2026-11-30 23:30:00')),
    'missed days are one catch-up run',
  );

  writeBestsellerSettings(db, { ...readBestsellerSettings(db), autoRefresh: false });
  assertOrThrow(
    !isBestsellerRunDue(db, at('2026-11-30 23:30:00')),
    'manual mode never runs on its own',
  );
  assertEqualOrThrow(nextScheduledBestsellerRun(db), null, 'and has no next run');
  writeBestsellerSettings(db, {
    ...readBestsellerSettings(db),
    autoRefresh: true,
    refreshTime: '06:00',
  });
}

function checkPayloads(db: any) {
  const menu = attachBestsellers(db, {
    categories: [],
    products: [
      { id: 'a1', name: 'A1' },
      { id: 'a4', name: 'A4' },
    ],
  });
  assertEqualOrThrow(menu.products[0].bestseller_rank, 1, 'guest menu carries the rank');
  assertEqualOrThrow(menu.products[1].bestseller_rank, undefined, 'unranked items carry nothing');
  assertEqualOrThrow(
    menu.bestseller_badge.label_th,
    'เมนูขายดี',
    'the badge look travels with the menu',
  );
  assertOrThrow(!JSON.stringify(menu).includes('quantity'), 'guest menus never see quantities');

  assertEqualOrThrow(bestsellerMenuPayload(db, 'staff'), null, 'staff menu is off by default');
  writeBestsellerSettings(db, { ...readBestsellerSettings(db), showOnStaffMenu: true });
  assertEqualOrThrow(
    bestsellerMenuPayload(db, 'staff').ranks.a1,
    1,
    'staff menu shows ranks when on',
  );

  writeBestsellerSettings(db, { ...readBestsellerSettings(db), showOnQrOrdering: false });
  const hidden = attachBestsellers(db, { categories: [], products: [{ id: 'a1' }] });
  assertEqualOrThrow(hidden.products[0].bestseller_rank, undefined, 'QR switch hides ranks');
  assertEqualOrThrow(hidden.bestseller_badge, undefined, 'and the badge');
  const cloudOff = readCloudBestsellers();
  assertEqualOrThrow(cloudOff.badge, null, 'Cloud gets no badge while QR menus hide it');
  assertEqualOrThrow(cloudOff.items.length, 0, 'and no ranks');

  writeBestsellerSettings(db, { ...readBestsellerSettings(db), showOnQrOrdering: true });
  const cloud = readCloudBestsellers();
  assertEqualOrThrow(cloud.badge.style, 'corner_ribbon', 'Cloud gets the badge look');
  assertOrThrow(
    cloud.items.some((item: any) => item.pos_product_id === 'a1' && item.rank === 1),
    'Cloud gets ranks',
  );
  assertOrThrow(!JSON.stringify(cloud).includes('quantity'), 'Cloud never sees quantities');
}

function token(db: any, id: string, role: string) {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
  ).run(id, id, `${id}@test.local`, role, now(), now());
  return { Authorization: `Bearer ${jwt.sign({ userId: id, role }, process.env.JWT_SECRET)}` };
}

async function checkApi(db: any, authHeader: Record<string, string>) {
  const app = createApp({ '/api/bestseller': bestsellerRoutes });
  const { baseUrl, server } = await startServer(app);
  const cashier = token(db, 'cashier-bs', 'cashier');
  const call = (urlPath: string, method = 'GET', body?: unknown, headers = authHeader) =>
    api(baseUrl, `/api/bestseller${urlPath}`, { method, body, headers });
  try {
    let res = await call('/settings');
    assertEqualOrThrow(res.status, 200, 'owner reads the settings');
    assertOrThrow(Boolean(res.data.last_success), 'with the last good run');

    res = await call('/settings', 'PUT', { maximumRank: 4 });
    assertEqualOrThrow(res.status, 400, 'invalid settings are refused');
    assertEqualOrThrow(res.data.field, 'maximumRank', 'naming the field');

    const before = db.prepare('SELECT COUNT(*) AS n FROM bestseller_runs').get().n;
    res = await call('/settings', 'PUT', { minimumQuantity: 12, badgeLabelEn: 'Popular' });
    assertEqualOrThrow(res.status, 200, 'valid settings save');
    assertEqualOrThrow(res.data.settings.badgeLabelEn, 'Popular', 'and are returned');
    const latest = db.prepare('SELECT * FROM bestseller_runs ORDER BY id DESC LIMIT 1').get();
    assertOrThrow(
      latest.id > before && latest.trigger === 'settings',
      'a ranking change recalculates',
    );

    res = await call('/recalculate', 'POST');
    assertEqualOrThrow(res.status, 200, 'manual recalculation works');

    res = await call('/preview');
    assertEqualOrThrow(res.status, 200, 'managers see the ranking preview');
    const a4 = res.data.rows.find((row: any) => row.product_id === 'a4');
    assertEqualOrThrow(a4.status, 'below_minimum', 'with the reason an item has no badge');
    assertEqualOrThrow(a4.net_quantity, 9, 'and its sold quantity');

    res = await call('/settings', 'PUT', { excludedProductIds: ['a1'] });
    assertEqualOrThrow(res.status, 200, 'an item can be excluded');
    res = await call('/preview');
    const a1 = res.data.rows.find((row: any) => row.product_id === 'a1');
    assertEqualOrThrow(a1.status, 'excluded', 'the preview says why it has no badge');
    assertEqualOrThrow(a1.rank, null, 'and it has no rank');
    res = await call('/settings', 'PUT', { excludedProductIds: [] });
    assertEqualOrThrow(res.status, 200, 'and switched back');

    res = await call('/settings', 'PUT', { enabled: false }, cashier);
    assertEqualOrThrow(res.status, 403, 'cashiers cannot change the settings');
    res = await call('/recalculate', 'POST', undefined, cashier);
    assertEqualOrThrow(res.status, 403, 'or recalculate');
    res = await call('/preview', 'GET', undefined, cashier);
    assertEqualOrThrow(res.status, 403, 'or see sold quantities');
    res = await call('/badges', 'GET', undefined, cashier);
    assertEqualOrThrow(res.status, 200, 'staff can read the badges');
    assertOrThrow(!JSON.stringify(res.data).includes('quantity'), 'which carry no quantities');
  } finally {
    server.close();
  }
}

async function main() {
  console.log('Bestseller badge');
  checkValidator();

  const db = initTestDb();
  assertOrThrow(tables(db).includes('bestseller_runs'), 'fresh install has bestseller_runs');
  assertEqualOrThrow(
    readBestsellerSettings(db).minimumQuantity,
    DEFAULT_BESTSELLER_SETTINGS.minimumQuantity,
    'fresh install gets the default settings',
  );
  const { authHeader } = seedOwnerUser(db);
  seedMenu(db);
  setDates(db);
  seedSales(db);
  checkAggregation(db);
  checkSnapshots(db);
  checkSchedule(db);
  checkPayloads(db);
  await checkApi(db, authHeader);

  checkUpgrade();
  console.log('  ✓ all bestseller checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

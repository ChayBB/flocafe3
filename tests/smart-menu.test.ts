/**
 * Smart menu engine: migration v153, settings validation, trending and frequently-bought-together
 * snapshots (one count per basket, split bills, voids), badge precedence, the recommendation
 * resolver, popup limits, A/B buckets, idempotent events, attribution, sold-out ordering guards,
 * route permissions and the menu payloads that never carry sales figures.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-smart-menu-'));

Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => activeTestDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-smart-menu';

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
const { initDatabase, getDatabase, buildIdealSchemaDb } = require('../main/db');
const { currentBusinessDate } = require('../main/services/attendance');
const { smartMenuRoutes } = require('../main/routes/smart-menu');
const { orderRoutes } = require('../main/routes/orders');
const { recalculateBestsellers } = require('../main/services/bestseller');
const { salesWindow, basketLines } = require('../main/services/sales-analytics');
const { computeTrending, minePairs } = require('../main/services/smart-menu-analytics');
const {
  readSmartMenuSettings,
  writeSmartMenuSettings,
  smartBadges,
  smartMenuPayload,
  attachSmartMenu,
  setSoldOut,
  recordRecommendationEvents,
  recommendationReport,
} = require('../main/services/smart-menu');
const { sanitizeGuestOrderItems } = require('../main/lib/guest-order');
const { readCloudSmartMenu } = require('../main/services/qr-cloud/smart-menu');
const {
  DEFAULT_SMART_MENU_SETTINGS,
  SMART_MENU_SETTINGS_KEY,
  experimentBucket,
  inTreatment,
  normalizeSmartMenuSettings,
  parseStoredSmartMenuSettings,
  popupAllowed,
  primaryBadge,
  resolveRecommendations,
  smartBadgeLabel,
} = require('../shared/smart-menu');

const clone = (value: any) => JSON.parse(JSON.stringify(value));
const tables = (db: any): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row: any) => row.name);
const columns = (db: any, table: string): string[] =>
  db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((row: any) => row.name);
const SMART_TABLES = [
  'trending_rankings',
  'fbt_pairs',
  'upsell_rules',
  'upsell_rule_audit',
  'recommendation_events',
];

function checkValidator() {
  const ok = normalizeSmartMenuSettings({
    trending: { lookbackDays: '14' },
    upselling: { maximumRecommendations: 2 },
    frequentlyBoughtTogether: { excludedProductIds: ['b', 'a', 'a'] },
  });
  assertOrThrow(ok.ok, 'a nested partial update is accepted');
  assertEqualOrThrow(ok.settings.trending.lookbackDays, 14, 'numeric strings become numbers');
  assertEqualOrThrow(ok.settings.trending.minimumGrowthPercent, 30, 'other fields keep defaults');
  assertEqualOrThrow(
    ok.settings.frequentlyBoughtTogether.excludedProductIds.join(','),
    'a,b',
    'exclusion lists are de-duplicated and sorted',
  );
  const bad: [Record<string, unknown>, string][] = [
    [{ enabled: 'yes' }, 'enabled'],
    [{ trending: { lookbackDays: 0 } }, 'trending.lookbackDays'],
    [{ trending: { maximumRank: 11 } }, 'trending.maximumRank'],
    [{ upselling: { maximumRecommendations: 2.5 } }, 'upselling.maximumRecommendations'],
    [
      { frequentlyBoughtTogether: { minimumSupport: 2 } },
      'frequentlyBoughtTogether.minimumSupport',
    ],
    [
      { frequentlyBoughtTogether: { excludedProductIds: [''] } },
      'frequentlyBoughtTogether.excludedProductIds',
    ],
    [{ experiment: { treatmentPercent: 101 } }, 'experiment.treatmentPercent'],
  ];
  for (const [input, field] of bad) {
    const result = normalizeSmartMenuSettings(input);
    assertOrThrow(!result.ok && result.field === field, `${JSON.stringify(input)} is refused`);
  }
  const stored = parseStoredSmartMenuSettings(
    '{"trending":{"lookbackDays":10,"maximumRank":99},"x":1}',
  );
  assertEqualOrThrow(stored.trending.lookbackDays, 10, 'valid stored values are kept');
  assertEqualOrThrow(stored.trending.maximumRank, 5, 'an invalid stored value falls back');
  assertEqualOrThrow(parseStoredSmartMenuSettings('junk').enabled, true, 'junk is defaults');
  assertEqualOrThrow(
    DEFAULT_SMART_MENU_SETTINGS.frequentlyBoughtTogether.minimumPairCount,
    20,
    'FBT default count',
  );
  assertEqualOrThrow(
    DEFAULT_SMART_MENU_SETTINGS.upselling.maximumPopupsPerSession,
    2,
    'popup default',
  );
  assertEqualOrThrow(DEFAULT_SMART_MENU_SETTINGS.weights.margin, 0, 'margin weight is off');
  assertEqualOrThrow(smartBadgeLabel('new', 'th-TH'), 'เมนูใหม่', 'Thai badge label');
  assertEqualOrThrow(smartBadgeLabel('new', 'ja'), 'New', 'other languages use English');
  assertEqualOrThrow(
    smartBadgeLabel('bestseller', 'en', { label_th: 'ขายดี', label_en: 'Hot' }),
    'Hot',
    'the bestseller label follows the bestseller settings',
  );
}

function checkPrecedence() {
  const settings = clone(DEFAULT_SMART_MENU_SETTINGS);
  const facts = {
    soldOut: false,
    available: null,
    managerBadge: null,
    isNew: false,
    trending: false,
    bestseller: false,
  };
  const all = {
    ...facts,
    available: 3,
    managerBadge: 'signature',
    isNew: true,
    trending: true,
    bestseller: true,
  };
  assertEqualOrThrow(
    primaryBadge({ ...all, soldOut: true }, settings, true),
    'sold_out',
    'sold out wins',
  );
  assertEqualOrThrow(primaryBadge(all, settings, true), 'limited', 'then limited');
  assertEqualOrThrow(
    primaryBadge({ ...all, available: 6 }, settings, true),
    'signature',
    'then the manager badge',
  );
  assertEqualOrThrow(
    primaryBadge({ ...all, available: null, managerBadge: null }, settings, true),
    'new',
    'then new',
  );
  assertEqualOrThrow(
    primaryBadge({ ...facts, trending: true, bestseller: true }, settings, true),
    'trending',
    'then trending',
  );
  assertEqualOrThrow(
    primaryBadge({ ...facts, bestseller: true }, settings, true),
    'bestseller',
    'then bestseller',
  );
  assertEqualOrThrow(
    primaryBadge({ ...facts, bestseller: true }, settings, false),
    null,
    'bestseller follows its switch',
  );
  assertEqualOrThrow(primaryBadge(facts, settings, true), null, 'no facts, no badge');
  const off = { ...settings, enabled: false };
  assertEqualOrThrow(
    primaryBadge({ ...all, available: null }, off, true),
    'bestseller',
    'engine off keeps only bestseller',
  );
  assertEqualOrThrow(
    primaryBadge({ ...all, soldOut: true }, off, true),
    'sold_out',
    'and sold out',
  );
}

function checkResolver() {
  const settings = clone(DEFAULT_SMART_MENU_SETTINGS);
  const products = [
    {
      id: 'm1',
      category_id: 'food',
      price: 50,
      variants: [
        { id: 'v-s', price: 50 },
        { id: 'v-l', price: 60 },
        { id: 'v-xs', price: 40 },
      ],
      addonGroups: [{ id: 'g1', maxSelection: 1, addonIds: ['ad1', 'ad2'] }],
    },
    { id: 'd1', category_id: 'drink', price: 20 },
    { id: 'd2', category_id: 'drink', price: 20, soldOut: true },
    { id: 's1', category_id: 'dessert', price: 30 },
    { id: 's2', category_id: 'dessert', price: 35, bestseller: true },
    { id: 'x1', category_id: 'snack', price: 15 },
    { id: 'q1', category_id: 'drink', price: 25 },
  ];
  const rules = [
    {
      id: 'r-add',
      type: 'addon',
      priority: 90,
      sources: { productIds: ['m1'] },
      targets: { addonIds: ['ad1'] },
    },
    {
      id: 'r-up',
      type: 'upgrade',
      priority: 80,
      sources: { productIds: ['m1'] },
      targets: { variantIds: ['v-l', 'v-s', 'v-xs'] },
    },
    {
      id: 'r-x',
      type: 'cross_sell',
      priority: 70,
      sources: { categoryIds: ['food'] },
      targets: { productIds: ['d1', 'd2'] },
    },
    {
      id: 'r-bc',
      type: 'basket_completion',
      priority: 60,
      sources: { productIds: ['m1'] },
      targets: { productIds: ['s1'], categoryIds: ['dessert'] },
    },
    {
      id: 'r-qr',
      type: 'cross_sell',
      priority: 99,
      channels: ['qr'],
      sources: { productIds: ['m1'] },
      targets: { productIds: ['q1'] },
    },
    {
      id: 'r-late',
      type: 'cross_sell',
      priority: 99,
      startsAt: '2099-01-01 00:00:00',
      sources: { productIds: ['m1'] },
      targets: { productIds: ['x1'] },
    },
    {
      id: 'r-afternoon',
      type: 'cross_sell',
      priority: 99,
      schedule: { start: '15:00', end: '17:00' },
      sources: { productIds: ['m1'] },
      targets: { productIds: ['x1'] },
    },
  ];
  // Saturday 12:00 in Bangkok.
  const base = {
    products,
    rules,
    fbt: { m1: [{ productId: 's2', score: 0.5 }] },
    settings: { ...settings, upselling: { ...settings.upselling, maximumRecommendations: 6 } },
    cart: [{ productId: 'm1', variantId: 'v-s', addonIds: [] }],
    channel: 'pos',
    nowUtc: '2026-11-28 05:00:00',
    timezone: 'Asia/Bangkok',
  };
  const keys = (list: any[]) => list.map((item) => `${item.type}:${item.key}`);
  const result = resolveRecommendations(base);
  assertEqualOrThrow(
    keys(result).join(' | '),
    [
      'addon:m1:v-s:ad1',
      'upgrade:m1:v-l:',
      'cross_sell:d1::',
      'frequently_bought_together:s2::',
      'basket_completion:s1::',
    ].join(' | '),
    'every rule type, ranked by score; sold-out, cheaper, other-channel and off-hours targets drop',
  );
  assertEqualOrThrow(result[3].score, 0.7, 'FBT score adds the bestseller popularity weight');
  assertEqualOrThrow(
    resolveRecommendations(base)
      .map((r: any) => r.key)
      .join(),
    result.map((r: any) => r.key).join(),
    'deterministic',
  );

  const full = resolveRecommendations({
    ...base,
    cart: [{ productId: 'm1', variantId: 'v-s', addonIds: ['ad2'] }],
  });
  assertOrThrow(
    !full.some((r: any) => r.type === 'addon'),
    'a full add-on group gets no add-on suggestion',
  );
  const withDessert = resolveRecommendations({
    ...base,
    cart: [...base.cart, { productId: 's1' }],
  });
  assertOrThrow(
    !withDessert.some((r: any) => r.type === 'basket_completion'),
    'a basket with dessert is complete',
  );
  assertOrThrow(
    !withDessert.some((r: any) => r.productId === 's1'),
    'items in the cart are not suggested',
  );
  const qr = resolveRecommendations({ ...base, channel: 'qr' });
  assertEqualOrThrow(qr[0].productId, 'q1', 'a QR-only rule shows on QR');
  const evening = resolveRecommendations({ ...base, nowUtc: '2026-11-28 09:00:00' });
  assertOrThrow(
    evening.some((r: any) => r.ruleId === 'r-afternoon'),
    'a scheduled rule shows inside its hours',
  );
  const dismissed = resolveRecommendations({ ...base, dismissed: ['d1::'] });
  assertOrThrow(
    !dismissed.some((r: any) => r.productId === 'd1'),
    'dismissed suggestions stay hidden',
  );
  const dup = resolveRecommendations({
    ...base,
    rules: [
      ...rules,
      {
        id: 'r-dup',
        type: 'complementary',
        priority: 10,
        sources: { productIds: ['m1'] },
        targets: { productIds: ['d1'] },
      },
    ],
  });
  assertEqualOrThrow(
    dup.filter((r: any) => r.productId === 'd1').length,
    1,
    'one suggestion per item',
  );
  assertEqualOrThrow(
    dup.find((r: any) => r.productId === 'd1').ruleId,
    'r-x',
    'the stronger rule wins',
  );
  assertEqualOrThrow(
    resolveRecommendations({ ...base, settings }).length,
    3,
    'at most three by default',
  );
  const excluded = resolveRecommendations({
    ...base,
    settings: {
      ...base.settings,
      frequentlyBoughtTogether: {
        ...settings.frequentlyBoughtTogether,
        excludedCategoryIds: ['dessert'],
      },
    },
  });
  assertOrThrow(
    !excluded.some((r: any) => r.type === 'frequently_bought_together'),
    'FBT exclusions apply',
  );
  const confirmed = resolveRecommendations({ ...base, cart: [], confirmed: [{ productId: 'm1' }] });
  assertOrThrow(
    confirmed.some((r: any) => r.productId === 'd1'),
    'table-aware uses lines already sent',
  );
  const notAware = resolveRecommendations({
    ...base,
    cart: [],
    confirmed: [{ productId: 'm1' }],
    settings: { ...base.settings, upselling: { ...base.settings.upselling, tableAware: false } },
  });
  assertEqualOrThrow(notAware.length, 0, 'without table awareness an empty cart gets nothing');
  assertEqualOrThrow(
    resolveRecommendations({
      ...base,
      settings: { ...settings, upselling: { ...settings.upselling, enabled: false } },
    }).length,
    0,
    'upselling off returns nothing',
  );
  assertEqualOrThrow(
    resolveRecommendations({ ...base, products: null }).length,
    0,
    'bad input returns nothing',
  );

  const minute = 60_000;
  assertOrThrow(popupAllowed([], 0, settings), 'the first popup is allowed');
  assertOrThrow(!popupAllowed([0], 4 * minute, settings), 'none inside the cooldown');
  assertOrThrow(popupAllowed([0], 5 * minute, settings), 'one after the cooldown');
  assertOrThrow(!popupAllowed([0, 10 * minute], 60 * minute, settings), 'at most two per session');

  assertEqualOrThrow(
    experimentBucket('guest_abc'),
    experimentBucket('guest_abc'),
    'buckets are stable',
  );
  const buckets = new Set(Array.from({ length: 200 }, (_, i) => experimentBucket(`s${i}`)));
  assertOrThrow(buckets.size > 50, 'buckets spread across 0-99');
  assertOrThrow(
    inTreatment('anything', settings),
    'without an experiment everyone sees suggestions',
  );
  const half = { ...settings, experiment: { enabled: true, treatmentPercent: 50 } };
  const treated = Array.from({ length: 200 }, (_, i) => inTreatment(`s${i}`, half)).filter(
    Boolean,
  ).length;
  assertOrThrow(treated > 60 && treated < 140, `a 50% experiment splits sessions (${treated}/200)`);
  assertOrThrow(
    !inTreatment('s1', { ...settings, experiment: { enabled: true, treatmentPercent: 0 } }),
    '0% is all control',
  );
}

function checkPairs() {
  const fbt = clone(DEFAULT_SMART_MENU_SETTINGS.frequentlyBoughtTogether);
  const lines: any[] = [];
  const basket = (orderId: string, items: string[]) =>
    items.forEach((item) =>
      lines.push({
        order_id: orderId,
        product_id: item,
        category_id: item === 'y' ? 'cat-y' : 'cat',
      }),
    );
  for (let i = 1; i <= 25; i++) basket(`o${i}`, ['x', 'y']);
  for (let i = 26; i <= 30; i++) basket(`o${i}`, ['x']);
  for (let i = 31; i <= 100; i++) basket(`o${i}`, ['z']);
  basket('o1', ['x', 'y']);
  const mined = minePairs(lines, fbt);
  assertEqualOrThrow(mined.basketCount, 100, 'one basket per order');
  const xy = mined.pairs.find((p: any) => p.product_id === 'x' && p.related_product_id === 'y');
  const yx = mined.pairs.find((p: any) => p.product_id === 'y' && p.related_product_id === 'x');
  assertEqualOrThrow(xy?.pair_count, 25, 'a repeated item counts once per basket');
  assertEqualOrThrow(xy.support, 0.25, 'support');
  assertEqualOrThrow(xy.confidence, 0.833333, 'confidence x to y');
  assertEqualOrThrow(xy.lift, 3.3333, 'lift');
  assertEqualOrThrow(yx.confidence, 1, 'confidence y to x');
  assertEqualOrThrow(mined.pairs.length, 2, 'both directions, no z pairs');
  const shuffled = minePairs([...lines].reverse(), fbt);
  assertEqualOrThrow(
    JSON.stringify(shuffled),
    JSON.stringify(mined),
    'order of lines does not matter',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, minimumPairCount: 26 }).pairs.length,
    0,
    'pair count threshold',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, minimumSupport: 0.3 }).pairs.length,
    0,
    'support threshold',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, minimumConfidence: 0.9 }).pairs.length,
    1,
    'confidence is per direction',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, minimumLift: 4 }).pairs.length,
    0,
    'lift threshold',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, excludedProductIds: ['y'] }).pairs.length,
    0,
    'excluded items',
  );
  assertEqualOrThrow(
    minePairs(lines, { ...fbt, excludedCategoryIds: ['cat-y'] }).pairs.length,
    0,
    'excluded categories',
  );
  assertEqualOrThrow(minePairs([], fbt).pairs.length, 0, 'no baskets, no pairs');
}

let seq = 0;
type Line = { product: string; qty?: number; total?: number; status?: string; rec?: string };

function seedOrder(
  db: any,
  lines: Line[],
  paidAt: string | null,
  options: { split?: number[][]; payments?: string[]; billTotal?: number } = {},
): { orderId: number; itemIds: number[] } {
  seq += 1;
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, status, created_at, updated_at) VALUES (?, 'completed', ?, ?)`,
      )
      .run(`SM-${seq}`, paidAt ?? now(), paidAt ?? now()).lastInsertRowid,
  );
  const itemIds = lines.map((line) => {
    const qty = line.qty ?? 1;
    const total = line.total ?? qty * 10;
    return Number(
      db
        .prepare(
          `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, recommendation_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          orderId,
          line.product,
          line.product,
          total / qty,
          qty,
          total,
          total,
          line.status ?? 'served',
          line.rec ?? null,
          paidAt ?? now(),
          paidAt ?? now(),
        ).lastInsertRowid,
    );
  });
  const payments = options.payments ?? [paidAt ? 'paid' : 'unpaid'];
  payments.forEach((payment, index) => {
    const billId = Number(
      db
        .prepare(
          `INSERT INTO bills (bill_number, order_id, total, payment_status, paid_at, split_group_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          `SMB-${seq}-${index}`,
          orderId,
          options.billTotal ?? 0,
          payment,
          payment === 'unpaid' ? null : paidAt,
          options.split ? `split-sm-${seq}` : null,
          paidAt ?? now(),
          paidAt ?? now(),
        ).lastInsertRowid,
    );
    options.split?.forEach((shares, lineIndex) => {
      if (shares[index] > 0) {
        db.prepare(
          'INSERT INTO bill_items (bill_id, order_item_id, quantity) VALUES (?, ?, ?)',
        ).run(billId, itemIds[lineIndex], shares[index]);
      }
    });
  });
  return { orderId, itemIds };
}

function checkSnapshots(db: any, today: string) {
  const current = salesWindow(db, 7, today);
  const previous = salesWindow(db, 7, today, 7);
  assertEqualOrThrow(
    previous.endDate < current.startDate,
    true,
    'the previous window ends before the current one',
  );
  const sell = (product: string, qty: number, at: string) => seedOrder(db, [{ product, qty }], at);
  sell('t1', 20, previous.start);
  sell('t1', 30, current.start);
  sell('t2', 20, previous.start);
  sell('t2', 25, current.start);
  sell('t3', 10, previous.start);
  sell('t3', 40, current.start);
  sell('t4', 25, previous.start);
  sell('t4', 30, current.start);
  const trending = computeTrending(db, readSmartMenuSettings(db).trending, today);
  assertEqualOrThrow(
    trending.map((t: any) => t.product_id).join(),
    't1',
    'only growth above every minimum trends',
  );
  assertEqualOrThrow(trending[0].growth_percent, 50, 'with its growth');

  // Baskets for FBT: split bills are one basket, voided and unpaid lines do not count.
  const { itemIds } = seedOrder(
    db,
    [
      { product: 'f1', qty: 2 },
      { product: 'f2', qty: 2 },
    ],
    current.start,
    {
      split: [
        [1, 1],
        [1, 1],
      ],
      payments: ['paid', 'paid'],
    },
  );
  assertEqualOrThrow(itemIds.length, 2, 'split order seeded');
  seedOrder(db, [{ product: 'f1' }, { product: 'f3', status: 'voided' }], current.start);
  seedOrder(db, [{ product: 'f1' }, { product: 'f2' }], null);
  const window = salesWindow(db, 30, today);
  const baskets = basketLines(db, window.start, window.end).filter((line: any) =>
    line.product_id.startsWith('f'),
  );
  assertEqualOrThrow(
    baskets.map((line: any) => line.product_id).join(),
    'f1,f2,f1',
    'a split order is one basket; voided and unpaid lines are left out',
  );

  writeSmartMenuSettings(db, {
    ...readSmartMenuSettings(db),
    frequentlyBoughtTogether: {
      ...readSmartMenuSettings(db).frequentlyBoughtTogether,
      minimumPairCount: 1,
      minimumSupport: 0,
      minimumLift: 0,
    },
  });
  const first = recalculateBestsellers(db, { trigger: 'manual', today });
  const second = recalculateBestsellers(db, { trigger: 'manual', today });
  const runId =
    (second && second.id) || db.prepare('SELECT MAX(id) AS id FROM bestseller_runs').get().id;
  assertOrThrow(Boolean(first), 'a recalculation runs');
  const run = db.prepare('SELECT * FROM bestseller_runs WHERE id = ?').get(runId);
  assertEqualOrThrow(run.trending_count, 1, 'the run records trending rows');
  assertOrThrow(run.fbt_count > 0 && run.basket_count > 0, 'and FBT rows and baskets');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM trending_rankings WHERE run_id != ?').get(runId).n,
    0,
    'older trending snapshots are pruned',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM fbt_pairs WHERE run_id != ?').get(runId).n,
    0,
    'older FBT snapshots are pruned',
  );
  assertOrThrow(
    Boolean(
      db
        .prepare("SELECT 1 FROM fbt_pairs WHERE product_id = 'f1' AND related_product_id = 'f2'")
        .get(),
    ),
    'f1 and f2 are bought together',
  );
}

function checkBadges(db: any) {
  for (const id of ['b-sold', 'b-limited', 'b-zero', 'b-sig', 'b-new', 'b-plain']) {
    seedProduct(db, id, 'cat-m', `เมนู ${id}`, 40);
  }
  assertOrThrow(
    Boolean(
      db.prepare("SELECT first_activated_at FROM products WHERE id = 'b-new'").get()
        .first_activated_at,
    ),
    'a new active item records when it went on sale',
  );
  db.prepare(
    `INSERT INTO products (id, category_id, name, price, is_active, created_at, updated_at) VALUES ('b-later', 'cat-m', 'later', 40, 0, ?, ?)`,
  ).run(now(), now());
  assertEqualOrThrow(
    db.prepare("SELECT first_activated_at FROM products WHERE id = 'b-later'").get()
      .first_activated_at,
    null,
    'an inactive item has no start date',
  );
  db.prepare("UPDATE products SET is_active = 1 WHERE id = 'b-later'").run();
  assertOrThrow(
    Boolean(
      db.prepare("SELECT first_activated_at FROM products WHERE id = 'b-later'").get()
        .first_activated_at,
    ),
    'switching it on sets the date',
  );
  db.prepare(
    "UPDATE products SET first_activated_at = '2000-01-01 00:00:00' WHERE id IN ('b-sold','b-limited','b-zero','b-sig','b-plain')",
  ).run();
  setSoldOut(db, 'b-sold', true, 'owner');
  db.prepare(
    "UPDATE products SET manager_badge = 'signature' WHERE id IN ('b-sold', 'b-sig', 'b-limited')",
  ).run();
  db.prepare(
    "UPDATE products SET track_inventory = 1, stock_quantity = 3 WHERE id = 'b-limited'",
  ).run();
  db.prepare(
    "UPDATE products SET track_inventory = 1, stock_quantity = 0 WHERE id = 'b-zero'",
  ).run();
  const badges = smartBadges(db, 'qr');
  assertEqualOrThrow(badges['b-sold'], 'sold_out', 'manual sold out beats the manager badge');
  assertEqualOrThrow(badges['b-zero'], 'sold_out', 'tracked stock at zero is sold out');
  assertEqualOrThrow(badges['b-limited'], 'limited', 'low tracked stock is limited');
  assertEqualOrThrow(badges['b-sig'], 'signature', 'manager badge');
  assertEqualOrThrow(badges['b-new'], 'new', 'new item');
  assertEqualOrThrow(badges['b-plain'], undefined, 'an old plain item has no badge');
  assertEqualOrThrow(badges.t1, 'new', 'new beats trending');
  db.prepare(
    "UPDATE products SET first_activated_at = '2000-01-01 00:00:00' WHERE id = 't1'",
  ).run();
  assertEqualOrThrow(smartBadges(db, 'qr').t1, 'trending', 'an older item that grows is trending');

  const payload = smartMenuPayload(db, 'qr');
  const text = JSON.stringify(payload);
  for (const secret of [
    'pair_count',
    'support',
    'confidence',
    'lift',
    'quantity',
    'minimumPairCount',
    'weights',
  ]) {
    assertOrThrow(!text.includes(secret), `the menu payload never carries ${secret}`);
  }
  assertOrThrow(Array.isArray(payload.fbt.f1), 'the menu payload carries related items');
  const menu = attachSmartMenu(db, {
    categories: [],
    products: [{ id: 'b-new' }, { id: 'b-plain' }],
  });
  assertEqualOrThrow(menu.products[0].smart_badge, 'new', 'the guest menu marks badges');
  assertEqualOrThrow(menu.products[1].smart_badge, undefined, 'and only where there is one');
  assertOrThrow(Boolean(menu.smart_menu?.settings), 'with the public settings');
  const cloud = readCloudSmartMenu();
  assertOrThrow(
    cloud.badges.some((b: any) => b.pos_product_id === 'b-sold' && b.badge === 'sold_out'),
    'the Cloud gets badges by POS item',
  );
  assertOrThrow(!JSON.stringify(cloud).includes('lift'), 'and no sales figures');
  const ordering = require('../main/services/staff-ordering');
  const before = ordering.readStaffOrderingFeatures(db);
  const entry = ordering.changeStoreDictionary(db, { userId: null, name: 'Manager' }, {
    action: 'create',
    entry: { term: 'ข้าวผัด', synonyms: ['ขผ'], kind: 'abbreviation', enabled: true },
  });
  try {
    ordering.writeStaffOrderingFeatures(db, { ...before, smartSearch: true, foodDictionary: true });
    assertEqualOrThrow(readCloudSmartMenu().meta.search_words, undefined, 'staff words stay private');
    ordering.writeStaffOrderingFeatures(db, { ...before, foodDictionary: true, posGuestSearch: true });
    assertEqualOrThrow(
      JSON.stringify(readCloudSmartMenu(true).meta.search_words),
      JSON.stringify([{ term: 'ข้าวผัด', synonyms: ['ขผ'], kind: 'abbreviation' }]),
      'guest search exports only public words without actor or history',
    );
    assertEqualOrThrow(readCloudSmartMenu().meta.search_words, undefined, 'polling never publishes words');
  } finally {
    ordering.writeStaffOrderingFeatures(db, before);
    ordering.changeStoreDictionary(db, { userId: null, name: null }, { action: 'delete', id: entry.id });
  }
  writeSmartMenuSettings(db, {
    ...readSmartMenuSettings(db),
    upselling: { ...readSmartMenuSettings(db).upselling, showOnQrOrdering: false },
  });
  const hidden = smartMenuPayload(db, 'qr');
  assertEqualOrThrow(
    hidden.settings.upselling.enabled,
    false,
    'the QR switch turns suggestions off',
  );
  assertEqualOrThrow(
    Object.keys(hidden.fbt).length + hidden.rules.length,
    0,
    'and sends no suggestion data',
  );
  assertEqualOrThrow(
    smartMenuPayload(db, 'staff').settings.upselling.enabled,
    true,
    'staff menus keep them',
  );
  writeSmartMenuSettings(db, {
    ...readSmartMenuSettings(db),
    upselling: { ...readSmartMenuSettings(db).upselling, showOnQrOrdering: true },
  });

  assertEqualOrThrow(
    sanitizeGuestOrderItems(db, [{ product_id: 'b-sold', quantity: 1 }]).ok,
    false,
    'guests cannot order a sold-out item',
  );
  const guest = sanitizeGuestOrderItems(db, [
    { product_id: 'b-new', quantity: 1, recommendation_id: 'rec_guest01' },
  ]);
  assertOrThrow(guest.ok, 'guests can order an available item');
  assertEqualOrThrow(
    guest.items[0].recommendation_id,
    'rec_guest01',
    'with the suggestion it came from',
  );
  const junk = sanitizeGuestOrderItems(db, [
    { product_id: 'b-new', quantity: 1, recommendation_id: 'x' },
  ]);
  assertEqualOrThrow(
    junk.items[0].recommendation_id,
    undefined,
    'a malformed suggestion ID is dropped',
  );
}

function checkEvents(db: any) {
  const events = [
    {
      event_id: 'ev_00000001',
      kind: 'impression',
      session_key: 'guest_one',
      recommendation_id: 'rec_00000001',
    },
    {
      event_id: 'ev_00000002',
      kind: 'accepted',
      session_key: 'guest_one',
      recommendation_id: 'rec_00000001',
    },
    { event_id: 'ev_bad', kind: 'impression' },
    { event_id: 'ev_00000003', kind: 'purchase' },
  ];
  const first = recordRecommendationEvents(db, events, 'guest', null);
  assertEqualOrThrow(
    JSON.stringify(first),
    '{"accepted":2,"duplicates":0,"rejected":2}',
    'bad events are skipped',
  );
  const again = recordRecommendationEvents(db, events.slice(0, 2), 'guest', null);
  assertEqualOrThrow(again.duplicates, 2, 'a repeated event is stored once');
  const row = db
    .prepare("SELECT * FROM recommendation_events WHERE event_id = 'ev_00000001'")
    .get();
  assertEqualOrThrow(
    row.experiment_bucket,
    experimentBucket('guest_one'),
    'the bucket comes from the session key',
  );
  assertEqualOrThrow(row.treatment, 1, 'everyone is treatment without an experiment');
  recordRecommendationEvents(
    db,
    [{ event_id: 'ev_00000004', kind: 'click', experiment_bucket: 3, treatment: 0 }],
    'staff',
    'u1',
  );
  const anonymous = db
    .prepare("SELECT * FROM recommendation_events WHERE event_id = 'ev_00000004'")
    .get();
  assertEqualOrThrow(anonymous.experiment_bucket, null, 'a client-sent bucket is ignored');
}

function checkReport(db: any) {
  db.prepare('DELETE FROM recommendation_events').run();
  const at = '2030-06-01 03:00:00';
  const start = '2030-06-01 00:00:00';
  const end = '2030-06-02 00:00:00';
  const paid = seedOrder(
    db,
    [
      { product: 'r1', total: 100, rec: 'rec_rep00001' },
      { product: 'r2', total: 50 },
    ],
    at,
    { billTotal: 150 },
  );
  seedOrder(db, [{ product: 'r3', qty: 2, total: 80, rec: 'rec_rep00002' }], at, {
    split: [[1, 1]],
    payments: ['paid', 'unpaid'],
  });
  seedOrder(db, [{ product: 'r4', total: 70, rec: 'rec_rep00003' }], null);
  seedOrder(db, [{ product: 'r5', total: 30, rec: 'rec_rep00004', status: 'voided' }], at);
  const control = seedOrder(db, [{ product: 'r6', total: 100 }], at, { billTotal: 100 });

  const half = clone(DEFAULT_SMART_MENU_SETTINGS);
  half.experiment = { enabled: true, treatmentPercent: 50 };
  writeSmartMenuSettings(db, { ...readSmartMenuSettings(db), experiment: half.experiment });
  const keys = Array.from({ length: 50 }, (_, i) => `staff_${i}`);
  const treatmentKey = keys.find((key) => inTreatment(key, half))!;
  const controlKey = keys.find((key) => !inTreatment(key, half))!;
  recordRecommendationEvents(
    db,
    [
      {
        event_id: 'ev_rep00001',
        kind: 'exposure',
        session_key: treatmentKey,
        order_id: paid.orderId,
        occurred_at: at,
      },
      {
        event_id: 'ev_rep00002',
        kind: 'exposure',
        session_key: controlKey,
        order_id: control.orderId,
        occurred_at: at,
      },
      { event_id: 'ev_rep00003', kind: 'impression', session_key: treatmentKey, occurred_at: at },
      { event_id: 'ev_rep00004', kind: 'accepted', session_key: treatmentKey, occurred_at: at },
    ],
    'staff',
    'u1',
  );
  const report = recommendationReport(db, start, end);
  assertEqualOrThrow(report.attributed.lines, 2, 'paid suggested lines count once each');
  assertEqualOrThrow(report.attributed.revenue, 140, 'a split bill counts only its paid share');
  assertEqualOrThrow(report.reversed.lines, 1, 'voided suggested lines are reported apart');
  assertEqualOrThrow(report.reversed.revenue, 30, 'with their value');
  assertEqualOrThrow(report.funnel.impression, 1, 'the funnel counts impressions');
  assertEqualOrThrow(report.acceptanceRate, 1, 'and the acceptance rate');
  assertEqualOrThrow(
    report.experiment.incrementalPerOrder,
    50,
    'treatment minus control average order',
  );
  writeSmartMenuSettings(db, {
    ...readSmartMenuSettings(db),
    experiment: DEFAULT_SMART_MENU_SETTINGS.experiment,
  });
}

function token(db: any, id: string, role: string) {
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
  ).run(id, id, `${id}@test.local`, role, now(), now());
  return { Authorization: `Bearer ${jwt.sign({ userId: id, role }, process.env.JWT_SECRET)}` };
}

async function checkApi(db: any, owner: Record<string, string>) {
  const app = createApp({ '/api/smart-menu': smartMenuRoutes, '/api/orders': orderRoutes });
  const { baseUrl, server } = await startServer(app);
  const cashier = token(db, 'cashier-sm', 'cashier');
  const call = (urlPath: string, method = 'GET', body?: unknown, headers = owner) =>
    api(baseUrl, urlPath, { method, body, headers });
  try {
    let res = await call('/api/smart-menu/settings', 'PUT', { trending: { maximumRank: 0 } });
    assertEqualOrThrow(res.status, 400, 'invalid settings are refused');
    assertEqualOrThrow(res.data.field, 'trending.maximumRank', 'naming the field');
    res = await call('/api/smart-menu/settings', 'PUT', { newMenu: { days: 21 } });
    assertEqualOrThrow(res.status, 200, 'valid settings save');
    assertEqualOrThrow(res.data.recalculated, false, 'a display-only change does not recalculate');
    res = await call('/api/smart-menu/settings', 'PUT', { trending: { minimumGrowthPercent: 40 } });
    assertEqualOrThrow(res.data.recalculated, true, 'an analytics change recalculates');

    res = await call('/api/smart-menu/upsell-rules', 'POST', {
      name: 'x',
      type: 'upgrade',
      sources: { productIds: ['m'] },
      targets: {},
    });
    assertEqualOrThrow(res.status, 400, 'a rule without targets is refused');
    assertEqualOrThrow(res.data.field, 'targets.variantIds', 'naming the field');
    res = await call('/api/smart-menu/upsell-rules', 'POST', {
      name: 'น้ำคู่ข้าว',
      type: 'cross_sell',
      sources: { productIds: ['b-new'] },
      targets: { productIds: ['b-plain'] },
    });
    assertEqualOrThrow(res.status, 201, 'a valid rule is created');
    const ruleId = res.data.id;
    res = await call(`/api/smart-menu/upsell-rules/${ruleId}`, 'PUT', {
      name: 'น้ำคู่ข้าว',
      type: 'cross_sell',
      status: 'paused',
      sources: { productIds: ['b-new'] },
      targets: { productIds: ['b-plain'] },
    });
    assertEqualOrThrow(res.data.status, 'paused', 'and updated');
    const deleted = await fetch(`${baseUrl}/api/smart-menu/upsell-rules/${ruleId}`, {
      method: 'DELETE',
      headers: owner,
    });
    assertEqualOrThrow(deleted.status, 204, 'and deleted');
    assertEqualOrThrow(
      db
        .prepare('SELECT GROUP_CONCAT(action) AS a FROM upsell_rule_audit WHERE rule_id = ?')
        .get(ruleId).a,
      'create,update,delete',
      'each change is audited',
    );

    res = await call('/api/smart-menu/products/b-plain', 'PUT', { managerBadge: 'gold' });
    assertEqualOrThrow(res.status, 400, 'unknown manager badges are refused');
    res = await call('/api/smart-menu/products/b-plain', 'PUT', {
      soldOut: true,
      managerBadge: 'chef_choice',
    });
    assertEqualOrThrow(res.status, 200, 'managers mark an item sold out');
    assertOrThrow(
      Boolean(res.data.sold_out_at) && res.data.manager_badge === 'chef_choice',
      'and set its badge',
    );
    res = await call('/api/smart-menu/products/missing', 'PUT', { soldOut: true });
    assertEqualOrThrow(res.status, 404, 'unknown items are 404');

    res = await call('/api/orders', 'POST', {
      type: 'takeaway',
      items: [{ product_id: 'b-plain', quantity: 1 }],
    });
    assertEqualOrThrow(res.status, 409, 'staff cannot order a sold-out item');
    res = await call('/api/orders', 'POST', {
      type: 'takeaway',
      items: [
        { product_id: 'b-new', quantity: 1, recommendation_id: 'rec_order001' },
        { product_id: 'b-sig', quantity: 1, recommendation_id: 'bad' },
      ],
    });
    assertEqualOrThrow(
      res.status,
      201,
      `an order with a suggested line is created (${JSON.stringify(res.data)})`,
    );
    const tagged = db
      .prepare(
        'SELECT product_id, recommendation_id FROM order_items WHERE order_id = ? ORDER BY product_id',
      )
      .all(res.data.order.id);
    assertEqualOrThrow(
      tagged.find((r: any) => r.product_id === 'b-new')?.recommendation_id,
      'rec_order001',
      'the line keeps its suggestion',
    );
    assertEqualOrThrow(
      tagged.find((r: any) => r.product_id === 'b-sig')?.recommendation_id,
      null,
      'a malformed ID is not stored',
    );

    res = await call(
      '/api/smart-menu/events',
      'POST',
      { events: [{ event_id: 'ev_api00001', kind: 'click' }] },
      cashier,
    );
    assertEqualOrThrow(res.status, 200, 'staff record events');
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT source, actor_user_id FROM recommendation_events WHERE event_id = 'ev_api00001'",
        )
        .get().actor_user_id,
      'cashier-sm',
      'attributed to the staff member',
    );
    res = await call('/api/smart-menu/events', 'POST', { events: 'x' }, cashier);
    assertEqualOrThrow(res.status, 400, 'a malformed batch is refused');

    res = await call('/api/smart-menu/menu-meta', 'GET', undefined, cashier);
    assertEqualOrThrow(res.status, 200, 'staff read menu data');
    assertOrThrow(!JSON.stringify(res.data).includes('pair_count'), 'without sales figures');
    for (const [url, method, body] of [
      ['/api/smart-menu/settings', 'PUT', { enabled: false }],
      ['/api/smart-menu/preview', 'GET', undefined],
      ['/api/smart-menu/report', 'GET', undefined],
      ['/api/smart-menu/products/b-new', 'PUT', { soldOut: true }],
      ['/api/smart-menu/upsell-rules', 'POST', {}],
    ] as const) {
      res = await call(url, method, body, cashier);
      assertEqualOrThrow(res.status, 403, `cashiers cannot ${method} ${url}`);
    }
    res = await call('/api/smart-menu/preview');
    assertEqualOrThrow(res.status, 200, 'managers see the analytics preview');
    assertOrThrow(
      res.data.pairs.some((p: any) => p.lift !== undefined),
      'with lift and counts',
    );
    res = await call('/api/smart-menu/report?days=30');
    assertEqualOrThrow(res.status, 200, 'managers read the report');
    assertOrThrow(typeof res.data.funnel === 'object', 'with the funnel');
  } finally {
    server.close();
  }
}

function checkUpgrade() {
  closeDatabase();
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-smart-menu-upgrade-'));
  const legacy = buildIdealSchemaDb(152);
  assertOrThrow(!tables(legacy).includes('upsell_rules'), 'v152 has no smart menu tables');
  legacy.prepare(`INSERT INTO categories (id, name) VALUES ('cat-keep', 'ของทอด')`).run();
  legacy
    .prepare(
      `INSERT INTO products (id, category_id, name, price, is_active) VALUES ('p-keep', 'cat-keep', 'ปีกไก่', 59, 1)`,
    )
    .run();
  legacy
    .prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`)
    .run(SMART_MENU_SETTINGS_KEY, JSON.stringify({ enabled: false }));
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacy.serialize());
  legacy.close();

  initDatabase();
  const db = getDatabase();
  for (const table of SMART_TABLES)
    assertOrThrow(tables(db).includes(table), `upgrade creates ${table}`);
  for (const column of ['first_activated_at', 'manager_badge', 'sold_out_at', 'sold_out_by']) {
    assertOrThrow(columns(db, 'products').includes(column), `upgrade adds products.${column}`);
  }
  assertOrThrow(
    columns(db, 'order_items').includes('recommendation_id'),
    'and order_items.recommendation_id',
  );
  const kept = db
    .prepare("SELECT name, first_activated_at FROM products WHERE id = 'p-keep'")
    .get();
  assertEqualOrThrow(kept.name, 'ปีกไก่', 'menu rows survive the upgrade');
  assertEqualOrThrow(kept.first_activated_at, null, 'existing items are not marked new');
  assertEqualOrThrow(
    readSmartMenuSettings(db).enabled,
    false,
    'existing settings are not overwritten',
  );
  closeDatabase();
}

async function main() {
  console.log('Smart menu engine');
  checkValidator();
  checkPrecedence();
  checkResolver();
  checkPairs();

  const db = initTestDb();
  for (const table of SMART_TABLES)
    assertOrThrow(tables(db).includes(table), `fresh install has ${table}`);
  assertEqualOrThrow(
    readSmartMenuSettings(db).frequentlyBoughtTogether.lookbackDays,
    30,
    'fresh install gets the default settings',
  );
  const { authHeader } = seedOwnerUser(db);
  for (const [key, value] of [
    ['timezone', 'Asia/Bangkok'],
    ['country', 'TH'],
    ['business_day_start_time', '05:00'],
  ]) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }
  seedCategory(db, 'cat-m', 'เมนู');
  for (const id of ['t1', 't2', 't3', 't4', 'f1', 'f2', 'f3', 'r1', 'r2', 'r3', 'r4', 'r5', 'r6']) {
    seedProduct(db, id, 'cat-m', `เมนู ${id}`, 50);
  }
  const today = currentBusinessDate(db);
  checkSnapshots(db, today);
  checkBadges(db);
  checkEvents(db);
  checkReport(db);
  await checkApi(db, authHeader);

  checkUpgrade();
  console.log('  ✓ all smart menu checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

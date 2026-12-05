/**
 * Marketing analytics: repeat rate, new members, tier mix, points liability, and RFM bands over
 * paid bills in a store-local date range, and campaign and automation results (members who paid
 * or redeemed within a window after their message). Read-only and behind its flag.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-analytics.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-analytics-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  seedCustomer,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { marketingRoutes } = require('../main/routes/marketing');
const { rfmBand } = require('../main/services/marketing/analytics');
const { getPointsConfig } = require('../main/lib/loyalty-points');

let billId = 0;
function paidBill(db: any, customerId: string, paidAt: string, total = 100) {
  billId += 1;
  db.prepare(
    `INSERT INTO orders (id, order_number, customer_id, status, total, created_at, updated_at)
     VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
  ).run(billId, `O-${billId}`, customerId, total, paidAt, paidAt);
  db.prepare(
    `INSERT INTO bills (id, bill_number, order_id, customer_id, subtotal, total, payment_status, paid_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)`,
  ).run(billId, `B-${billId}`, billId, customerId, total, total, paidAt, paidAt, paidAt);
}

function seedCashier(db: any): Record<string, string> {
  const jwt = require('jsonwebtoken');
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('cashier-an', 'Cashier', 'cashier-an@test.local', 'x', 'cashier', 1, ?, ?)`,
  ).run(now(), now());
  const token = jwt.sign(
    { userId: 'cashier-an', email: 'cashier-an@test.local', role: 'cashier' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  return { Authorization: `Bearer ${token}` };
}

async function main() {
  console.log('Marketing analytics');
  console.log('='.repeat(60));

  assertEqualOrThrow(rfmBand(null, 0), 'no_visits', 'no visit is its own band');
  assertEqualOrThrow(rfmBand(5, 4), 'champion', 'recent and frequent is a champion');
  assertEqualOrThrow(rfmBand(5, 1), 'recent', 'recent but rare is recent');
  assertEqualOrThrow(rfmBand(60, 4), 'loyal', 'frequent but not recent is loyal');
  assertEqualOrThrow(rfmBand(60, 1), 'at_risk', 'rare and fading is at risk');
  assertEqualOrThrow(rfmBand(120, 9), 'lapsed', 'over 90 days is lapsed');

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  const cashier = seedCashier(db);
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('timezone', 'Asia/Bangkok')",
  ).run();
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('loyalty_mode', 'points')",
  ).run();

  ['c-champ', 'c-recent', 'c-loyal', 'c-risk', 'c-lapsed', 'c-none'].forEach((id, index) =>
    seedCustomer(db, id, id, `+668100000${index}`),
  );
  seedCustomer(db, 'c-gone', 'Gone');
  db.prepare("UPDATE customers SET is_active = 0 WHERE id = 'c-gone'").run();
  db.prepare("UPDATE customers SET created_at = '2026-06-01 00:00:00'").run();
  db.prepare(
    "UPDATE customers SET created_at = '2027-02-01 00:00:00' WHERE id IN ('c-recent', 'c-none')",
  ).run();
  db.prepare(
    "INSERT OR REPLACE INTO member_tiers (code, name, min_qualifying_cents, multiplier, sort_order) VALUES ('gold', 'Gold', 100000, 1.5, 1)",
  ).run();
  db.prepare("UPDATE customers SET tier_code = 'gold' WHERE id = 'c-champ'").run();

  for (const at of [
    '2027-03-02 05:00:00',
    '2027-03-08 05:00:00',
    '2027-03-12 05:00:00',
    '2027-03-25 05:00:00',
  ])
    paidBill(db, 'c-champ', at);
  paidBill(db, 'c-recent', '2027-03-20 05:00:00');
  for (const at of [
    '2027-01-05 05:00:00',
    '2027-01-12 05:00:00',
    '2027-01-20 05:00:00',
    '2027-01-28 05:00:00',
  ])
    paidBill(db, 'c-loyal', at);
  paidBill(db, 'c-risk', '2027-02-10 05:00:00');
  paidBill(db, 'c-lapsed', '2026-10-01 05:00:00');
  // 00:30 on 1 January in Bangkok is still 31 December in UTC.
  paidBill(db, 'c-gone', '2026-12-31 17:30:00', 40);
  paidBill(db, 'c-gone', '2026-12-31 16:30:00', 40);

  const ledger = db.prepare(
    `INSERT INTO points_ledger (customer_id, bill_id, kind, points, created_at) VALUES (?, ?, ?, ?, ?)`,
  );
  ledger.run('c-champ', 1, 'earn', 200, '2027-03-02 05:00:00');
  ledger.run('c-champ', null, 'redeem', -50, '2027-03-27 05:00:00');
  ledger.run('c-gone', null, 'adjust', 999, '2027-01-01 00:00:00');

  db.prepare(
    `INSERT INTO marketing_campaigns (id, name, segment_id, message, status, send_mode, sent_at, created_at, updated_at)
     VALUES ('camp-1', 'March promo', NULL, 'Hi', 'sent', 'mock', '2027-03-15 03:00:00', ?, ?),
            ('camp-old', 'Old', NULL, 'Hi', 'sent', 'mock', '2026-12-01 03:00:00', ?, ?)`,
  ).run(now(), now(), now(), now());
  const recipient = db.prepare(
    `INSERT INTO marketing_campaign_recipients (campaign_id, customer_id, phone, body, status, skip_reason, created_at)
     VALUES (?, ?, '+66810000000', 'Hi', ?, ?, '2027-03-15 03:00:00')`,
  );
  recipient.run('camp-1', 'c-recent', 'sent', null);
  recipient.run('camp-1', 'c-champ', 'sent', null);
  recipient.run('camp-1', 'c-loyal', 'skipped', 'no_consent');
  db.prepare(
    `INSERT INTO marketing_automation_rules (id, name, trigger, days, message, enabled, created_at, updated_at)
     VALUES ('r1', 'Win back', 'winback', 30, 'Miss you', 1, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO marketing_automation_runs (rule_id, customer_id, period_key, status, send_mode, created_at, updated_at)
     VALUES ('r1', 'c-risk', '2027-01-01', 'dry_run', 'dry_run', '2027-02-05 03:00:00', '2027-02-05 03:00:00')`,
  ).run();

  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  const q = '?from=2027-01-01&to=2027-03-31';
  try {
    let res = await call(`/analytics/members${q}`, owner);
    assertEqualOrThrow(res.status, 404, 'analytics is absent while flags are off');
    await call('/flags', owner, 'PUT', { center: true, analytics: true });
    res = await call(`/analytics/members${q}`, owner);
    assertEqualOrThrow(res.status, 404, 'analytics needs membership');
    await call('/flags', owner, 'PUT', { membership: true });
    res = await call(`/analytics/members${q}`, cashier);
    assertEqualOrThrow(res.status, 403, 'a cashier cannot see analytics by default');
    res = await call('/analytics/members?from=2027-01-01&to=2028-03-01', manager);
    assertEqualOrThrow(res.data.code, 'range_invalid', 'a range over 400 days is refused');
    res = await call('/analytics/members?from=2027-02-30&to=2027-03-01', manager);
    assertEqualOrThrow(res.data.code, 'range_invalid', 'an impossible date is refused');

    res = await call(`/analytics/members${q}`, manager);
    assertEqualOrThrow(res.status, 200, 'a manager sees member analytics');
    const m = res.data;
    assertEqualOrThrow(m.repeat.customers, 5, 'five members paid in the range');
    assertEqualOrThrow(m.repeat.repeatCustomers, 2, 'two came back more than once');
    assertEqualOrThrow(m.repeat.bills, 11, 'bills in the range follow the store day');
    assertEqualOrThrow(m.repeat.revenue, 1040, 'revenue sums paid bills in the range');
    assertEqualOrThrow(m.members.active, 6, 'inactive members are not counted');
    assertEqualOrThrow(m.members.joined, 2, 'members who joined in the range');
    const tier = (code: string | null) => m.tierMix.find((t: any) => t.code === code)?.members;
    assertEqualOrThrow(tier(null), 5, 'members without a tier');
    assertEqualOrThrow(tier('gold'), 1, 'gold members');
    assertEqualOrThrow(m.points.outstanding, 150, 'liability counts active members only');
    const config = getPointsConfig(db);
    assertEqualOrThrow(
      m.points.value,
      (150 * config.redeemValue) / config.redeemPoints,
      'liability is valued at the redemption rate',
    );
    const band = (name: string) => m.rfm.find((b: any) => b.band === name)?.members;
    assertEqualOrThrow(band('champion'), 1, 'one champion');
    assertEqualOrThrow(band('recent'), 1, 'one recent member');
    assertEqualOrThrow(band('loyal'), 1, 'one loyal member');
    assertEqualOrThrow(band('at_risk'), 1, 'one member at risk');
    assertEqualOrThrow(band('lapsed'), 1, 'one lapsed member');
    assertEqualOrThrow(band('no_visits'), 1, 'one member never paid');

    res = await call('/analytics/members?from=2027-01-01&to=2027-01-01', manager);
    assertEqualOrThrow(res.data.repeat.bills, 1, 'only the bill after local midnight counts');

    res = await call(`/analytics/attribution${q}`, manager);
    assertEqualOrThrow(res.data.windowDays, 7, 'the window defaults to 7 days');
    assertEqualOrThrow(res.data.campaigns.length, 1, 'only campaigns sent in the range are listed');
    let camp = res.data.campaigns[0];
    assertEqualOrThrow(camp.messaged, 2, 'skipped recipients are not counted as messaged');
    assertEqualOrThrow(camp.returned, 1, 'one member paid within 7 days');
    assertEqualOrThrow(camp.revenue, 100, 'revenue after the message');
    assertEqualOrThrow(camp.redeemed, 0, 'no redemption within 7 days');
    res = await call(`/analytics/attribution${q}&window=14`, manager);
    camp = res.data.campaigns[0];
    assertEqualOrThrow(camp.returned, 2, 'both paid within 14 days');
    assertEqualOrThrow(camp.redeemed, 1, 'one redeemed within 14 days');
    const rule = res.data.automations[0];
    assertEqualOrThrow(rule.name, 'Win back', 'automation rules with runs are listed');
    assertEqualOrThrow(rule.returned, 1, 'the won-back member returned');
    assertEqualOrThrow(rule.dryRun, true, 'dry-run results are marked');
    res = await call(`/analytics/attribution${q}&window=0`, manager);
    assertEqualOrThrow(res.data.code, 'window_invalid', 'the window must be at least a day');

    const writes = db.prepare('SELECT COUNT(*) AS n FROM marketing_audit_log').get().n;
    await call(`/analytics/members${q}`, manager);
    await call(`/analytics/attribution${q}`, manager);
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM marketing_audit_log').get().n,
      writes,
      'analytics writes nothing',
    );
    assertOrThrow(true, 'done');
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing analytics checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

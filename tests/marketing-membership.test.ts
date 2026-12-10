/**
 * Marketing membership API: switched-off flags hide every member route, consent is append-only
 * per purpose, tiers and loyalty mode are validated and audited, points adjustments keep the
 * balance non-negative, segments filter by rule, and anonymize keeps bills and ledgers.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-membership.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-membership-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const jwt = require('jsonwebtoken');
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

function seedCashier(db: any): Record<string, string> {
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('cashier-mkt', 'Cashier', 'cashier-mkt@test.local', 'x', 'cashier', 1, ?, ?)`,
  ).run(now(), now());
  const token = jwt.sign(
    { userId: 'cashier-mkt', email: 'cashier-mkt@test.local', role: 'cashier' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  return { Authorization: `Bearer ${token}` };
}

function seedPaidBill(db: any, id: number, customerId: string, total: number, paidAt: string) {
  db.prepare(
    `INSERT INTO orders (id, order_number, customer_id, status, total, created_at, updated_at)
     VALUES (?, ?, ?, 'completed', ?, ?, ?)`,
  ).run(id, `O-${id}`, customerId, total, paidAt, paidAt);
  db.prepare(
    `INSERT INTO bills (id, bill_number, order_id, customer_id, subtotal, total, payment_status, paid_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'paid', ?, ?, ?)`,
  ).run(id, `B-${id}`, id, customerId, total, total, paidAt, paidAt, paidAt);
}

function utcDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 19).replace('T', ' ');
}

async function main() {
  console.log('Marketing membership API');
  console.log('='.repeat(60));
  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  const cashier = seedCashier(db);
  seedCustomer(db, 'c-gold', 'Gold Member', '0811111111');
  seedCustomer(db, 'c-lapsed', 'Lapsed Member', '0822222222');
  seedCustomer(db, 'c-new', 'New Member', '0833333333');
  db.prepare("UPDATE customers SET birthday = '1990-04-13' WHERE id = 'c-gold'").run();
  seedPaidBill(db, 9001, 'c-gold', 900, utcDaysAgo(3));
  seedPaidBill(db, 9002, 'c-gold', 600, utcDaysAgo(10));
  seedPaidBill(db, 9003, 'c-lapsed', 200, utcDaysAgo(120));

  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  try {
    // Flags default off and hide member routes.
    let res = await call('/flags', owner);
    assertEqualOrThrow(res.status, 200, 'flags answer while marketing is off');
    assertEqualOrThrow(res.data.center, false, 'center flag defaults off');
    res = await call('/members/c-gold', owner);
    assertEqualOrThrow(res.status, 404, 'member route is absent while off');
    assertEqualOrThrow(res.data.code, 'marketing_disabled', 'off answers marketing_disabled');

    res = await call('/flags', manager, 'PUT', { center: true, membership: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot switch marketing flags');
    res = await call('/flags', owner, 'PUT', { center: true });
    assertEqualOrThrow(res.data.membership, false, 'membership stays off until switched on');
    res = await call('/members/c-gold', owner);
    assertEqualOrThrow(res.status, 404, 'center alone does not open membership');
    res = await call('/flags', owner, 'PUT', { membership: true });
    assertEqualOrThrow(res.data.membership, true, 'owner switches membership on');

    // Profile.
    res = await call('/members/c-gold', manager);
    assertEqualOrThrow(res.status, 200, 'manager reads the member profile');
    assertEqualOrThrow(res.data.stats.visits, 2, 'profile counts paid visits');
    assertEqualOrThrow(res.data.loyaltyMode, 'cashback', 'loyalty mode starts as cashback');
    assertOrThrow(
      res.data.consents.every((c: any) => c.status === null),
      'no consent recorded yet reads as null',
    );
    res = await call('/members/missing', owner);
    assertEqualOrThrow(res.status, 404, 'unknown member is 404');
    res = await call('/members/c-gold', cashier);
    assertEqualOrThrow(res.status, 403, 'cashier has no marketing.view by default');

    // Consent.
    res = await call('/members/c-gold/consents', cashier, 'POST', {
      purpose: 'marketing_sms',
      status: 'granted',
      source: 'pos',
      notice_version: 'v1',
    });
    assertEqualOrThrow(res.status, 200, 'cashier records consent at the counter');
    res = await call('/members/c-gold/consents', owner, 'POST', {
      purpose: 'marketing_sms',
      status: 'withdrawn',
    });
    const sms = res.data.find((c: any) => c.purpose === 'marketing_sms');
    assertEqualOrThrow(sms.status, 'withdrawn', 'the latest consent row wins');
    res = await call('/members/c-gold/consents', owner, 'POST', {
      purpose: 'email_spam',
      status: 'granted',
    });
    assertEqualOrThrow(res.data.code, 'purpose_invalid', 'unknown purpose is refused');
    res = await call('/members/c-gold/consents', owner);
    assertEqualOrThrow(res.data.length, 2, 'history keeps both consent rows');
    await call('/members/c-gold/consents', owner, 'POST', {
      purpose: 'marketing_whatsapp',
      status: 'granted',
    });

    // Points adjustments need points mode, a reason, and a non-negative balance.
    res = await call('/members/c-gold/points-adjust', owner, 'POST', {
      points: 50,
      reason: 'gift',
    });
    assertEqualOrThrow(res.data.code, 'points_disabled', 'adjust refused in cashback mode');
    res = await call('/loyalty-mode', manager, 'PUT', { mode: 'points', confirm: true });
    assertEqualOrThrow(res.status, 403, 'a manager cannot switch loyalty mode');
    res = await call('/loyalty-mode', owner, 'PUT', { mode: 'points' });
    assertEqualOrThrow(res.data.code, 'confirmation_required', 'mode change needs confirmation');
    res = await call('/loyalty-mode', owner, 'PUT', { mode: 'points', confirm: true });
    assertEqualOrThrow(res.data.mode, 'points', 'owner switches to points');
    res = await call('/members/c-gold/points-adjust', owner, 'POST', { points: 50 });
    assertEqualOrThrow(res.data.code, 'reason_required', 'adjust needs a reason');
    res = await call('/members/c-gold/points-adjust', owner, 'POST', {
      points: 50,
      reason: 'gift',
    });
    assertEqualOrThrow(res.data.balance, 50, 'adjust credits points');
    res = await call('/members/c-gold/points-adjust', owner, 'POST', {
      points: -80,
      reason: 'fix',
    });
    assertEqualOrThrow(res.data.code, 'points_insufficient', 'balance cannot go below zero');
    res = await call('/members/c-gold/points-adjust', manager, 'POST', { points: 5, reason: 'x' });
    assertEqualOrThrow(res.status, 403, 'a manager cannot adjust points by default');

    // Timeline merges bills, points and consent.
    res = await call('/members/c-gold/timeline', manager);
    const kinds = new Set(res.data.map((event: any) => event.kind));
    for (const kind of ['bill', 'points', 'consent'])
      assertOrThrow(kinds.has(kind), `timeline includes ${kind}`);
    res = await call('/members/c-gold/timeline?limit=1', manager);
    assertEqualOrThrow(res.data.length, 1, 'timeline honours the page size');

    // Tiers.
    res = await call('/tiers', manager, 'PUT', {
      tiers: [
        { code: 'silver', name: 'Silver', min_qualifying_cents: 100, multiplier: 1 },
        { code: 'gold', name: 'Gold', min_qualifying_cents: 500_000, multiplier: 1.25 },
      ],
    });
    assertEqualOrThrow(res.data.code, 'tiers_invalid', 'first tier must start at zero');
    res = await call('/tiers', manager, 'PUT', {
      tiers: [
        { code: 'silver', name: 'Silver', min_qualifying_cents: 0, multiplier: 1 },
        { code: 'gold', name: 'Gold', min_qualifying_cents: 300_000, multiplier: 1.5 },
      ],
    });
    assertEqualOrThrow(res.status, 200, 'manager replaces the tier set');
    assertEqualOrThrow(res.data.length, 2, 'platinum is removed when unused');
    db.prepare("UPDATE customers SET tier_code = 'gold' WHERE id = 'c-gold'").run();
    res = await call('/tiers', manager, 'PUT', {
      tiers: [{ code: 'silver', name: 'Silver', min_qualifying_cents: 0, multiplier: 1 }],
    });
    assertEqualOrThrow(res.data.code, 'tier_in_use', 'a tier still held cannot be removed');

    // Segments.
    res = await call('/segments/preview', manager, 'POST', { rules: { lastVisitWithinDays: 30 } });
    assertEqualOrThrow(res.data.count, 1, 'recent visitors segment');
    assertEqualOrThrow(res.data.members[0].id, 'c-gold', 'recent visitor is the gold member');
    res = await call('/segments/preview', manager, 'POST', {
      rules: { lastVisitOlderThanDays: 90 },
    });
    assertEqualOrThrow(
      res.data.members[0]?.id,
      'c-lapsed',
      'lapsed segment finds the lapsed member',
    );
    res = await call('/segments/preview', manager, 'POST', {
      rules: { consentPurpose: 'marketing_whatsapp', birthdayMonth: 4 },
    });
    assertEqualOrThrow(res.data.count, 1, 'consent and birthday month combine');
    res = await call('/segments/preview', manager, 'POST', {
      rules: { consentPurpose: 'marketing_sms' },
    });
    assertEqualOrThrow(res.data.count, 0, 'withdrawn consent is excluded');
    res = await call('/segments/preview', manager, 'POST', { rules: { minVisits: 0 } });
    assertEqualOrThrow(res.data.code, 'rules_invalid', 'invalid rule is refused');
    res = await call('/segments', manager, 'POST', {
      name: 'Big spenders',
      rules: { minTotalSpent: 1000 },
    });
    assertEqualOrThrow(res.status, 200, 'segment is saved');
    const segmentId = res.data.id;
    res = await call(`/segments/${segmentId}/preview`, manager);
    assertEqualOrThrow(res.data.count, 1, 'saved segment previews');
    res = await call(`/segments/${segmentId}`, manager, 'PUT', {
      name: 'Bigger spenders',
      rules: { minTotalSpent: 5000 },
    });
    assertEqualOrThrow(res.data.name, 'Bigger spenders', 'segment is renamed');
    res = await call(`/segments/${segmentId}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.ok, true, 'segment is deleted');

    // Export and anonymize.
    res = await call('/members/c-gold/export', manager);
    assertEqualOrThrow(res.status, 403, 'a manager cannot export member data by default');
    res = await call('/members/c-gold/export', owner);
    assertEqualOrThrow(res.data.customer.phone, '0811111111', 'export carries personal data');
    assertEqualOrThrow(res.data.bills.length, 2, 'export carries bills');
    res = await call('/members/c-gold/anonymize', owner, 'POST', {});
    assertEqualOrThrow(res.data.code, 'confirmation_required', 'anonymize needs confirmation');
    res = await call('/members/c-gold/anonymize', owner, 'POST', { confirm: true });
    assertEqualOrThrow(res.data.ok, true, 'owner anonymizes the member');
    const anonymized = db.prepare("SELECT * FROM customers WHERE id = 'c-gold'").get();
    assertEqualOrThrow(anonymized.phone, null, 'phone is removed');
    assertEqualOrThrow(anonymized.birthday, null, 'birthday is removed');
    assertEqualOrThrow(anonymized.is_active, 0, 'anonymized member is inactive');
    assertEqualOrThrow(
      db.prepare("SELECT COUNT(*) AS n FROM bills WHERE customer_id = 'c-gold'").get().n,
      2,
      'bills stay linked',
    );
    assertEqualOrThrow(
      db.prepare("SELECT SUM(points) AS n FROM points_ledger WHERE customer_id = 'c-gold'").get().n,
      50,
      'points ledger stays intact',
    );
    res = await call('/members/c-gold', owner);
    assertOrThrow(
      res.data.consents.every((c: any) => c.status !== 'granted'),
      'anonymize withdraws every consent',
    );

    const actions = db
      .prepare('SELECT action FROM marketing_audit_log')
      .all()
      .map((row: any) => row.action);
    for (const action of [
      'flag.update',
      'consent.record',
      'loyalty_mode.change',
      'points.adjust',
      'tiers.replace',
      'segment.save',
      'segment.delete',
      'member.export',
      'member.anonymize',
    ])
      assertOrThrow(actions.includes(action), `audit records ${action}`);

    // Switching off hides the routes again.
    await call('/flags', owner, 'PUT', { center: false });
    res = await call('/tiers', owner);
    assertEqualOrThrow(res.status, 404, 'switching the center off hides member routes');
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing membership checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

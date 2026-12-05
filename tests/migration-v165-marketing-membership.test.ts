/**
 * Migration v165: marketing membership tables and switched-off flags. A fresh install gets them,
 * and an upgrade from v164 keeps every customer, points row, tier and loyalty setting.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v165-fresh-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => activeTestDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  buildIdealSchemaDb,
  getLatestSupportedSchemaVersion,
  closeDatabase,
} = require('../main/db');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const tables = (db: any): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row: any) => row.name);
const setting = (db: any, key: string) =>
  db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;

function assertMarketingSchema(db: any, label: string) {
  for (const table of ['customer_consents', 'marketing_segments', 'marketing_audit_log'])
    assertOrThrow(tables(db).includes(table), `${label}: ${table} exists`);
  assertEqualOrThrow(setting(db, 'marketing_center_enabled'), '0', `${label}: center flag off`);
  assertEqualOrThrow(setting(db, 'marketing_membership_enabled'), '0', `${label}: membership off`);
  assertEqualOrThrow(setting(db, 'marketing_send_mode'), 'dry_run', `${label}: send mode dry_run`);
}

function main() {
  console.log('Migration v165: marketing membership');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 165, 'v165 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertMarketingSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v165-upgrade-'));
  const legacyDb = buildIdealSchemaDb(164);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    164,
    'upgrade starts at v164',
  );
  assertOrThrow(!tables(legacyDb).includes('customer_consents'), 'v164 has no consent table');
  legacyDb
    .prepare(
      `INSERT INTO customers (id, name, phone, birthday, tier_code, qualifying_cents, is_active, created_at, updated_at)
       VALUES ('cust-keep', 'Somchai', '0812345678', '1990-04-13', 'gold', 600000, 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare(
      `INSERT INTO points_ledger (customer_id, kind, points, reason, created_at)
       VALUES ('cust-keep', 'adjust', 250, 'opening balance', '2026-01-02 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare(
      "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('loyalty_mode', 'points', '2026-01-01')",
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertMarketingSchema(db, 'upgrade');
  const customer = db.prepare("SELECT * FROM customers WHERE id = 'cust-keep'").get();
  assertEqualOrThrow(customer?.phone, '0812345678', 'the customer phone survives');
  assertEqualOrThrow(customer?.tier_code, 'gold', 'the customer tier survives');
  assertEqualOrThrow(customer?.qualifying_cents, 600000, 'tier qualification survives');
  const points = db
    .prepare("SELECT SUM(points) AS total FROM points_ledger WHERE customer_id = 'cust-keep'")
    .get();
  assertEqualOrThrow(points?.total, 250, 'the points balance survives');
  assertEqualOrThrow(setting(db, 'loyalty_mode'), 'points', 'the loyalty mode survives');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM member_tiers').get().n,
    3,
    'the tier set survives',
  );

  db.prepare(
    `INSERT INTO customer_consents (customer_id, purpose, status, source, created_at)
     VALUES ('cust-keep', 'marketing_sms', 'granted', 'pos', '2026-02-01 00:00:00')`,
  ).run();
  let blocked = false;
  try {
    db.prepare("UPDATE customer_consents SET status = 'withdrawn'").run();
  } catch {
    blocked = true;
  }
  assertOrThrow(blocked, 'consent rows cannot be rewritten');
  blocked = false;
  try {
    db.prepare('DELETE FROM customer_consents').run();
  } catch {
    blocked = true;
  }
  assertOrThrow(blocked, 'consent rows cannot be deleted');
  closeDatabase();
  console.log('  all migration v165 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

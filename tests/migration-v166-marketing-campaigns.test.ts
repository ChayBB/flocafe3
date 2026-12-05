/**
 * Migration v166: campaign tables and campaign settings, switched off. A fresh install gets them,
 * and an upgrade from v165 keeps customers, consent, segments and the membership flags.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v166-fresh-'));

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

function assertCampaignSchema(db: any, label: string) {
  for (const table of ['marketing_campaigns', 'marketing_campaign_recipients'])
    assertOrThrow(tables(db).includes(table), `${label}: ${table} exists`);
  assertEqualOrThrow(setting(db, 'marketing_campaigns_enabled'), '0', `${label}: campaigns off`);
  assertEqualOrThrow(setting(db, 'marketing_frequency_cap_days'), '7', `${label}: cap 7 days`);
  assertEqualOrThrow(setting(db, 'marketing_quiet_hours_start'), '21:00', `${label}: quiet start`);
  assertEqualOrThrow(setting(db, 'marketing_quiet_hours_end'), '09:00', `${label}: quiet end`);
}

function main() {
  console.log('Migration v166: marketing campaigns');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 166, 'v166 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertCampaignSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v166-upgrade-'));
  const legacyDb = buildIdealSchemaDb(165);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    165,
    'upgrade starts at v165',
  );
  assertOrThrow(!tables(legacyDb).includes('marketing_campaigns'), 'v165 has no campaign table');
  legacyDb
    .prepare(
      `INSERT INTO customers (id, name, phone, is_active, created_at, updated_at)
       VALUES ('cust-keep', 'Somchai', '+66812345678', 1, '2026-01-01 00:00:00', '2026-01-01 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare(
      `INSERT INTO customer_consents (customer_id, purpose, status, source, created_at)
       VALUES ('cust-keep', 'marketing_sms', 'granted', 'pos', '2026-01-02 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare(
      `INSERT INTO marketing_segments (id, name, rules_json, created_at, updated_at)
       VALUES ('seg-keep', 'Regulars', '{"minVisits":3}', '2026-01-03 00:00:00', '2026-01-03 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare("UPDATE settings SET value = '1' WHERE key = 'marketing_membership_enabled'")
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertCampaignSchema(db, 'upgrade');
  assertEqualOrThrow(
    db.prepare("SELECT phone FROM customers WHERE id = 'cust-keep'").get()?.phone,
    '+66812345678',
    'the customer survives',
  );
  assertEqualOrThrow(
    db.prepare("SELECT status FROM customer_consents WHERE customer_id = 'cust-keep'").get()
      ?.status,
    'granted',
    'consent survives',
  );
  assertEqualOrThrow(
    db.prepare("SELECT rules_json FROM marketing_segments WHERE id = 'seg-keep'").get()?.rules_json,
    '{"minVisits":3}',
    'the segment survives',
  );
  assertEqualOrThrow(setting(db, 'marketing_membership_enabled'), '1', 'membership flag survives');
  closeDatabase();
  console.log('  all migration v166 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

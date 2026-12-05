/**
 * Migration v169: the automation rule and run tables and the automation flag, switched off. A
 * fresh install gets them, and an upgrade from v168 keeps calendar events and the calendar flag.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v169-fresh-'));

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

function assertAutomationSchema(db: any, label: string) {
  for (const table of ['marketing_automation_rules', 'marketing_automation_runs'])
    assertOrThrow(tables(db).includes(table), `${label}: ${table} exists`);
  assertEqualOrThrow(setting(db, 'marketing_automation_enabled'), '0', `${label}: automation off`);
  db.prepare(
    `INSERT INTO marketing_automation_rules (id, name, trigger, created_at, updated_at)
     VALUES ('r1', 'Birthday', 'birthday', '2027-01-01 00:00:00', '2027-01-01 00:00:00')`,
  ).run();
  const run = db.prepare(
    `INSERT INTO marketing_automation_runs (rule_id, customer_id, period_key, status, created_at, updated_at)
     VALUES ('r1', 'c1', '2027', 'dry_run', '2027-01-01 00:00:00', '2027-01-01 00:00:00')`,
  );
  run.run();
  let duplicate = false;
  try {
    run.run();
  } catch {
    duplicate = true;
  }
  assertOrThrow(duplicate, `${label}: one run per rule, customer, and period`);
  db.prepare("DELETE FROM marketing_automation_rules WHERE id = 'r1'").run();
}

function main() {
  console.log('Migration v169: marketing automation');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 169, 'v169 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertAutomationSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v169-upgrade-'));
  const legacyDb = buildIdealSchemaDb(168);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    168,
    'upgrade starts at v168',
  );
  assertOrThrow(
    !tables(legacyDb).includes('marketing_automation_rules'),
    'v168 has no automation table',
  );
  legacyDb
    .prepare(
      `INSERT INTO marketing_calendar_events
         (id, name_th, name_en, rule, date, duration_days, category, source, active, created_at, updated_at)
       VALUES ('ev-keep', 'งานร้าน', 'Shop fair', 'dated', '2027-03-12', 1, 'custom', 'owner', 1,
               '2027-01-01 00:00:00', '2027-01-01 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare("UPDATE settings SET value = '1' WHERE key = 'marketing_calendar_enabled'")
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertAutomationSchema(db, 'upgrade');
  assertEqualOrThrow(
    db.prepare("SELECT name_en FROM marketing_calendar_events WHERE id = 'ev-keep'").get()?.name_en,
    'Shop fair',
    'the owner calendar event survives',
  );
  assertEqualOrThrow(setting(db, 'marketing_calendar_enabled'), '1', 'calendar flag survives');
  closeDatabase();
  console.log('  all migration v169 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

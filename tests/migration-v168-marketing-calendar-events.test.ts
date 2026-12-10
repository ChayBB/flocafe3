/**
 * Migration v168: the festival calendar table, its bundled festivals and its flag, switched off. A
 * fresh install gets them, and an upgrade from v167 keeps Facebook posts and the Facebook flag.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v168-fresh-'));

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

function assertCalendarSchema(db: any, label: string) {
  assertOrThrow(
    tables(db).includes('marketing_calendar_events'),
    `${label}: calendar table exists`,
  );
  assertEqualOrThrow(setting(db, 'marketing_calendar_enabled'), '0', `${label}: calendar off`);
  const counts = db
    .prepare(
      `SELECT rule, COUNT(*) AS n FROM marketing_calendar_events WHERE source = 'bundled'
       GROUP BY rule ORDER BY rule`,
    )
    .all()
    .map((row: any) => `${row.rule}:${row.n}`)
    .join(',');
  assertEqualOrThrow(
    counts,
    'fixed:19,lunar:7,nth_weekday:1',
    `${label}: bundled festivals seeded`,
  );
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) AS n FROM marketing_calendar_events WHERE rule = 'dated'").get().n,
    0,
    `${label}: no lunar date is bundled`,
  );
  assertEqualOrThrow(
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM marketing_calendar_events WHERE name_th = '' OR name_en = ''",
      )
      .get().n,
    0,
    `${label}: every festival has Thai and English names`,
  );
}

function main() {
  console.log('Migration v168: marketing festival calendar');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 168, 'v168 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertCalendarSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v168-upgrade-'));
  const legacyDb = buildIdealSchemaDb(167);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    167,
    'upgrade starts at v167',
  );
  assertOrThrow(
    !tables(legacyDb).includes('marketing_calendar_events'),
    'v167 has no calendar table',
  );
  legacyDb
    .prepare(
      `INSERT INTO marketing_social_posts (id, message, status, created_at, updated_at)
       VALUES ('post-keep', 'Rainy day', 'draft', '2026-01-04 00:00:00', '2026-01-04 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare("UPDATE settings SET value = '1' WHERE key = 'marketing_facebook_enabled'")
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertCalendarSchema(db, 'upgrade');
  assertEqualOrThrow(
    db.prepare("SELECT message FROM marketing_social_posts WHERE id = 'post-keep'").get()?.message,
    'Rainy day',
    'the Facebook post survives',
  );
  assertEqualOrThrow(setting(db, 'marketing_facebook_enabled'), '1', 'Facebook flag survives');
  closeDatabase();
  console.log('  all migration v168 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

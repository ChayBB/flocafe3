/**
 * Migration v167: the Facebook post table and its flag, switched off. A fresh install gets them,
 * and an upgrade from v166 keeps campaigns, segments and the campaign flag.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v167-fresh-'));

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

function assertSocialSchema(db: any, label: string) {
  assertOrThrow(tables(db).includes('marketing_social_posts'), `${label}: post table exists`);
  assertEqualOrThrow(setting(db, 'marketing_facebook_enabled'), '0', `${label}: facebook off`);
}

function main() {
  console.log('Migration v167: marketing Facebook posts');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 167, 'v167 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertSocialSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v167-upgrade-'));
  const legacyDb = buildIdealSchemaDb(166);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    166,
    'upgrade starts at v166',
  );
  assertOrThrow(!tables(legacyDb).includes('marketing_social_posts'), 'v166 has no post table');
  legacyDb
    .prepare(
      `INSERT INTO marketing_segments (id, name, rules_json, created_at, updated_at)
       VALUES ('seg-keep', 'Regulars', '{}', '2026-01-03 00:00:00', '2026-01-03 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare(
      `INSERT INTO marketing_campaigns (id, name, segment_id, message, status, created_at, updated_at)
       VALUES ('camp-keep', 'Rainy', 'seg-keep', 'Hi', 'draft', '2026-01-04 00:00:00', '2026-01-04 00:00:00')`,
    )
    .run();
  legacyDb
    .prepare("UPDATE settings SET value = '1' WHERE key = 'marketing_campaigns_enabled'")
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertSocialSchema(db, 'upgrade');
  assertEqualOrThrow(
    db.prepare("SELECT message FROM marketing_campaigns WHERE id = 'camp-keep'").get()?.message,
    'Hi',
    'the campaign survives',
  );
  assertEqualOrThrow(
    db.prepare("SELECT name FROM marketing_segments WHERE id = 'seg-keep'").get()?.name,
    'Regulars',
    'the segment survives',
  );
  assertEqualOrThrow(setting(db, 'marketing_campaigns_enabled'), '1', 'campaign flag survives');
  closeDatabase();
  console.log('  all migration v167 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

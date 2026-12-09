/**
 * Migration v170: trusted_devices remembers staff devices allowed to see the PIN picker. A fresh
 * install gets the empty table, and an upgrade from v169 keeps existing staff and adds it empty.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v170-fresh-'));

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

function main() {
  console.log('Migration v170: trusted devices');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 170, 'v170 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertOrThrow(tables(db).includes('trusted_devices'), 'fresh: trusted_devices exists');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v170-upgrade-'));
  const legacyDb = buildIdealSchemaDb(169);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    169,
    'upgrade starts at v169',
  );
  assertOrThrow(!tables(legacyDb).includes('trusted_devices'), 'v169 has no trusted_devices');
  legacyDb
    .prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES ('keep-owner', 'Owner', 'owner@test.local', 'x', 'owner', 1, '2026-01-01', '2026-01-01')`,
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  assertEqualOrThrow(
    db.prepare("SELECT name FROM users WHERE id = 'keep-owner'").get()?.name,
    'Owner',
    'existing staff survive',
  );
  assertEqualOrThrow(
    db.prepare('SELECT count(*) AS n FROM trusted_devices').get().n,
    0,
    'no device is trusted after the upgrade',
  );
  let rejected = false;
  try {
    db.prepare(
      "INSERT INTO trusted_devices (id, token_hash, paired_via) VALUES ('d', 'h', 'other')",
    ).run();
  } catch {
    rejected = true;
  }
  assertOrThrow(rejected, 'paired_via accepts only password or code');
  closeDatabase();
  console.log('  all migration v170 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

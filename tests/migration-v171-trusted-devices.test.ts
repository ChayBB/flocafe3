/**
 * Migration v171: trusted_devices remembers staff devices allowed to see the PIN picker. A fresh
 * install gets the empty table, and an upgrade from v170 keeps existing staff and adds it empty.
 * A database a development build took to 170 with trusted_devices instead of the order-access
 * audit gains the audit at 171 and keeps its paired devices.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v171-fresh-'));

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
  console.log('Migration v171: trusted devices');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 171, 'v171 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertOrThrow(tables(db).includes('trusted_devices'), 'fresh: trusted_devices exists');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v171-upgrade-'));
  const legacyDb = buildIdealSchemaDb(170);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    170,
    'upgrade starts at v170',
  );
  assertOrThrow(!tables(legacyDb).includes('trusted_devices'), 'v170 has no trusted_devices');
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

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v171-draft-'));
  const draftDb = buildIdealSchemaDb(170);
  draftDb.exec(`
    DROP TABLE order_access_audit;
    CREATE TABLE trusted_devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      paired_by TEXT,
      paired_via TEXT NOT NULL CHECK (paired_via IN ('password', 'code')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT
    );
    INSERT INTO trusted_devices (id, token_hash, paired_via) VALUES ('kept', 'hash-kept', 'code');
  `);
  assertOrThrow(!tables(draftDb).includes('order_access_audit'), 'draft v170 has no audit table');
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), draftDb.serialize());
  draftDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'the draft database reaches the latest schema');
  assertOrThrow(tables(db).includes('order_access_audit'), 'draft upgrade gains the audit table');
  assertEqualOrThrow(
    db.prepare("SELECT token_hash FROM trusted_devices WHERE id = 'kept'").get()?.token_hash,
    'hash-kept',
    'a device paired before the upgrade stays paired',
  );
  db.prepare(
    "INSERT INTO order_access_audit (action, created_at) VALUES ('state_changed', '2026-12-09')",
  ).run();
  assertEqualOrThrow(
    db.prepare('SELECT count(*) AS n FROM order_access_audit').get().n,
    1,
    'the audit table takes rows',
  );
  closeDatabase();
  console.log('  all migration v171 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

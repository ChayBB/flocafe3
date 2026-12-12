/**
 * Migration v173: two builds shipped different v170/v171 steps. A database from either numbering
 * ends with order_access_audit, trusted_devices and product_categories, keeping its rows.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v173-fresh-'));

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

const SPLIT_TABLES = ['order_access_audit', 'trusted_devices', 'product_categories'];

const tables = (db: any): string[] =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row: any) => row.name);

function upgrade(label: string, legacyDb: any, check: (db: any) => void) {
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), `flo-migration-v173-${label}-`));
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(
    getCurrentSchemaVersion(),
    getLatestSupportedSchemaVersion(),
    `${label}: reaches the latest schema`,
  );
  for (const name of SPLIT_TABLES) {
    assertOrThrow(tables(db).includes(name), `${label}: ${name} exists`);
  }
  check(db);
  closeDatabase();
}

function main() {
  console.log('Migration v173: reconcile the v170 split');
  assertOrThrow(getLatestSupportedSchemaVersion() >= 173, 'v173 is a supported schema');

  initDatabase();
  for (const name of SPLIT_TABLES) {
    assertOrThrow(tables(getDatabase()).includes(name), `fresh: ${name} exists`);
  }
  closeDatabase();

  // Released build: v170 is the order access audit, with one audit row.
  const released = buildIdealSchemaDb(170);
  assertOrThrow(!tables(released).includes('trusted_devices'), 'released v170 lacks trusted_devices');
  released.exec(`
    INSERT INTO order_access_audit (action, from_state, to_state, created_at)
      VALUES ('state_changed', 'OPEN', 'PAUSED', '2026-12-10T00:00:00.000Z');
  `);
  upgrade('released', released, (db) => {
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS n FROM order_access_audit').get().n,
      1,
      'released: the audit row survives',
    );
  });

  // Branch build: v170 trusted_devices and v171 product_categories, no audit table.
  const branch = buildIdealSchemaDb(169);
  branch.exec(`
    CREATE TABLE trusted_devices (
      id TEXT PRIMARY KEY,
      token_hash TEXT UNIQUE NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      paired_by TEXT,
      paired_via TEXT NOT NULL CHECK (paired_via IN ('password', 'code')),
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      last_seen_at TEXT
    );
    CREATE TABLE product_categories (
      product_id TEXT NOT NULL,
      category_id TEXT NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (product_id, category_id),
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
      FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
    );
    INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
      VALUES ('cat-a', 'Rice', 1, 1, '2026-01-01', '2026-01-01'),
             ('cat-b', 'Fried', 2, 1, '2026-01-01', '2026-01-01');
    INSERT INTO products (id, category_id, name, price, is_active, created_at, updated_at)
      VALUES ('keep-product', 'cat-a', 'Fried rice', 60, 1, '2026-01-01', '2026-01-01');
    INSERT INTO product_categories (product_id, category_id) VALUES ('keep-product', 'cat-b');
    INSERT INTO trusted_devices (id, token_hash, paired_via) VALUES ('keep-device', 'hash', 'code');
  `);
  branch.pragma('user_version = 171');
  assertOrThrow(!tables(branch).includes('order_access_audit'), 'branch v171 lacks the audit table');
  upgrade('branch', branch, (db) => {
    assertEqualOrThrow(
      db.prepare("SELECT category_id FROM product_categories WHERE product_id = 'keep-product'").get()
        ?.category_id,
      'cat-b',
      'branch: the extra category survives',
    );
    assertEqualOrThrow(
      db.prepare("SELECT paired_via FROM trusted_devices WHERE id = 'keep-device'").get()?.paired_via,
      'code',
      'branch: the trusted device survives',
    );
  });
  console.log('  all migration v173 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

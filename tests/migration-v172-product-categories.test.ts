/**
 * Migration v172: product_categories holds extra menu placements. A fresh install gets the empty
 * table, and an upgrade from v171 keeps every product and its main category untouched.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v172-fresh-'));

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
  console.log('Migration v172: product extra categories');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 172, 'v172 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertOrThrow(tables(db).includes('product_categories'), 'fresh: product_categories exists');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v172-upgrade-'));
  const legacyDb = buildIdealSchemaDb(171);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    171,
    'upgrade starts at v171',
  );
  assertOrThrow(!tables(legacyDb).includes('product_categories'), 'v171 has no link table');
  legacyDb.exec(`
    INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
      VALUES ('cat-a', 'Rice', 1, 1, '2026-01-01', '2026-01-01'),
             ('cat-b', 'Fried', 2, 1, '2026-01-01', '2026-01-01');
    INSERT INTO products (id, category_id, name, price, is_active, created_at, updated_at)
      VALUES ('keep-product', 'cat-a', 'Fried rice', 60, 1, '2026-01-01', '2026-01-01');
  `);
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  const kept = db.prepare("SELECT name, category_id FROM products WHERE id = 'keep-product'").get();
  assertEqualOrThrow(kept?.name, 'Fried rice', 'existing products survive');
  assertEqualOrThrow(kept?.category_id, 'cat-a', 'the main category is not rewritten');
  assertEqualOrThrow(
    db.prepare('SELECT count(*) AS n FROM product_categories').get().n,
    0,
    'no extra placement exists after the upgrade',
  );

  db.prepare(
    "INSERT INTO product_categories (product_id, category_id) VALUES ('keep-product', 'cat-b')",
  ).run();
  let duplicateRejected = false;
  try {
    db.prepare(
      "INSERT INTO product_categories (product_id, category_id) VALUES ('keep-product', 'cat-b')",
    ).run();
  } catch {
    duplicateRejected = true;
  }
  assertOrThrow(duplicateRejected, 'a placement is stored once per product and category');
  db.prepare("DELETE FROM categories WHERE id = 'cat-b'").run();
  assertEqualOrThrow(
    db.prepare('SELECT count(*) AS n FROM product_categories').get().n,
    0,
    'removing a category removes its placements',
  );
  closeDatabase();
  console.log('  all migration v172 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

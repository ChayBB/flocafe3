/**
 * Every database history around the v170 split reaches the same v173 schema as a fresh install,
 * keeps its rows, survives a second start, and rolls back cleanly when a step fails.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-v170-matrix-fresh-'));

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

const SPLIT = ['order_access_audit', 'trusted_devices', 'product_categories'];
const AUDIT_SQL = `
  CREATE TABLE order_access_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL CHECK (action IN ('state_changed', 'settings_changed')),
    from_state TEXT, to_state TEXT, details_json TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX idx_order_access_audit_created ON order_access_audit(created_at);`;
const TRUSTED_SQL = `
  CREATE TABLE trusted_devices (
    id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, label TEXT NOT NULL DEFAULT '',
    paired_by TEXT, paired_via TEXT NOT NULL CHECK (paired_via IN ('password', 'code')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at TEXT
  );`;
const CATEGORIES_SQL = `
  CREATE TABLE product_categories (
    product_id TEXT NOT NULL, category_id TEXT NOT NULL, sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY (product_id, category_id),
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
  );
  CREATE INDEX idx_product_categories_category ON product_categories(category_id);`;
const SEED = `
  INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
    VALUES ('keep-owner', 'Owner', 'owner@test.local', 'x', 'owner', 1, '2026-01-01', '2026-01-01');
  INSERT INTO categories (id, name, sort_order, is_active, created_at, updated_at)
    VALUES ('cat-a', 'Rice', 1, 1, '2026-01-01', '2026-01-01'),
           ('cat-b', 'Fried', 2, 1, '2026-01-01', '2026-01-01');
  INSERT INTO products (id, category_id, name, price, is_active, created_at, updated_at)
    VALUES ('keep-product', 'cat-a', 'Fried rice', 60, 1, '2026-01-01', '2026-01-01');`;

/** Columns, indexes and foreign keys of the split tables, in a comparable form. */
function shape(db: any) {
  return SPLIT.map((table) => ({
    table,
    columns: db
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((c: any) => `${c.name}:${c.type}:${c.notnull}:${c.dflt_value}:${c.pk}`),
    indexes: db
      .prepare(`PRAGMA index_list(${table})`)
      .all()
      .map((i: any) => `${i.name}:${i.unique}`)
      .sort(),
    foreignKeys: db
      .prepare(`PRAGMA foreign_key_list(${table})`)
      .all()
      .map((f: any) => `${f.from}->${f.table}.${f.to}:${f.on_delete}`)
      .sort(),
  }));
}

function start(label: string, legacyDb: any | null) {
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), `flo-v170-matrix-${label}-`));
  if (legacyDb) {
    fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
    legacyDb.close();
  }
  initDatabase();
  return getDatabase();
}

function history(base: number, ddl: string, version: number) {
  const db = buildIdealSchemaDb(base);
  db.exec(SEED + ddl);
  db.pragma(`user_version = ${version}`);
  return db;
}

function main() {
  console.log('v170 split upgrade matrix');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 173, 'v173 is supported');

  let db = start('fresh', null);
  const ideal = JSON.stringify(shape(db));
  closeDatabase();

  const paths: [string, () => any][] = [
    ['3.14.15 at v169', () => history(169, '', 169)],
    ['3.14.16 at v170', () => buildIdealSchemaDb(170)],
    ['release v171', () => buildIdealSchemaDb(171)],
    ['dev v170 trusted only', () => history(169, TRUSTED_SQL, 170)],
    ['dev v171 trusted and categories', () => history(169, TRUSTED_SQL + CATEGORIES_SQL, 171)],
    ['unified v173', () => buildIdealSchemaDb(173)],
  ];
  for (const [label, build] of paths) {
    const legacy = build();
    const seeded = legacy.prepare("SELECT 1 FROM products WHERE id = 'keep-product'").get();
    db = start(label.replace(/\W+/g, '-'), legacy);
    assertEqualOrThrow(getCurrentSchemaVersion(), latest, `${label}: reaches v${latest}`);
    assertEqualOrThrow(JSON.stringify(shape(db)), ideal, `${label}: same tables as a fresh install`);
    if (seeded) {
      assertEqualOrThrow(
        db.prepare("SELECT name FROM products WHERE id = 'keep-product'").get()?.name,
        'Fried rice',
        `${label}: products survive`,
      );
    }
    closeDatabase();
    initDatabase();
    assertEqualOrThrow(getCurrentSchemaVersion(), latest, `${label}: a second start is a no-op`);
    closeDatabase();
  }

  // A step that fails rolls back: the version, the tables and the rows stay as they were.
  const blocked = history(169, TRUSTED_SQL, 171);
  blocked.exec(`
    ${AUDIT_SQL}
    CREATE TABLE idx_product_categories_category (x INTEGER);
    INSERT INTO trusted_devices (id, token_hash, paired_via) VALUES ('keep-device', 'h', 'code');
  `);
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-v170-matrix-rollback-'));
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), blocked.serialize());
  blocked.close();
  let failed = false;
  try {
    initDatabase();
  } catch {
    failed = true;
  }
  try {
    closeDatabase();
  } catch {
    // Nothing was opened.
  }
  assertOrThrow(failed, 'rollback: the blocked migration stops the start');
  const Database = require('better-sqlite3');
  const after = new Database(path.join(activeTestDir, 'flo.db'), { readonly: true });
  assertEqualOrThrow(after.pragma('user_version', { simple: true }), 171, 'rollback: version unchanged');
  assertOrThrow(
    !after.prepare("SELECT 1 FROM sqlite_master WHERE name = 'product_categories'").get(),
    'rollback: the half-made table is gone',
  );
  assertEqualOrThrow(
    after.prepare("SELECT paired_via FROM trusted_devices WHERE id = 'keep-device'").get()
      ?.paired_via,
    'code',
    'rollback: existing rows are kept',
  );
  const backups = fs.existsSync(path.join(activeTestDir, 'backups'))
    ? fs.readdirSync(path.join(activeTestDir, 'backups'))
    : [];
  assertOrThrow(
    backups.some((name: string) => name.includes('pre-v171-to-v173')),
    'rollback: a pre-migration backup was written first',
  );
  after.close();
  console.log('  all v170 split matrix checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

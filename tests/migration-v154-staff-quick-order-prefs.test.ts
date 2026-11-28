/**
 * Migration v154: staff_quick_order_prefs holds each staff member's Quick Order pins and panel
 * state. A fresh install gets the table, and an upgrade from v153 keeps existing data.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v154-fresh-'));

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

const columns = (db: any, table: string): string[] =>
  db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((column: any) => column.name);

function checkSchema(db: any, label: string) {
  const prefColumns = columns(db, 'staff_quick_order_prefs');
  for (const column of ['user_id', 'panel_state', 'last_tab', 'pins_json', 'updated_at']) {
    assertOrThrow(prefColumns.includes(column), `${label}: staff_quick_order_prefs has ${column}`);
  }
}

function main() {
  console.log('Migration v154: staff quick order prefs');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 154, 'v154 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  checkSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v154-upgrade-'));
  const legacyDb = buildIdealSchemaDb(153);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    153,
    'upgrade starts at v153',
  );
  assertEqualOrThrow(
    columns(legacyDb, 'staff_quick_order_prefs').length,
    0,
    'v153 has no staff_quick_order_prefs',
  );
  legacyDb
    .prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES ('srv-keep', 'Keep', 'keep@test.local', 'x', 'server', 1, '2026-01-01', '2026-01-01')`,
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  checkSchema(db, 'upgrade');
  assertEqualOrThrow(
    db.prepare("SELECT name FROM users WHERE id = 'srv-keep'").get()?.name,
    'Keep',
    'existing staff survive the upgrade',
  );
  db.prepare(
    `INSERT INTO staff_quick_order_prefs (user_id, panel_state, last_tab, pins_json, updated_at)
     VALUES ('srv-keep', 'pinned', 'recent', '["p-1"]', '2026-01-01')`,
  ).run();
  let rejected = false;
  try {
    db.prepare(
      `INSERT INTO staff_quick_order_prefs (user_id, panel_state, updated_at)
       VALUES ('srv-keep-2', 'floating', '2026-01-01')`,
    ).run();
  } catch {
    rejected = true;
  }
  assertOrThrow(rejected, 'an unknown panel state is refused');
  closeDatabase();
  console.log('  all migration v154 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

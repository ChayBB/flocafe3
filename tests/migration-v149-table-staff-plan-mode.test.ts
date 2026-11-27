/**
 * Migration v149: each staff plan can store the assignment mode it switches to. A fresh install
 * gets the columns, and an upgrade from v148 keeps existing plans with no mode (legacy apply).
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v149-fresh-'));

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
  const planColumns = columns(db, 'table_staff_plans');
  assertOrThrow(planColumns.includes('assignment_mode'), `${label}: plans have assignment_mode`);
  assertOrThrow(planColumns.includes('shuffle_days'), `${label}: plans have shuffle_days`);
}

function main() {
  console.log('Migration v149: staff plan assignment mode');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 149, 'v149 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  checkSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v149-upgrade-'));
  const legacyDb = buildIdealSchemaDb(148);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    148,
    'upgrade starts at v148',
  );
  assertOrThrow(
    !columns(legacyDb, 'table_staff_plans').includes('assignment_mode'),
    'v148 plans have no assignment_mode',
  );
  legacyDb
    .prepare(
      `INSERT INTO table_staff_plans (id, letter, name, staff_min, staff_max, auto_assign)
       VALUES ('plan-keep', 'A', 'Keep', 2, 3, 0)`,
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  checkSchema(db, 'upgrade');
  const kept = db
    .prepare(
      "SELECT name, staff_max, assignment_mode, shuffle_days FROM table_staff_plans WHERE id = 'plan-keep'",
    )
    .get();
  assertEqualOrThrow(kept?.name, 'Keep', 'existing plans survive the upgrade');
  assertEqualOrThrow(kept?.staff_max, 3, 'existing plan staff counts survive');
  assertEqualOrThrow(kept?.assignment_mode, null, 'existing plans start with no mode');
  assertEqualOrThrow(kept?.shuffle_days, null, 'existing plans start with no shuffle days');
  closeDatabase();
  console.log('  all migration v149 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

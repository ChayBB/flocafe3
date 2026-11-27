/**
 * Migration v150: kitchen stations gain all_categories and prints_bills. A fresh install gets the
 * columns, and an upgrade from v149 keeps existing stations taking all categories without bills.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v150-fresh-'));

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
  const stationColumns = columns(db, 'kitchen_stations');
  assertOrThrow(
    stationColumns.includes('all_categories'),
    `${label}: stations have all_categories`,
  );
  assertOrThrow(stationColumns.includes('prints_bills'), `${label}: stations have prints_bills`);
}

function main() {
  console.log('Migration v150: kitchen station all categories and bills');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 150, 'v150 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  checkSchema(db, 'fresh');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v150-upgrade-'));
  const legacyDb = buildIdealSchemaDb(149);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    149,
    'upgrade starts at v149',
  );
  assertOrThrow(
    !columns(legacyDb, 'kitchen_stations').includes('prints_bills'),
    'v149 stations have no prints_bills',
  );
  legacyDb
    .prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids) VALUES ('stn-keep', 'Keep', NULL)`,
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
      "SELECT name, all_categories, prints_bills FROM kitchen_stations WHERE id = 'stn-keep'",
    )
    .get();
  assertEqualOrThrow(kept?.name, 'Keep', 'existing stations survive the upgrade');
  assertEqualOrThrow(kept?.all_categories, 1, 'existing stations keep taking all categories');
  assertEqualOrThrow(kept?.prints_bills, 0, 'existing stations do not print bills');
  closeDatabase();
  console.log('  all migration v150 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

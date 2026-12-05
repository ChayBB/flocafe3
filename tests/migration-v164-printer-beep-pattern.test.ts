/**
 * Migration v164: printers.beep_pattern holds an optional kitchen buzzer rhythm. A fresh install
 * gets the column, and an upgrade from v163 keeps every printer, its address, and its 1- or 2-beep
 * setting, with no rhythm chosen.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v164-fresh-'));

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

function main() {
  console.log('Migration v164: printer beep pattern');
  const latest = getLatestSupportedSchemaVersion();
  assertOrThrow(latest >= 164, 'v164 is a supported schema');

  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database reaches the latest schema');
  assertOrThrow(columns(db, 'printers').includes('beep_pattern'), 'fresh: printers.beep_pattern');
  closeDatabase();

  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v164-upgrade-'));
  const legacyDb = buildIdealSchemaDb(163);
  assertEqualOrThrow(
    legacyDb.pragma('user_version', { simple: true }),
    163,
    'upgrade starts at v163',
  );
  assertOrThrow(
    !columns(legacyDb, 'printers').includes('beep_pattern'),
    'v163 has no beep_pattern',
  );
  legacyDb
    .prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port, paper_width, is_default, beep_before_print, beep_count, created_at, updated_at)
       VALUES ('kitchen-keep', 'Kitchen', 'network', '192.168.123.190', 9600, 'cols-48', 1, 'buzzer', 2, '2026-01-01', '2026-01-01')`,
    )
    .run();
  fs.writeFileSync(path.join(activeTestDir, 'flo.db'), legacyDb.serialize());
  legacyDb.close();

  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches the latest schema');
  const printer = db.prepare("SELECT * FROM printers WHERE id = 'kitchen-keep'").get();
  assertEqualOrThrow(printer?.ip_address, '192.168.123.190', 'the printer address survives');
  assertEqualOrThrow(printer?.port, 9600, 'the printer port survives');
  assertEqualOrThrow(printer?.beep_before_print, 'buzzer', 'the beep output survives');
  assertEqualOrThrow(printer?.beep_count, 2, 'the 2-beep setting survives');
  assertEqualOrThrow(
    printer?.beep_pattern,
    null,
    'no rhythm is switched on for an existing printer',
  );
  closeDatabase();
  console.log('  all migration v164 checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}

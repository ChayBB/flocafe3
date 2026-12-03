/**
 * Printer kitchen ticket layout migration: printers keep the shop-wide layout they printed with.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-printer-kot-layout-'));

Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const assert = require('node:assert/strict');
const { initDatabase, getDatabase, closeDatabase, MIGRATIONS } = require('../main/db');

function main() {
  initDatabase();
  const db = getDatabase();
  const migration = MIGRATIONS.find((m: any) => m.name === 'add_printer_kot_print_layout');
  assert.ok(migration, 'the printer layout migration is registered');

  db.prepare(
    `INSERT INTO printers (name, connection_type, ip_address, port) VALUES ('Kitchen', 'network', '127.0.0.1', 9100)`,
  ).run();
  assert.equal(
    db.prepare('SELECT kot_print_layout FROM printers').get().kot_print_layout,
    'combined',
    'fresh databases default a printer to combined tickets',
  );
  assert.throws(
    () => db.prepare(`UPDATE printers SET kot_print_layout = 'stacked'`).run(),
    'the column rejects an unknown layout',
  );

  for (const [shopWide, expected] of [
    [undefined, 'combined'],
    ['combined', 'combined'],
    ['separate', 'separate'],
    ['both', 'both'],
  ]) {
    db.exec('ALTER TABLE printers DROP COLUMN kot_print_layout');
    db.prepare(`DELETE FROM settings WHERE key = 'kot_print_layout'`).run();
    if (shopWide) {
      db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES ('kot_print_layout', ?, datetime('now'))`,
      ).run(shopWide);
    }
    migration.up();
    assert.equal(
      db.prepare('SELECT kot_print_layout FROM printers').get().kot_print_layout,
      expected,
      `a shop-wide ${shopWide ?? 'unset'} layout upgrades printers to ${expected}`,
    );
    assert.equal(
      db.prepare('SELECT name FROM printers').get().name,
      'Kitchen',
      'existing printers survive the upgrade',
    );
  }
  const roles = MIGRATIONS.find((m: any) => m.name === 'add_printer_roles');
  assert.ok(roles, 'the printer roles migration is registered');
  db.exec('ALTER TABLE printers DROP COLUMN prints_kot');
  db.exec('ALTER TABLE printers DROP COLUMN prints_bill');
  roles.up();
  roles.up();
  assert.deepEqual(
    { ...db.prepare('SELECT name, prints_kot, prints_bill FROM printers').get() },
    { name: 'Kitchen', prints_kot: 1, prints_bill: 1 },
    'existing printers keep both roles after the upgrade, and the migration reruns safely',
  );
  assert.throws(
    () => db.prepare('UPDATE printers SET prints_kot = 2').run(),
    'the role column rejects values other than 0 and 1',
  );
  const kdsMove = MIGRATIONS.find((m: any) => m.name === 'move_kds_only_to_printer');
  assert.ok(kdsMove, 'the KDS-only move migration is registered');
  db.exec('ALTER TABLE printers DROP COLUMN kot_kds_only');
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, kds_only, is_active) VALUES ('stn-old-kds', 'Old KDS', 1, 1)`,
  ).run();
  kdsMove.up();
  kdsMove.up();
  assert.equal(
    db.prepare('SELECT kot_kds_only FROM printers').get().kot_kds_only,
    0,
    'existing printers keep printing kitchen tickets after the KDS-only move',
  );
  assert.equal(
    db.prepare("SELECT kds_only FROM kitchen_stations WHERE id = 'stn-old-kds'").get().kds_only,
    0,
    'station KDS-only flags are cleared once the setting moves to the printer',
  );
  console.log('✅ Printer kitchen ticket layout migration tests passed');
}

try {
  main();
  closeDatabase();
  Module._load = originalLoad;
  fs.rmSync(testDir, { recursive: true, force: true });
} catch (error) {
  try {
    closeDatabase();
  } catch {}
  Module._load = originalLoad;
  fs.rmSync(testDir, { recursive: true, force: true });
  console.error(error);
  process.exit(1);
}

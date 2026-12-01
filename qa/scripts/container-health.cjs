const fs = require('node:fs');
const Database = require('better-sqlite3');

(async () => {
  const runtime = JSON.parse(fs.readFileSync('/qa/logs/runtime.json', 'utf8'));
  if (!/^\/qa\/runtime\/run-[a-f0-9]{16}\/appdata\/flo\.db$/.test(runtime.database) ||
    fs.realpathSync(runtime.database) !== runtime.database) throw new Error('Invalid QA database path');
  const db = new Database(runtime.database, { readonly: true, fileMustExist: true });
  const result = { database: runtime.database,
    schemaVersion: db.pragma('user_version', { simple: true }),
    integrity: db.pragma('integrity_check', { simple: true }), foreignKeys: db.pragma('foreign_key_check'), health: [] };
  for (const port of [31641, 31642, 31643]) {
    const response = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) });
    const body = await response.json();
    result.health.push({ port, status: response.status, service: body.service, healthy: body.status === 'ok' });
  }
  result.users = db.prepare('SELECT role, count(*) AS count FROM users GROUP BY role').all();
  result.tables = db.prepare('SELECT count(*) AS count FROM tables').get().count;
  result.printers = db.prepare('SELECT connection_type, ip_address, port FROM printers').all();
  result.manualTender = Boolean(db.prepare("SELECT 1 FROM payment_methods WHERE name = 'QA Manual Tender' AND is_active = 1").get());
  result.fixtureValid = ['owner', 'manager', 'server', 'chef', 'cashier'].every((role) =>
    result.users.some((entry) => entry.role === role)) && result.tables >= 14 && result.manualTender &&
    result.printers.length === 1 && result.printers[0].connection_type === 'network' &&
    result.printers[0].ip_address === 'mock-printer' && result.printers[0].port === 19100;
  result.status = result.integrity === 'ok' && result.foreignKeys.length === 0 &&
    result.fixtureValid && result.schemaVersion > 0 &&
    result.health.every((entry) => entry.status === 200 && entry.healthy) ? 'PASS' : 'FAIL';
  db.close();
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.status === 'PASS' ? 0 : 1;
})().catch((error) => { console.error(error.message); process.exitCode = 1; });

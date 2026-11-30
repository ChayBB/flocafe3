const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');

function prepareRuntime() {
  if (process.env.FLO_QA_MODE !== '1' || process.platform !== 'linux' || process.getuid() !== 10001)
    throw new Error('QA requires the unprivileged Linux container');
  const rootMount = fs.readFileSync('/proc/mounts', 'utf8').split('\n')
    .map((line) => line.split(' ')).find((fields) => fields[1] === '/');
  if (!fs.existsSync('/.dockerenv') || !rootMount?.[3].split(',').includes('ro'))
    throw new Error('QA requires a read-only container root');
  for (const root of ['/qa/runtime', '/qa/logs']) {
    if (fs.realpathSync(root) !== root || fs.lstatSync(root).isSymbolicLink())
      throw new Error('Noncanonical QA mount');
  }
  if (process.env.FLO_E2E_DB_PATH) throw new Error('Caller-supplied database paths are forbidden');
  const runId = `run-${randomBytes(8).toString('hex')}`;
  const root = path.join('/qa/runtime', runId);
  fs.mkdirSync(root);
  fs.mkdirSync(path.join(root, 'appdata'));
  const database = path.join(root, 'appdata', 'flo.db');
  if (fs.existsSync(database)) throw new Error('QA database must start empty');
  process.env.FLO_E2E_DB_PATH = database;
  process.env.FLO_E2E_JWT_SECRET = randomBytes(32).toString('hex');
  fs.writeFileSync('/qa/logs/runtime.json', JSON.stringify({ runId, database, root }, null, 2));
  return fs.mkdtempSync(path.join(root, 'fixture-'));
}

function seed(db, timestamp) {
  const bcrypt = require('bcryptjs');
  db.prepare("UPDATE users SET password = ? WHERE id = 'e2e-server'").run(bcrypt.hashSync('4242', 10));
  for (const [role, code] of [['chef', '4545'], ['cashier', '4646']]) {
    db.prepare(`INSERT INTO users (id, name, email, password, role, is_active, staff_code_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(`e2e-${role}`, `QA ${role}`, `${role}@flo.local`,
      bcrypt.hashSync(code, 10), role, bcrypt.hashSync(code, 10), timestamp, timestamp);
  }
  db.prepare(`INSERT INTO printers (id, name, connection_type, ip_address, port, is_default)
    VALUES ('qa-mock-printer', 'QA capture only', 'network', 'mock-printer', 19100, 1)`).run();
  db.prepare(`INSERT INTO kitchen_stations (id, name, category_ids, printer_id, printer_ip, printer_port)
    VALUES ('qa-station', 'QA Kitchen', '["e2e-category"]', 'qa-mock-printer', 'mock-printer', 19100)`).run();
  db.prepare(`INSERT INTO station_users (user_id, station_id) VALUES ('e2e-chef', 'qa-station')`).run();
  for (let number = 56; number <= 69; number++) {
    db.prepare(`INSERT INTO tables (id, number, capacity, kitchen_station_id) VALUES (?, ?, 4, 'qa-station')`)
      .run(`qa-table-${number}`, String(number));
  }
  for (const [key, value] of [['language', 'th'], ['theme_mode', 'light'], ['whatsapp_enabled', 'false']]) {
    db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(key, value, timestamp);
  }
  db.prepare('UPDATE products SET name = ? WHERE id = ?').run('กาแฟ QA Coffee', 'e2e-product');
  db.prepare("INSERT INTO payment_methods (name, is_active, sort_order) VALUES ('QA Manual Tender', 1, 0)").run();
  if (db.pragma('integrity_check', { simple: true }) !== 'ok' || db.pragma('foreign_key_check').length)
    throw new Error('QA fixture integrity failed');
}
module.exports = { prepareRuntime, seed };

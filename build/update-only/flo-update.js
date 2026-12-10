'use strict';
process.noAsar = true;
// FloCafe Update-Only helper. Runs inside an installed "Flo Cafe.exe" with
// ELECTRON_RUN_AS_NODE=1 and uses the bundled N-API better-sqlite3 build.

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const { execFileSync } = require('node:child_process');

const Database = require(path.join(__dirname, 'better-sqlite3'));

const EXE_NAME = 'Flo Cafe.exe';
const SKIP_USERDATA_ENTRIES = new Set([
  'backups',
  'flo.db',
  'flo.db-wal',
  'flo.db-shm',
  'flo.db-journal',
  'lockfile',
  'Cache',
  'Code Cache',
  'GPUCache',
  'DawnCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'GrShaderCache',
  'GraphiteDawnCache',
  'ShaderCache',
  'GPUPersistentCache',
  'Crashpad',
  'blob_storage',
  'Service Worker',
  'pdf-staging',
  'google-drive-staging',
]);
const HISTORY_TABLES = [
  'orders',
  'order_items',
  'order_item_addons',
  'bills',
  'bill_items',
  'refunds',
  'cash_drawer_movements',
  'cash_sessions',
  'cash_closures',
  'points_ledger',
  'loyalty_ledger',
  'payment_idempotency',
  'payment_transaction_refs',
  'order_audit_log',
  'held_orders',
  'expenses',
  'expense_payments',
  'inventory_movements',
  'staff_attendance',
];
const MASTER_TABLES = [
  'products',
  'categories',
  'product_variants',
  'addon_groups',
  'addons',
  'customers',
  'users',
  'tables',
  'printers',
  'kitchen_stations',
  'station_users',
  'payment_methods',
  'member_tiers',
  'promotions',
  'tax_categories',
  'tax_rules',
  'merchant_print_templates',
];
const CLOSED_ORDER_STATUSES = ['completed', 'cancelled', 'voided', 'refunded'];

function parseArgs(argv) {
  const args = { _: [] };
  for (const raw of argv) {
    const match = /^--([^=]+)=(.*)$/s.exec(raw);
    if (match) args[match[1]] = match[2];
    else if (raw.startsWith('--')) args[raw.slice(2)] = 'true';
    else args._.push(raw);
  }
  return args;
}

function nowIso() {
  return new Date().toISOString();
}

function mkdirp(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

let logFile = null;
function log(message) {
  const line = `[${nowIso()}] ${message}`;
  try {
    process.stdout.write(`${line}\n`);
  } catch {}
  if (logFile) {
    try {
      fs.appendFileSync(logFile, `${line}\r\n`, 'utf8');
    } catch {}
  }
}

function writeSummary(session, lines) {
  if (!session) return;
  const text = `\uFEFF${lines.join('\r\n')}\r\n`;
  fs.writeFileSync(path.join(session, 'summary.txt'), Buffer.from(text, 'utf16le'));
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function sha256File(file) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytes));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function walkFiles(root, relative = '', out = []) {
  const dir = path.join(root, relative);
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = path.join(relative, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) walkFiles(root, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

function dirSize(root) {
  if (!fs.existsSync(root)) return 0;
  return walkFiles(root).reduce((sum, rel) => sum + fs.statSync(path.join(root, rel)).size, 0);
}

function freeBytes(target) {
  const stats = fs.statfsSync(target);
  return Number(stats.bavail) * Number(stats.bsize);
}

function tableNames(db) {
  return new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  );
}

function columnNames(db, table) {
  return new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map((row) => row.name));
}

function scalar(db, sql, ...params) {
  const row = db.prepare(sql).raw().get(...params);
  return row ? row[0] : null;
}

function collectStats(dbPath) {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const tables = tableNames(db);
    const stats = {
      dbPath,
      collectedAt: nowIso(),
      schemaVersion: Number(db.pragma('user_version', { simple: true })),
      quickCheck: String(db.pragma('quick_check', { simple: true })),
      counts: {},
      fingerprint: {},
      totals: {},
      settings: {},
    };
    for (const table of [...HISTORY_TABLES, ...MASTER_TABLES, 'settings']) {
      if (!tables.has(table)) continue;
      stats.counts[table] = Number(scalar(db, `SELECT COUNT(*) FROM "${table}"`));
    }
    for (const table of HISTORY_TABLES) {
      if (!tables.has(table)) continue;
      const cols = columnNames(db, table);
      const stampCol = cols.has('updated_at') ? 'updated_at' : cols.has('created_at') ? 'created_at' : null;
      let maxRowid = null;
      try {
        maxRowid = scalar(db, `SELECT MAX(rowid) FROM "${table}"`);
      } catch {}
      stats.fingerprint[table] = {
        count: stats.counts[table],
        maxRowid,
        maxStamp: stampCol ? scalar(db, `SELECT MAX("${stampCol}") FROM "${table}"`) : null,
      };
    }
    if (tables.has('orders')) {
      const placeholders = CLOSED_ORDER_STATUSES.map(() => '?').join(',');
      stats.totals.openOrders = Number(
        scalar(db, `SELECT COUNT(*) FROM orders WHERE status NOT IN (${placeholders})`, ...CLOSED_ORDER_STATUSES),
      );
      stats.totals.completedOrdersTotal = Number(
        scalar(db, "SELECT ROUND(COALESCE(SUM(total), 0), 2) FROM orders WHERE status = 'completed'"),
      );
      stats.totals.ordersByStatus = Object.fromEntries(
        db
          .prepare('SELECT status, COUNT(*) AS n FROM orders GROUP BY status ORDER BY status')
          .all()
          .map((row) => [String(row.status), Number(row.n)]),
      );
    }
    if (tables.has('bills')) {
      stats.totals.paidBillsTotal = Number(
        scalar(db, "SELECT ROUND(COALESCE(SUM(total), 0), 2) FROM bills WHERE payment_status = 'paid'"),
      );
      stats.totals.paidAmountTotal = Number(
        scalar(db, 'SELECT ROUND(COALESCE(SUM(paid_amount), 0), 2) FROM bills'),
      );
      stats.totals.unpaidBills = Number(
        scalar(db, "SELECT COUNT(*) FROM bills WHERE COALESCE(payment_status, '') != 'paid'"),
      );
    }
    if (tables.has('refunds') && columnNames(db, 'refunds').has('amount_cents')) {
      stats.totals.refundCents = Number(scalar(db, 'SELECT COALESCE(SUM(amount_cents), 0) FROM refunds'));
    }
    if (tables.has('settings')) {
      for (const row of db.prepare('SELECT key, value FROM settings').all()) {
        stats.settings[row.key] = crypto
          .createHash('sha256')
          .update(String(row.value ?? ''))
          .digest('hex')
          .slice(0, 16);
      }
    }
    return stats;
  } finally {
    db.close();
  }
}

function sameFingerprint(a, b) {
  const diffs = [];
  const tables = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
  for (const table of tables) {
    const left = JSON.stringify(a?.[table] ?? null);
    const right = JSON.stringify(b?.[table] ?? null);
    if (left !== right) diffs.push(`${table}: ${left} -> ${right}`);
  }
  return diffs;
}

function listFloProcesses() {
  let output = '';
  try {
    output = execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Get-CimInstance Win32_Process -Filter "Name='${EXE_NAME}'" | ForEach-Object { "$($_.ProcessId)|$($_.ExecutablePath)" }`,
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 60000 },
    );
  } catch (error) {
    log(`WARN process listing failed: ${error.message}`);
    return [];
  }
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [pid, exe] = line.split('|');
      return { pid: Number(pid), exe: exe || '' };
    })
    .filter((proc) => proc.pid && proc.pid !== process.pid && proc.pid !== process.ppid);
}

function isUnder(child, parent) {
  if (!child || !parent) return false;
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function stopApp(installDir) {
  const targets = () => listFloProcesses().filter((proc) => !installDir || isUnder(proc.exe, installDir));
  let running = targets();
  if (running.length === 0) {
    log('App is not running');
    return true;
  }
  log(`Closing FloCafe (${running.map((p) => p.pid).join(', ')})`);
  for (const proc of running) {
    try {
      execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T'], { windowsHide: true, stdio: 'ignore' });
    } catch {}
  }
  for (let i = 0; i < 20; i++) {
    sleep(1000);
    running = targets();
    if (running.length === 0) break;
  }
  for (const proc of running) {
    log(`Force-stopping PID ${proc.pid}`);
    try {
      execFileSync('taskkill.exe', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } catch {}
  }
  for (let i = 0; i < 10; i++) {
    if (targets().length === 0) {
      log('FloCafe closed');
      return true;
    }
    sleep(1000);
  }
  return targets().length === 0;
}

function assertDbUnlocked(dbPath) {
  const db = new Database(dbPath, { fileMustExist: true, timeout: 5000 });
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('ROLLBACK');
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally {
    db.close();
  }
}

function copyTree(src, dest, skipTop) {
  mkdirp(dest);
  const copied = [];
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (skipTop && skipTop.has(entry.name)) continue;
    if (entry.isSymbolicLink()) continue;
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    try {
      fs.cpSync(from, to, { recursive: true, force: true, errorOnExist: false, preserveTimestamps: true });
      copied.push(entry.name);
    } catch (error) {
      if (entry.isDirectory()) log(`WARN skipped locked folder ${entry.name}: ${error.message}`);
      else throw error;
    }
  }
  return copied;
}

function manifestFor(root) {
  const manifest = {};
  for (const rel of walkFiles(root)) {
    const full = path.join(root, rel);
    manifest[rel] = { size: fs.statSync(full).size, sha256: sha256File(full) };
  }
  return manifest;
}

function compareManifest(expected, root) {
  const problems = [];
  for (const [rel, meta] of Object.entries(expected)) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full)) {
      problems.push(`missing ${rel}`);
      continue;
    }
    const size = fs.statSync(full).size;
    if (size !== meta.size || sha256File(full) !== meta.sha256) problems.push(`mismatch ${rel}`);
  }
  return problems;
}

function httpJson(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => {
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {}
        resolve({ status: res.statusCode, json, body });
      });
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(null));
  });
}

async function waitForHealth(basePort, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    for (let port = basePort; port < basePort + 10; port++) {
      const res = await httpJson(`http://127.0.0.1:${port}/api/health`, 2000);
      if (res?.json?.service === 'Flo Local API') return { port, ...res };
    }
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
  return null;
}

async function probePort(port) {
  const res = await httpJson(`http://127.0.0.1:${port}/`, 3000);
  return res ? res.status : null;
}

function sessionPaths(session) {
  return {
    preflight: path.join(session, 'preflight.json'),
    pre: path.join(session, 'pre-update-stats.json'),
    post: path.join(session, 'post-update-stats.json'),
    manifest: path.join(session, 'backup-manifest.json'),
    result: path.join(session, 'result.json'),
    dbBackup: path.join(session, 'db', 'flo.db'),
    userdataBackup: path.join(session, 'userdata'),
    appBackup: path.join(session, 'app'),
    tools: path.join(session, 'tools'),
  };
}

function requireArg(args, name) {
  if (!args[name]) throw new Error(`missing --${name}`);
  return args[name];
}

function cmdPreflight(args) {
  const userdata = requireArg(args, 'userdata');
  const session = requireArg(args, 'session');
  const installDir = requireArg(args, 'install');
  const targetSchema = Number(requireArg(args, 'target-schema'));
  const p = sessionPaths(session);
  const dbPath = path.join(userdata, 'flo.db');
  const report = { step: 'preflight', at: nowIso(), userdata, installDir, from: args.from, to: args.to, checks: [] };
  const fail = (code, thai) => {
    report.ok = false;
    report.error = code;
    writeJson(p.preflight, report);
    writeSummary(session, [thai, '', 'ยังไม่มีการเปลี่ยนแปลงใดๆ โปรแกรมเดิมและข้อมูลเดิมยังอยู่ครบ']);
    log(`FAIL ${code}`);
    return 2;
  };

  if (!fs.existsSync(path.join(installDir, EXE_NAME))) {
    return fail('old-app-missing', `ไม่พบโปรแกรม FloCafe เดิมที่ ${installDir}`);
  }
  if (!fs.existsSync(dbPath)) {
    return fail('db-missing', `ไม่พบฐานข้อมูลร้านเดิม (${dbPath})\r\nตัวติดตั้งนี้ใช้อัปเดตร้านที่ใช้งานอยู่แล้วเท่านั้น กรุณาใช้ Full Setup`);
  }

  let stats;
  try {
    stats = collectStats(dbPath);
  } catch (error) {
    return fail('db-unreadable', `อ่านฐานข้อมูลไม่ได้: ${error.message}`);
  }
  report.checks.push({ name: 'quick_check', value: stats.quickCheck });
  if (stats.quickCheck !== 'ok') {
    return fail('db-corrupt', `ฐานข้อมูลไม่สมบูรณ์ (quick_check: ${stats.quickCheck})\r\nหยุดอัปเดตเพื่อป้องกันข้อมูลเสียหาย กรุณาติดต่อผู้ดูแล`);
  }
  report.checks.push({ name: 'schema', value: stats.schemaVersion, target: targetSchema });
  if (stats.schemaVersion > targetSchema) {
    return fail(
      'db-newer-than-update',
      `ฐานข้อมูลเป็นรุ่นใหม่กว่าตัวอัปเดตนี้ (schema v${stats.schemaVersion} > v${targetSchema})\r\nห้ามติดตั้งรุ่นเก่าทับ`,
    );
  }

  const dbBytes = ['flo.db', 'flo.db-wal'].reduce((sum, name) => {
    const file = path.join(userdata, name);
    return sum + (fs.existsSync(file) ? fs.statSync(file).size : 0);
  }, 0);
  const userdataBytes = dirSize(userdata) - dirSize(path.join(userdata, 'backups'));
  const appBytes = dirSize(installDir);
  const needUserdataDrive = dbBytes * 3 + appBytes + Math.min(userdataBytes, 2 * 1024 ** 3) + 300 * 1024 ** 2;
  const freeUserdata = freeBytes(userdata);
  const freeInstall = freeBytes(installDir);
  report.checks.push({ name: 'disk', dbBytes, appBytes, needUserdataDrive, freeUserdata, freeInstall });
  if (freeUserdata < needUserdataDrive || freeInstall < appBytes + 300 * 1024 ** 2) {
    return fail(
      'disk-space',
      `พื้นที่ดิสก์ไม่พอสำหรับสำรองข้อมูลและอัปเดต\r\nต้องการประมาณ ${(needUserdataDrive / 1024 ** 3).toFixed(1)} GB ว่างอยู่ ${(freeUserdata / 1024 ** 3).toFixed(1)} GB`,
    );
  }

  const running = listFloProcesses().filter((proc) => isUnder(proc.exe, installDir));
  report.appRunning = running.length > 0;
  report.stats = stats;
  report.ok = true;
  writeJson(p.preflight, report);
  log(
    `Preflight OK schema=v${stats.schemaVersion} orders=${stats.counts.orders ?? 0} open=${stats.totals.openOrders ?? 0} unpaidBills=${stats.totals.unpaidBills ?? 0}`,
  );
  const lines = [
    `พบ FloCafe รุ่น ${args.from || '?'} จะอัปเดตเป็น ${args.to || '?'}`,
    `ฐานข้อมูล schema v${stats.schemaVersion}${stats.schemaVersion < targetSchema ? ` → v${targetSchema}` : ' (ไม่ต้อง migrate)'}`,
    `ออเดอร์ทั้งหมด ${stats.counts.orders ?? 0} | ค้างอยู่ ${stats.totals.openOrders ?? 0} | บิลยังไม่ชำระ ${stats.totals.unpaidBills ?? 0}`,
    '',
    'ออเดอร์ที่ค้างอยู่จะยังอยู่ครบหลังอัปเดต',
    report.appRunning
      ? 'ขั้นต่อไปจะปิดโปรแกรม FloCafe (หยุดรับออเดอร์ชั่วคราว) แล้วสำรองข้อมูล กรุณาให้แคชเชียร์ทำรายการชำระเงินที่ค้างให้เสร็จก่อน'
      : 'ขั้นต่อไปจะสำรองข้อมูลก่อนเปลี่ยนไฟล์โปรแกรม',
    '',
    'ดำเนินการต่อหรือไม่?',
  ];
  writeSummary(session, lines);
  return 0;
}

async function cmdBackup(args) {
  const userdata = requireArg(args, 'userdata');
  const session = requireArg(args, 'session');
  const installDir = requireArg(args, 'install');
  const p = sessionPaths(session);
  const dbPath = path.join(userdata, 'flo.db');
  const fail = (code, thai) => {
    writeJson(path.join(session, 'backup-failed.json'), { at: nowIso(), error: code });
    writeSummary(session, [thai, '', 'ยังไม่ได้เปลี่ยนไฟล์โปรแกรม ข้อมูลเดิมยังอยู่ครบ', 'เปิด FloCafe เดิมใช้งานต่อได้ตามปกติ']);
    log(`FAIL ${code}`);
    return 3;
  };

  if (fs.existsSync(p.manifest) && args.refresh === 'true') {
    if (!stopApp(installDir)) return fail('app-still-running', 'ปิดโปรแกรม FloCafe ไม่สำเร็จ');
    const previous = readJson(p.pre);
    const current = collectStats(dbPath);
    const diffs = sameFingerprint(previous.fingerprint, current.fingerprint);
    if (diffs.length === 0) {
      log('Backup still current; no transactions since backup');
      return 0;
    }
    log(`Data changed since backup (${diffs.join('; ')}); taking a fresh backup`);
    fs.rmSync(path.join(session, 'db'), { recursive: true, force: true });
  } else if (!stopApp(installDir)) {
    return fail('app-still-running', 'ปิดโปรแกรม FloCafe ไม่สำเร็จ กรุณาปิดโปรแกรมเองแล้วลองใหม่');
  }

  try {
    assertDbUnlocked(dbPath);
  } catch (error) {
    return fail('db-locked', `ฐานข้อมูลยังถูกใช้งานโดยโปรแกรมอื่น: ${error.message}`);
  }

  const pre = collectStats(dbPath);
  if (pre.quickCheck !== 'ok') return fail('db-corrupt', `ฐานข้อมูลไม่สมบูรณ์ (${pre.quickCheck})`);

  mkdirp(path.dirname(p.dbBackup));
  const source = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    await source.backup(p.dbBackup);
  } catch (error) {
    return fail('db-backup-failed', `สำรองฐานข้อมูลไม่สำเร็จ: ${error.message}`);
  } finally {
    source.close();
  }

  const backupDb = new Database(p.dbBackup, { readonly: true, fileMustExist: true });
  let integrity;
  try {
    integrity = String(backupDb.pragma('integrity_check', { simple: true }));
  } finally {
    backupDb.close();
  }
  const backupStats = collectStats(p.dbBackup);
  const statDiffs = [
    ...sameFingerprint(pre.fingerprint, backupStats.fingerprint),
    ...(JSON.stringify(pre.totals) === JSON.stringify(backupStats.totals) ? [] : ['totals differ']),
    ...(JSON.stringify(pre.counts) === JSON.stringify(backupStats.counts) ? [] : ['counts differ']),
  ];
  if (integrity !== 'ok' || statDiffs.length > 0) {
    return fail('db-backup-verify-failed', `ตรวจสอบไฟล์สำรองไม่ผ่าน (${integrity}; ${statDiffs.join('; ')})`);
  }
  log(`DB backup verified: integrity=ok rows match (${p.dbBackup})`);

  let manifest = { userdata: {}, app: {}, db: { size: fs.statSync(p.dbBackup).size, sha256: sha256File(p.dbBackup) } };
  if (!fs.existsSync(p.manifest)) {
    try {
      const copied = copyTree(userdata, p.userdataBackup, SKIP_USERDATA_ENTRIES);
      log(`Config/userdata backed up: ${copied.join(', ')}`);
      fs.rmSync(p.appBackup, { recursive: true, force: true });
      fs.cpSync(installDir, p.appBackup, { recursive: true, preserveTimestamps: true });
      log(`App files backed up to ${p.appBackup}`);
      manifest.userdata = manifestFor(p.userdataBackup);
      manifest.app = manifestFor(p.appBackup);
      const userdataProblems = compareManifest(
        Object.fromEntries(
          Object.entries(manifest.userdata).filter(([rel]) => !rel.split(path.sep).includes('logs')),
        ),
        userdata,
      );
      const appProblems = compareManifest(manifest.app, installDir);
      if (userdataProblems.length > 0 || appProblems.length > 0) {
        return fail(
          'file-backup-verify-failed',
          `ตรวจสอบไฟล์สำรองการตั้งค่า/โปรแกรมไม่ผ่าน: ${[...userdataProblems, ...appProblems].slice(0, 5).join(', ')}`,
        );
      }
    } catch (error) {
      return fail('file-backup-failed', `สำรองไฟล์การตั้งค่า/โปรแกรมไม่สำเร็จ: ${error.message}`);
    }
  } else {
    const previousManifest = readJson(p.manifest);
    manifest = { ...previousManifest, db: manifest.db };
  }

  writeJson(p.pre, pre);
  writeJson(p.manifest, { createdAt: nowIso(), installDir, userdata, from: args.from, to: args.to, ...manifest });
  installTools(session, args);
  log(
    `Backup complete: ${Object.keys(manifest.userdata).length} config files, ${Object.keys(manifest.app).length} app files, DB ${manifest.db.size} bytes`,
  );
  return 0;
}

function installTools(session, args) {
  const p = sessionPaths(session);
  mkdirp(p.tools);
  fs.copyFileSync(__filename, path.join(p.tools, 'flo-update.js'));
  fs.cpSync(path.join(__dirname, 'better-sqlite3'), path.join(p.tools, 'better-sqlite3'), { recursive: true });
  const meta = {
    session,
    installDir: args.install,
    userdata: args.userdata,
    from: args.from,
    to: args.to,
    uninstallKey: args['uninstall-key'] || '',
    registryRoot: args['registry-root'] || 'HKCU',
  };
  writeJson(path.join(p.tools, 'session.json'), meta);
  const cmd = [
    '@echo off',
    'chcp 65001 >nul',
    'setlocal',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'echo FloCafe rollback: restore the previous version from this backup.',
    'echo The database is restored only if no sales happened after the update.',
    'pause',
    `"%~dp0..\\app\\${EXE_NAME}" "%~dp0flo-update.js" rollback "--session=%~dp0.." %*`,
    'echo.',
    'type "%~dp0..\\rollback-result.txt" 2>nul',
    'pause',
    '',
  ].join('\r\n');
  fs.writeFileSync(path.join(p.tools, 'Rollback-FloCafe.cmd'), cmd, 'utf8');
}

async function cmdVerify(args) {
  const userdata = requireArg(args, 'userdata');
  const session = requireArg(args, 'session');
  const targetSchema = Number(requireArg(args, 'target-schema'));
  const basePort = Number(args.port || process.env.PORT || 3001);
  const timeout = Number(args.timeout || 300);
  const p = sessionPaths(session);
  const dbPath = path.join(userdata, 'flo.db');
  const pre = readJson(p.pre);
  const result = { step: 'verify', at: nowIso(), from: args.from, to: args.to, checks: [], warnings: [] };
  const check = (name, ok, detail) => {
    result.checks.push({ name, ok, detail });
    log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
  };

  const health = await waitForHealth(basePort, timeout);
  check('api-health', Boolean(health && health.status === 200 && health.json?.db === 'ok'), health ? `port ${health.port} ${health.body}` : 'no response');

  let post = null;
  try {
    post = collectStats(dbPath);
  } catch (error) {
    check('db-open', false, error.message);
  }
  if (post) {
    writeJson(p.post, post);
    check('db-quick-check', post.quickCheck === 'ok', post.quickCheck);
    check('db-schema', post.schemaVersion === targetSchema, `v${pre.schemaVersion} -> v${post.schemaVersion}`);
    for (const table of [...HISTORY_TABLES, ...MASTER_TABLES]) {
      if (!(table in pre.counts)) continue;
      const before = pre.counts[table];
      const after = post.counts[table];
      check(`rows:${table}`, typeof after === 'number' && after >= before, `${before} -> ${after}`);
    }
    const historyUnchanged = sameFingerprint(pre.fingerprint, post.fingerprint).length === 0;
    if (historyUnchanged) {
      for (const key of ['completedOrdersTotal', 'paidBillsTotal', 'paidAmountTotal', 'refundCents', 'openOrders', 'unpaidBills']) {
        if (!(key in pre.totals)) continue;
        check(`total:${key}`, pre.totals[key] === post.totals[key], `${pre.totals[key]} -> ${post.totals[key]}`);
      }
    } else {
      result.warnings.push('history tables changed after the update started (new activity); totals compared as >=');
      for (const key of ['completedOrdersTotal', 'paidBillsTotal', 'paidAmountTotal']) {
        if (!(key in pre.totals)) continue;
        check(`total:${key}`, post.totals[key] >= pre.totals[key], `${pre.totals[key]} -> ${post.totals[key]}`);
      }
    }
    const missingSettings = Object.keys(pre.settings).filter((key) => !(key in post.settings));
    const changedSettings = Object.keys(pre.settings).filter(
      (key) => key in post.settings && post.settings[key] !== pre.settings[key],
    );
    check('settings-preserved', missingSettings.length === 0, missingSettings.length ? `missing: ${missingSettings.join(', ')}` : `${Object.keys(pre.settings).length} keys present`);
    if (changedSettings.length) result.warnings.push(`settings changed by the app after start: ${changedSettings.join(', ')}`);
  }

  if (fs.existsSync(p.manifest)) {
    const manifest = readJson(p.manifest);
    const secretFiles = Object.keys(manifest.userdata).filter(
      (rel) => /\.enc$/i.test(rel) || /^(qr-cloud|secure-network|whatsapp-auth)[\\/]/i.test(rel),
    );
    const missing = secretFiles.filter((rel) => !fs.existsSync(path.join(userdata, rel)));
    check('credentials-present', missing.length === 0, missing.length ? `missing: ${missing.join(', ')}` : `${secretFiles.length} credential/config files present`);
    const changed = compareManifest(
      Object.fromEntries(secretFiles.filter((rel) => !missing.includes(rel)).map((rel) => [rel, manifest.userdata[rel]])),
      userdata,
    );
    if (changed.length) result.warnings.push(`credential/config files rewritten by the app: ${changed.join(', ')}`);
  }

  for (const [name, port] of [
    ['kds-server', Number(process.env.KDS_PORT || 3002)],
    ['server-app', Number(process.env.SERVER_APP_PORT || 3003)],
  ]) {
    const status = await probePort(port);
    if (status === null) result.warnings.push(`${name} not answering on port ${port} (may be disabled in settings)`);
    else log(`INFO ${name} answered HTTP ${status} on port ${port}`);
  }

  result.ok = result.checks.every((c) => c.ok);
  writeJson(p.result, result);
  const failed = result.checks.filter((c) => !c.ok);
  const lines = result.ok
    ? [
        `อัปเดต FloCafe เป็น ${args.to} สำเร็จ`,
        `ฐานข้อมูล schema v${pre.schemaVersion} → v${post.schemaVersion} ตรวจสอบผ่าน`,
        `ออเดอร์ ${post.counts.orders ?? 0} | บิล ${post.counts.bills ?? 0} | ยอดบิลชำระแล้ว ${post.totals.paidBillsTotal ?? 0}`,
        `ไฟล์สำรอง: ${session}`,
        ...(result.warnings.length ? ['', `หมายเหตุ: ${result.warnings.length} รายการ (ดูใน update-log.txt)`] : []),
      ]
    : [
        'อัปเดตเสร็จแต่การตรวจสอบหลังอัปเดตไม่ผ่าน',
        ...failed.slice(0, 6).map((c) => `- ${c.name}: ${c.detail || ''}`),
        '',
        `ไฟล์สำรองครบอยู่ที่: ${session}`,
      ];
  writeSummary(session, lines);
  try {
    mkdirp(path.join(userdata, 'logs'));
    fs.copyFileSync(path.join(session, 'update-log.txt'), path.join(userdata, 'logs', 'flo-update-latest.log'));
  } catch {}
  return result.ok ? 0 : 4;
}

function cmdStop(args) {
  return stopApp(requireArg(args, 'install')) ? 0 : 5;
}

function setRegistryVersion(meta, version) {
  if (!meta.uninstallKey || !version) return;
  const key = `${meta.registryRoot}\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${meta.uninstallKey}`;
  try {
    execFileSync('reg.exe', ['add', key, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    log(`Registry DisplayVersion set to ${version}`);
  } catch (error) {
    log(`WARN could not update registry version: ${error.message}`);
  }
}

function withRetry(action) {
  for (let attempt = 1; ; attempt++) {
    try {
      return action();
    } catch (error) {
      if (attempt >= 10 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      sleep(1000);
    }
  }
}

function restoreAppFiles(backupDir, installDir, expected) {
  mkdirp(installDir);
  for (const rel of walkFiles(installDir)) {
    if (!(rel in expected)) withRetry(() => fs.rmSync(path.join(installDir, rel), { force: true }));
  }
  for (const rel of Object.keys(expected)) {
    const target = path.join(installDir, rel);
    mkdirp(path.dirname(target));
    withRetry(() => fs.copyFileSync(path.join(backupDir, rel), target));
  }
  log(`Restored ${Object.keys(expected).length} previous app files into ${installDir}`);
}

function cmdRollback(args) {
  const session = path.resolve(requireArg(args, 'session'));
  const p = sessionPaths(session);
  const meta = fs.existsSync(path.join(p.tools, 'session.json')) ? readJson(path.join(p.tools, 'session.json')) : {};
  const userdata = args.userdata || meta.userdata;
  const installDir = args.install || meta.installDir;
  const dbPath = path.join(userdata, 'flo.db');
  const resultFile = path.join(session, 'rollback-result.txt');
  const finish = (code, thai) => {
    fs.writeFileSync(resultFile, `\uFEFF${thai}\r\n`, 'utf8');
    writeSummary(session, [thai]);
    log(`ROLLBACK ${code === 0 ? 'DONE' : 'STOPPED'}: ${thai.replace(/\r?\n/g, ' | ')}`);
    return code;
  };

  for (const required of [p.pre, p.dbBackup, p.appBackup]) {
    if (!fs.existsSync(required)) return finish(6, `ไม่พบไฟล์สำรองที่จำเป็น: ${required}`);
  }
  if (!stopApp(installDir)) return finish(6, 'ปิดโปรแกรม FloCafe ไม่สำเร็จ กรุณาปิดเองแล้วลองใหม่');

  const pre = readJson(p.pre);
  let current;
  try {
    assertDbUnlocked(dbPath);
    current = collectStats(dbPath);
  } catch (error) {
    current = null;
    log(`Current DB unreadable: ${error.message}`);
  }
  if (current) {
    const diffs = sameFingerprint(pre.fingerprint, current.fingerprint);
    if (diffs.length > 0 && args['force-db'] !== 'true') {
      log(`Post-update activity detected: ${diffs.join('; ')}`);
      return finish(
        7,
        'ไม่ย้อนกลับอัตโนมัติ: พบรายการขาย/ข้อมูลใหม่หลังอัปเดต\r\nการคืนฐานข้อมูลเดิมจะทำให้รายการเหล่านั้นหาย ไม่มีการเปลี่ยนแปลงใดๆ\r\nกรุณาใช้เวอร์ชันใหม่ต่อ และติดต่อผู้ดูแลระบบ',
      );
    }
  }

  const stamp = nowIso().replace(/[:.]/g, '-');
  const parkDir = path.join(session, `rolled-back-from-new-${stamp}`);
  mkdirp(parkDir);
  for (const name of ['flo.db', 'flo.db-wal', 'flo.db-shm']) {
    const file = path.join(userdata, name);
    if (fs.existsSync(file)) fs.renameSync(file, path.join(parkDir, name));
  }
  fs.copyFileSync(p.dbBackup, dbPath);
  const restored = collectStats(dbPath);
  if (restored.quickCheck !== 'ok' || sameFingerprint(pre.fingerprint, restored.fingerprint).length > 0) {
    fs.rmSync(dbPath, { force: true });
    for (const name of ['flo.db', 'flo.db-wal', 'flo.db-shm']) {
      const parked = path.join(parkDir, name);
      if (fs.existsSync(parked)) fs.renameSync(parked, path.join(userdata, name));
    }
    return finish(6, 'คืนฐานข้อมูลไม่ผ่านการตรวจสอบ จึงคืนฐานข้อมูลปัจจุบันกลับตามเดิม ไม่มีข้อมูลหาย');
  }
  log(`Database restored from ${p.dbBackup}; post-update copy kept in ${parkDir}`);

  const manifest = readJson(p.manifest);
  for (const rel of Object.keys(manifest.userdata)) {
    if (!/\.enc$/i.test(rel) && !/^(qr-cloud|secure-network)[\\/]/i.test(rel)) continue;
    const live = path.join(userdata, rel);
    const saved = path.join(p.userdataBackup, rel);
    if (fs.existsSync(live) && sha256File(live) === manifest.userdata[rel].sha256) continue;
    if (fs.existsSync(live)) {
      mkdirp(path.dirname(path.join(parkDir, 'userdata', rel)));
      fs.copyFileSync(live, path.join(parkDir, 'userdata', rel));
    }
    mkdirp(path.dirname(live));
    fs.copyFileSync(saved, live);
    log(`Restored config ${rel}`);
  }

  try {
    restoreAppFiles(p.appBackup, installDir, manifest.app);
  } catch (error) {
    return finish(6, `ฐานข้อมูลคืนแล้ว แต่คืนไฟล์โปรแกรมไม่สำเร็จ (${error.message})\r\nกรุณาติดตั้งรุ่นเดิมทับ ข้อมูลไม่หาย`);
  }
  const appProblems = compareManifest(manifest.app, installDir);
  if (appProblems.length > 0) {
    return finish(6, `คืนไฟล์โปรแกรมไม่ครบ: ${appProblems.slice(0, 3).join(', ')}`);
  }
  setRegistryVersion(meta, meta.from);
  return finish(0, `ย้อนกลับเป็นรุ่น ${meta.from || 'เดิม'} สำเร็จ ฐานข้อมูลและโปรแกรมเดิมถูกคืนครบ\r\nสำเนาจากรุ่นใหม่เก็บไว้ที่ ${parkDir}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const command = args._[0];
  if (args.session) {
    mkdirp(args.session);
    logFile = path.join(args.session, 'update-log.txt');
  }
  log(`flo-update ${command} pid=${process.pid} node=${process.versions.node}`);
  switch (command) {
    case 'preflight':
      return cmdPreflight(args);
    case 'backup':
      return cmdBackup(args);
    case 'stop':
      return cmdStop(args);
    case 'verify':
      return cmdVerify(args);
    case 'rollback':
      return cmdRollback(args);
    case 'stats':
      process.stdout.write(`${JSON.stringify(collectStats(requireArg(args, 'db')), null, 2)}\n`);
      return 0;
    default:
      log(`unknown command ${command}`);
      return 64;
  }
}

main().then(
  (code) => process.exit(code ?? 0),
  (error) => {
    log(`ERROR ${error && error.stack ? error.stack : error}`);
    if (process.argv.includes('--session') || process.argv.some((a) => a.startsWith('--session='))) {
      const session = process.argv.find((a) => a.startsWith('--session=')).slice('--session='.length);
      try {
        writeSummary(session, [`เกิดข้อผิดพลาด: ${error && error.message ? error.message : error}`, '', 'ดูรายละเอียดใน update-log.txt']);
      } catch {}
    }
    process.exit(1);
  },
);

/**
 * Cloud heartbeat: the POS reports device health and service states from real probes only;
 * anything it cannot observe is "unknown", and a print success means "job sent".
 *
 * Usage: node tests/run-electron-node-test.cjs tests/qr-cloud-heartbeat.test.ts
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const originalLoad = Module._load;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-qr-heartbeat-test-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => tempRoot, getVersion: () => '9.9.9-test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  return originalLoad.apply(this, arguments as never);
};
process.env.FLO_QR_CLOUD_DIR = path.join(tempRoot, 'qr-cloud');
process.env.FLO_E2E_DB_PATH = path.join(tempRoot, 'flo.db');
fs.mkdirSync(process.env.FLO_QR_CLOUD_DIR, { recursive: true });

const {
  initTestDb,
  closeDatabase,
  now,
  seedOwnerUser,
  assertOrThrow,
  assertEqualOrThrow,
  getResults,
  resetCounters,
} = require('./helpers/test-setup');
const heartbeat = require('../main/services/qr-cloud/heartbeat');
const printHealth = require('../main/services/qr-cloud/print-health');
const { DEFAULT_CONFIG } = require('../main/services/qr-cloud/config');

const probes = (state: string, api: boolean | null = true, kds: boolean | null = true) => ({
  connectorState: () => state,
  localApiRunning: () => api,
  kdsRunning: () => kds,
});

async function main() {
  resetCounters();
  const db = initTestDb();
  seedOwnerUser(db);
  const config = { ...DEFAULT_CONFIG, enabled: true, cloudUrl: 'https://cloud.example.test' };

  const first = heartbeat.buildHeartbeat(config, '9.9.9-test', probes('CONNECTED_POLLING'));
  assertEqualOrThrow(first.v, 1, 'payload version');
  assertEqualOrThrow(first.health.cpu_percent, null, 'first CPU reading has no evidence yet');
  assertOrThrow(
    typeof first.health.ram_used_percent === 'number' && first.health.ram_used_percent > 0,
    'RAM measured',
  );
  assertOrThrow(
    typeof first.health.disk_used_percent === 'number',
    'disk measured on the data volume',
  );
  assertEqualOrThrow(first.services.database.status, 'ok', 'database probe');
  assertEqualOrThrow(first.services.qr_connector.status, 'ok', 'connected connector');
  assertEqualOrThrow(first.services.qr_ordering.status, 'ok', 'QR ordering on and connected');
  assertEqualOrThrow(first.services.printer.status, 'unknown', 'no print yet is unknown, not ok');
  assertEqualOrThrow(first.services.cloud_sync.status, 'unknown', 'no report sent yet');
  assertEqualOrThrow(first.kitchen_standard_minutes, 20, 'kitchen standard from owner metrics');
  assertOrThrow(JSON.stringify(first).length < 8192, 'payload stays under the Cloud limit');
  const second = heartbeat.buildHeartbeat(config, '9.9.9-test', probes('CONNECTED_POLLING'));
  assertOrThrow(
    second.health.cpu_percent === null ||
      (second.health.cpu_percent >= 0 && second.health.cpu_percent <= 100),
    'CPU share in range',
  );

  const offline = heartbeat.buildHeartbeat(
    { ...config, enabled: false },
    'v',
    probes('OFFLINE', false, null),
  );
  assertEqualOrThrow(
    offline.services.qr_connector.status,
    'error',
    'offline connector is an error',
  );
  assertEqualOrThrow(offline.services.qr_ordering.status, 'off', 'QR ordering turned off');
  assertEqualOrThrow(offline.services.local_api.status, 'error', 'API not running');
  assertEqualOrThrow(offline.services.kds.status, 'unknown', 'unreadable KDS probe is unknown');
  assertEqualOrThrow(
    heartbeat.buildHeartbeat(config, 'v', probes('DEGRADED')).services.qr_connector.status,
    'warning',
    'degraded connector',
  );

  printHealth.__resetPrintHealthForTests();
  printHealth.notePrintOutcome('kot', false, 'offline');
  printHealth.notePrintOutcome('kot', false, 'timeout');
  let printer = printHealth.printHealth();
  assertEqualOrThrow(printer.status, 'error', 'failed print');
  assertOrThrow(printer.detail.includes('2 failed in a row'), 'failure streak reported');
  printHealth.notePrintOutcome('receipt', true);
  printer = printHealth.printHealth();
  assertEqualOrThrow(printer.status, 'ok', 'later success');
  assertEqualOrThrow(
    printer.detail,
    'receipt job sent',
    'success is job sent, not confirmed printed',
  );

  assertEqualOrThrow(
    heartbeat.businessOpen(),
    null,
    'shop without cash sessions or orders is unknown',
  );
  db.prepare(
    "INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status, closed_at) VALUES ('owner-test-001', 'Owner', ?, 0, 'closed', ?)",
  ).run(now(), now());
  assertEqualOrThrow(heartbeat.businessOpen(), false, 'closed cash session means store closed');
  db.prepare(
    "INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status) VALUES ('owner-test-001', 'Owner', ?, 0, 'open')",
  ).run(now());
  assertEqualOrThrow(heartbeat.businessOpen(), true, 'open cash session means store open');

  closeDatabase();
  const results = getResults();
  console.log(`
QR cloud heartbeat: ${results.passed}/${results.total} checks passed.`);
  if (results.failed) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

/**
 * Taking a payment opens the cash drawer for the configured payment methods, on the bill printer,
 * without waiting for a receipt print.
 * Run: node tests/run-electron-node-test.cjs tests/cash-drawer-payment-pulse.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-cash-drawer-pulse-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const ROOT = path.join(__dirname, '..');
const originalResolveFilename = Module._resolveFilename;
Module._resolveFilename = function (
  request: string,
  parent: unknown,
  isMain: boolean,
  options?: unknown,
) {
  const resolvedRequest =
    request === '@countries'
      ? path.resolve(ROOT, 'main/countries.ts')
      : request.startsWith('@print/')
        ? path.resolve(ROOT, 'shared/print', request.slice('@print/'.length))
        : request.startsWith('@shared/')
          ? path.resolve(ROOT, 'shared', request.slice('@shared/'.length))
          : request;
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { registerRoutes } = require('../main/routes/index');

const DRAWER_PULSE = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

interface FakePrinter {
  port: number;
  received: Buffer[];
  close: () => Promise<void>;
}

async function startFakePrinter(): Promise<FakePrinter> {
  const received: Buffer[] = [];
  const server = net.createServer((socket: any) => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk: Buffer) => chunks.push(chunk));
    socket.on('end', () => {
      received.push(Buffer.concat(chunks));
      socket.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    received,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** The network sender may lead with DLE EOT status probes; nothing else may ride along. */
function isDrawerOnlyJob(job: Buffer): boolean {
  if (!job.subarray(job.length - DRAWER_PULSE.length).equals(DRAWER_PULSE)) return false;
  const prefix = job.subarray(0, job.length - DRAWER_PULSE.length);
  for (let i = 0; i < prefix.length; i += 3) {
    if (prefix[i] !== 0x10 || prefix[i + 1] !== 0x04) return false;
  }
  return prefix.length % 3 === 0;
}

async function waitForJobs(printer: FakePrinter, count: number): Promise<void> {
  const deadline = Date.now() + 3000;
  while (printer.received.length < count && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 400));
}

async function main(): Promise<void> {
  console.log('Cash drawer pulse on payment');
  const db = initTestDb();
  const { userId, authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-drawer', 'Drawer menu');
  seedProduct(db, 'prod-drawer', 'cat-drawer', 'Espresso', 100);

  const defaultPrinter = await startFakePrinter();
  const cashierPrinter = await startFakePrinter();
  const insertPrinter = db.prepare(
    `INSERT INTO printers (id, name, connection_type, ip_address, port, is_default, prints_bill)
     VALUES (?, ?, 'network', '127.0.0.1', ?, ?, 1)`,
  );
  insertPrinter.run('printer-default', 'Default', defaultPrinter.port, 1);
  insertPrinter.run('printer-cashier', 'Cashier', cashierPrinter.port, 0);
  const setSetting = (key: string, value: string) =>
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  setSetting('cash_drawer_pulse_enabled', 'true');
  setSetting('cash_drawer_pulse_methods', JSON.stringify(['cash']));
  const promptPay = db
    .prepare(`INSERT INTO payment_methods (name, is_active, sort_order) VALUES ('PromptPay', 1, 1)`)
    .run().lastInsertRowid;

  const app = createApp({ '/api/orders': orderRoutes, '/api/bills': billRoutes });
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  async function newBill(): Promise<string> {
    const order = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-drawer', quantity: 1 }] },
      headers: authHeader,
    });
    assertEqualOrThrow(order.status, 201, 'takeaway order created');
    const bill = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: order.data.order.id },
      headers: authHeader,
    });
    assertEqualOrThrow(bill.status, 201, 'bill generated');
    return bill.data.bill.id;
  }
  async function pay(payments: unknown[], idempotencyKey?: string) {
    const billId = await newBill();
    const res = await api(baseUrl, `/api/bills/${billId}/payments`, {
      method: 'POST',
      body: { payments },
      headers: idempotencyKey ? { ...authHeader, 'Idempotency-Key': idempotencyKey } : authHeader,
    });
    assertEqualOrThrow(res.status, 200, 'payment accepted');
    return { billId, res };
  }

  try {
    await pay([{ method: 'cash', amount: 100 }]);
    await waitForJobs(defaultPrinter, 1);
    assertEqualOrThrow(defaultPrinter.received.length, 1, 'cash payment sends one drawer job');
    assertOrThrow(
      isDrawerOnlyJob(defaultPrinter.received[0]),
      'drawer job is only status probes plus ESC p 0 25 250, no receipt needed',
    );

    await pay([{ method: 'card', amount: 100 }]);
    await pay([{ method: 'custom', payment_method_id: Number(promptPay), amount: 100 }]);
    await settle();
    assertEqualOrThrow(defaultPrinter.received.length, 1, 'unselected methods leave drawer shut');

    const split = await newBill();
    const splitRes = await api(baseUrl, `/api/bills/${split}/payments`, {
      method: 'POST',
      body: {
        payments: [
          { method: 'custom', payment_method_id: Number(promptPay), amount: 60 },
          { method: 'cash', amount: 40 },
        ],
      },
      headers: authHeader,
    });
    assertEqualOrThrow(splitRes.status, 200, 'split payment accepted');
    await waitForJobs(defaultPrinter, 2);
    assertEqualOrThrow(defaultPrinter.received.length, 2, 'split with a cash part opens drawer');

    const replayKey = 'drawer-replay-001';
    const first = await pay([{ method: 'cash', amount: 100 }], replayKey);
    await waitForJobs(defaultPrinter, 3);
    const replay = await api(baseUrl, `/api/bills/${first.billId}/payments`, {
      method: 'POST',
      body: { payments: [{ method: 'cash', amount: 100 }] },
      headers: { ...authHeader, 'Idempotency-Key': replayKey },
    });
    assertEqualOrThrow(replay.status, 200, 'idempotent replay answered');
    await settle();
    assertEqualOrThrow(defaultPrinter.received.length, 3, 'replayed payment does not re-open');

    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active, prints_bills)
       VALUES ('station-cashier', 'Cashier', '[]', 'printer-cashier', 1, 1)`,
    ).run();
    db.prepare(`INSERT INTO station_users (station_id, user_id) VALUES ('station-cashier', ?)`).run(
      userId,
    );
    await pay([{ method: 'cash', amount: 100 }]);
    await waitForJobs(cashierPrinter, 1);
    await settle();
    assertEqualOrThrow(cashierPrinter.received.length, 1, 'staff bill station printer gets pulse');
    assertEqualOrThrow(defaultPrinter.received.length, 3, 'default printer is not pulsed then');

    setSetting('cash_drawer_pulse_enabled', 'false');
    await pay([{ method: 'cash', amount: 100 }]);
    await settle();
    assertEqualOrThrow(cashierPrinter.received.length, 1, 'disabled setting never opens drawer');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await defaultPrinter.close();
    await cashierPrinter.close();
    closeDatabase();
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }
  console.log('All cash drawer pulse checks passed');
  process.exit(0);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});

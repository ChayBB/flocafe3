/**
 * Control Center event outbox: events are queued in their own SQLite file, bounded with info
 * evicted first, and deleted only after the Cloud answers for them. Hooks never throw.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/qr-cloud-event-outbox.test.ts
 */
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');

const originalLoad = Module._load;
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-qr-outbox-test-'));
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
  seedOwnerUser,
  assertOrThrow,
  assertEqualOrThrow,
  resetCounters,
} = require('./helpers/test-setup');
const outbox = require('../main/services/qr-cloud/event-outbox');
const portalEvents = require('../main/services/qr-cloud/portal-events');
const printHealth = require('../main/services/qr-cloud/print-health');
const { cloudSync } = require('../main/services/cloud-sync');

type Sent = {
  event_id: string;
  type: string;
  order_ref?: string;
  correlation_id?: string;
  metadata?: Record<string, unknown>;
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
const pending = () => outbox.portalOutboxStats()?.pending ?? -1;

async function drainAll(): Promise<Sent[]> {
  const sent: Sent[] = [];
  outbox.__setPortalEventSenderForTests(async (batch: { events: Sent[] }) => {
    sent.push(...batch.events);
    return {
      ok: true,
      results: batch.events.map((event) => ({ event_id: event.event_id, result: 'accepted' })),
    };
  });
  while ((await outbox.flushPortalEvents()) > 0) {
    /* drain */
  }
  return sent;
}

async function main() {
  resetCounters();
  const db = initTestDb();
  seedOwnerUser(db);

  outbox.enqueuePortalEvent('order.created', { order_ref: 1 });
  assertEqualOrThrow(
    outbox.portalOutboxStats(),
    null,
    'nothing is queued before the outbox starts',
  );

  outbox.startPortalEventOutbox();
  outbox.stopPortalEventOutbox();
  outbox.startPortalEventOutbox();
  assertOrThrow(
    fs.existsSync(path.join(process.env.FLO_QR_CLOUD_DIR!, 'portal-outbox.db')),
    'outbox has its own file',
  );
  let sent = await drainAll();
  assertEqualOrThrow(
    sent.map((event) => event.type).join(','),
    'pos.started',
    'pos.started is emitted once per process',
  );

  outbox.enqueuePortalEvent('order.created', {
    order_ref: 42,
    message: 'x'.repeat(300),
    metadata: { source: 'qr' },
  });
  outbox.enqueuePortalEvent('printer.job_failed', { metadata: { kind: 'kot' } });
  outbox.enqueuePortalEvent('sync.failed', { metadata: { reason_code: 'offline' } });
  assertEqualOrThrow(pending(), 3, 'three events queued');

  outbox.__setPortalEventSenderForTests(async () => {
    throw Object.assign(new Error('down'), { code: 'offline' });
  });
  let failed = false;
  try {
    await outbox.flushPortalEvents();
  } catch {
    failed = true;
  }
  assertOrThrow(failed, 'a transport failure surfaces to the scheduler');
  assertEqualOrThrow(pending(), 3, 'nothing is deleted when the Cloud did not answer');

  outbox.__setPortalEventSenderForTests(async () => ({ ok: true }));
  failed = false;
  try {
    await outbox.flushPortalEvents();
  } catch {
    failed = true;
  }
  assertOrThrow(failed && pending() === 3, 'a reply without per-event results deletes nothing');

  let batchBody: Sent[] = [];
  outbox.__setPortalEventSenderForTests(async (batch: { v: number; events: Sent[] }) => {
    assertEqualOrThrow(batch.v, 1, 'batch version');
    batchBody = batch.events;
    return {
      ok: true,
      results: [
        { event_id: batch.events[0].event_id, result: 'accepted' },
        { event_id: batch.events[1].event_id, result: 'duplicate' },
        { event_id: batch.events[2].event_id, result: 'rejected', reason: 'unknown_type' },
      ],
    };
  });
  await outbox.flushPortalEvents();
  assertEqualOrThrow(
    pending(),
    0,
    'only the pending queue is cleared after acknowledged and quarantined results',
  );
  assertEqualOrThrow(outbox.portalOutboxStats().rejected, 1, 'rejections are counted');
  outbox.stopPortalEventOutbox();
  outbox.closePortalEventOutbox();
  outbox.startPortalEventOutbox();
  assertEqualOrThrow(
    outbox.portalOutboxStats().quarantined,
    1,
    'explicit rejection survives restart in quarantine',
  );
  const afterRestart = await drainAll();
  assertEqualOrThrow(
    afterRestart[0]?.type,
    'sync.outbox_rejected',
    'the Cloud is notified after restart',
  );
  assertEqualOrThrow(afterRestart[0]?.metadata?.rejected, 1, 'the quarantine count is reported');
  assertOrThrow(
    afterRestart.every((event) => event.event_id !== batchBody[2].event_id),
    'rejected events are not replayed automatically',
  );
  assertEqualOrThrow(batchBody[0].order_ref, '42', 'order ref is a string');
  assertEqualOrThrow(
    (batchBody[0] as { message?: string }).message?.length,
    200,
    'message is capped',
  );
  assertOrThrow(
    !('tenant_id' in batchBody[0]) && !('branch_id' in batchBody[0]),
    'the POS never sends tenant or branch',
  );

  outbox.enqueuePortalEvent('order.created', { order_ref: 'partial' });
  outbox.enqueuePortalEvent('order.created', { order_ref: 'unsent' });
  const sentIds = new Map<string, string>();
  outbox.__setPortalEventSenderForTests(async ({ events }: { events: Sent[] }) => {
    events.forEach((event) => sentIds.set(event.order_ref!, event.event_id));
    return {
      ok: true,
      results: [
        { event_id: sentIds.get('partial'), result: 'accepted' },
        { event_id: 'unknown', result: 'accepted' },
      ],
    };
  });
  failed = false;
  try {
    await outbox.flushPortalEvents();
  } catch {
    failed = true;
  }
  assertOrThrow(
    failed && pending() === 1,
    'only confirmed events in the batch leave an incomplete reply',
  );
  assertEqualOrThrow(
    (await drainAll())[0].event_id,
    sentIds.get('unsent'),
    'unanswered event retries with the same id',
  );

  for (let n = 0; n < 100; n += 1)
    outbox.enqueuePortalEvent('order.created', { message: 'ก'.repeat(200) });
  outbox.__setPortalEventSenderForTests(async (batch: { events: Sent[] }) => {
    assertOrThrow(
      Buffer.byteLength(JSON.stringify(batch)) <= 65_536,
      'each batch fits the Cloud byte limit',
    );
    return {
      ok: true,
      results: batch.events.map(({ event_id }) => ({ event_id, result: 'accepted' })),
    };
  });
  while ((await outbox.flushPortalEvents()) > 0) {
    /* drain */
  }
  assertEqualOrThrow(pending(), 0, 'multi-byte events drain across byte-bounded batches');

  outbox.enqueuePortalEvent('payment.failed', { metadata: { reason_code: 'x' } });
  for (let n = 0; n < outbox.OUTBOX_MAX_ROWS + 4; n += 1)
    outbox.enqueuePortalEvent('order.created', { order_ref: n });
  assertEqualOrThrow(pending(), outbox.OUTBOX_MAX_ROWS, 'the outbox stays bounded');
  sent = await drainAll();
  assertOrThrow(
    sent.some((event) => event.type === 'payment.failed'),
    'a warning or error event survives eviction',
  );
  assertEqualOrThrow(
    sent.filter((event) => event.order_ref === '0').length,
    0,
    'the oldest info event was evicted first',
  );
  const dropped = sent.find((event) => event.type === 'sync.outbox_dropped');
  assertEqualOrThrow(
    dropped?.metadata?.dropped,
    5,
    'evictions are reported once as sync.outbox_dropped',
  );

  assertEqualOrThrow(
    portalEvents.portalEventForOrderChange('order.preparing'),
    'kitchen.started',
    'preparing maps to kitchen.started',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForOrderChange('order.item_refunded'),
    null,
    'refund notifications come from the committed refund route',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForOrderChange('order.updated'),
    null,
    'routine updates are not events',
  );
  const failure = (operation: string, classification = 'unexpected_failure') => ({
    capture_point: 'cp',
    reason_code: 'rc',
    operation,
    stage: 'st',
    classification,
    outcome: 'unknown',
    facts: {},
  });
  assertEqualOrThrow(
    portalEvents.portalEventForFailure(failure('payment.create'))?.type,
    'payment.failed',
    'payment failure',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForFailure(failure('order.create'))?.type,
    'order.failed',
    'order failure',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForFailure(failure('cash.session.open'))?.type,
    'pos.operation_failed',
    'other failure',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForFailure(failure('order.create', 'expected_rejection')),
    null,
    'expected rejections are skipped',
  );
  assertEqualOrThrow(
    portalEvents.portalEventForFailure(failure('printer.print')),
    null,
    'print failures use the print hook',
  );

  portalEvents.installPortalEventHooks();
  portalEvents.installPortalEventHooks();
  cloudSync.recordOrderChanged(77, 'order.preparing');
  cloudSync.recordOrderChanged(77, 'order.updated');
  cloudSync.captureOperationFailure({
    capture_point: 'fc.backend.order.create.server_error',
    outcome: 'unknown',
  });
  cloudSync.captureOperationFailure({ capture_point: 'not-registered', outcome: 'unknown' });
  printHealth.__resetPrintHealthForTests();
  printHealth.notePrintOutcome('kot', true);
  printHealth.notePrintOutcome('kot', false, 'timeout');
  printHealth.notePrintOutcome('kot', true);
  await tick();
  sent = await drainAll();
  const types = sent.map((event) => event.type);
  assertEqualOrThrow(
    types.filter((type) => type === 'kitchen.started').length,
    1,
    'hooks install once and fire with Cloud Sync off',
  );
  assertEqualOrThrow(
    sent.find((event) => event.type === 'kitchen.started')?.metadata?.standard_minutes,
    20,
    'kitchen standard minutes travel with the event',
  );
  assertEqualOrThrow(
    types.filter((type) => type === 'order.failed').length,
    1,
    'registered unexpected failure becomes order.failed',
  );
  assertEqualOrThrow(
    types.filter((type) => type === 'printer.job_failed').length,
    1,
    'print failure reported',
  );
  assertEqualOrThrow(
    types.filter((type) => type === 'printer.job_sent').length,
    1,
    'only the recovering print success is reported',
  );

  portalEvents.uninstallPortalEventHooks();
  outbox.stopPortalEventOutbox();
  outbox.enqueuePortalEvent('order.created', { order_ref: 1 });
  assertEqualOrThrow(pending(), 0, 'a stopped outbox accepts nothing');

  outbox.startPortalEventOutbox();
  outbox.closePortalEventOutbox();
  fs.writeFileSync(path.join(tempRoot, 'blocker'), '');
  process.env.FLO_QR_CLOUD_DIR = path.join(tempRoot, 'blocker', 'nested');
  let threw = false;
  try {
    outbox.enqueuePortalEvent('order.created', { order_ref: 2 });
  } catch {
    threw = true;
  }
  assertOrThrow(!threw, 'enqueue never throws when the outbox file cannot be opened');

  outbox.__resetPortalEventOutboxForTests();
  outbox.__setPortalEventSenderForTests(null);
  console.log('qr-cloud event outbox: all assertions passed');
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);

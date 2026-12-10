/**
 * Operational events for the Cloud Control Center, kept in their own SQLite file beside the QR
 * inbox. Enqueue is synchronous, bounded and never throws, so order, KOT, KDS and payment paths
 * are never blocked by monitoring; acknowledged rows are removed and rejected rows are quarantined.
 */

import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { postConnectorEvents } from './client';
import { readConfig, readConnectorSetting } from './config';
import { inboxDirectory } from './inbox';
import { readApprovedCa } from './tls';

export const OUTBOX_MAX_ROWS = 5_000;
const BATCH_SIZE = 100;
const BATCH_BYTES = 65_536;
const MAX_EVENT_BYTES = 8_192;
const MAX_QUARANTINED_ROWS = 500;
const IDLE_MS = 10_000;
const DRAIN_MS = 1_000;
const MAX_BACKOFF_MS = 300_000;
const UNSUPPORTED_MS = 3_600_000;

const INFO_TYPES = new Set([
  'pos.started',
  'order.created',
  'order.completed',
  'kitchen.started',
  'kitchen.ready',
  'kitchen.served',
  'printer.job_sent',
  'qr.order_acked',
  'sync.recovered',
]);

export interface PortalEventFields {
  order_ref?: string | number | null;
  bill_ref?: string | number | null;
  correlation_id?: string | null;
  message?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}

type Sender = (batch: { v: 1; events: unknown[] }) => Promise<unknown>;

let db: Database.Database | null = null;
let dbPath = '';
let accepting = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
let failures = 0;
let flushing = false;
let startedEmitted = false;
let lastResult: { at: string; ok: boolean; code?: string; sent?: number } | null = null;
let senderOverride: Sender | null = null;

function open(): Database.Database {
  const target = path.join(inboxDirectory(), 'portal-outbox.db');
  if (db && dbPath === target) return db;
  closePortalEventOutbox();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const opened = new Database(target);
  try {
    opened.pragma('journal_mode = WAL');
    opened.pragma('busy_timeout = 2000');
    opened.exec(`
      CREATE TABLE IF NOT EXISTS events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        priority INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_evict ON events (priority, seq);
      CREATE TABLE IF NOT EXISTS rejected_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        event_id TEXT NOT NULL UNIQUE,
        body TEXT NOT NULL,
        reason TEXT NOT NULL,
        rejected_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
    `);
  } catch (error) {
    opened.close();
    throw error;
  }
  db = opened;
  dbPath = target;
  return opened;
}

function bump(handle: Database.Database, key: string, by: number) {
  handle
    .prepare(
      'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = value + excluded.value',
    )
    .run(key, by);
}

const ref = (value: string | number | null | undefined) =>
  value === null || value === undefined ? undefined : String(value).slice(0, 80);

/** Queues one event. Drops silently when the outbox is not running or the file is unavailable. */
export function enqueuePortalEvent(
  type: string,
  fields: PortalEventFields = {},
  at = Date.now(),
): void {
  if (!accepting) return;
  try {
    const handle = open();
    const eventId = randomUUID();
    const body = JSON.stringify({
      event_id: eventId,
      type,
      occurred_at: new Date(at).toISOString(),
      order_ref: ref(fields.order_ref),
      bill_ref: ref(fields.bill_ref),
      correlation_id: ref(fields.correlation_id),
      message: fields.message ? fields.message.slice(0, 200) : undefined,
      metadata: fields.metadata,
    });
    handle.transaction(() => {
      if (Buffer.byteLength(body) > MAX_EVENT_BYTES) {
        bump(handle, 'dropped', 1);
        return;
      }
      handle
        .prepare('INSERT INTO events (event_id, priority, created_at, body) VALUES (?, ?, ?, ?)')
        .run(eventId, INFO_TYPES.has(type) ? 0 : 1, at, body);
      const { count } = handle.prepare('SELECT count(*) AS count FROM events').get() as {
        count: number;
      };
      if (count > OUTBOX_MAX_ROWS) {
        const excess = count - OUTBOX_MAX_ROWS;
        handle
          .prepare(
            'DELETE FROM events WHERE seq IN (SELECT seq FROM events ORDER BY priority, seq LIMIT ?)',
          )
          .run(excess);
        bump(handle, 'dropped', excess);
      }
    })();
  } catch {
    // Monitoring must never interrupt the operation that produced the event.
  }
}

/** Defers the enqueue past the current request so the caller's response is not delayed. */
export function emitPortalEvent(type: string, fields: PortalEventFields = {}): void {
  if (!accepting) return;
  const at = Date.now();
  setImmediate(() => enqueuePortalEvent(type, fields, at));
}

export function portalOutboxStats(): {
  pending: number;
  oldest_s: number;
  dropped: number;
  rejected: number;
  quarantined: number;
  quarantine_evicted: number;
} | null {
  if (!db) return null;
  try {
    const row = db
      .prepare('SELECT count(*) AS pending, min(created_at) AS oldest FROM events')
      .get() as { pending: number; oldest: number | null };
    const meta = Object.fromEntries(
      (db.prepare('SELECT key, value FROM meta').all() as { key: string; value: number }[]).map(
        (r) => [r.key, r.value],
      ),
    );
    return {
      pending: row.pending,
      oldest_s: row.oldest ? Math.max(0, Math.floor((Date.now() - row.oldest) / 1000)) : 0,
      dropped: meta.dropped ?? 0,
      rejected: meta.rejected ?? 0,
      quarantined: (
        db.prepare('SELECT count(*) AS count FROM rejected_events').get() as { count: number }
      ).count,
      quarantine_evicted: meta.quarantine_evicted ?? 0,
    };
  } catch {
    return null;
  }
}

function defaultSender(): Sender | null {
  const config = readConfig();
  const token = readConnectorSetting();
  if (!config.enabled || config.mode !== 'integrated' || !config.cloudUrl || !token) return null;
  return (batch) =>
    postConnectorEvents(
      {
        config,
        token,
        caPem: readApprovedCa()?.pem ?? null,
        signal: AbortSignal.timeout(config.timeoutMs),
      },
      batch,
    );
}

function schedule(at: number, delay: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void flush(at), delay);
}

type PendingEvent = { event_id: string; body: string };
type BatchResult = { event_id?: unknown; result?: unknown; reason?: unknown };

function queueOutboxNotice(handle: Database.Database, key: string, type: string, metric: string) {
  const { count } = handle.prepare('SELECT count(*) AS count FROM events').get() as {
    count: number;
  };
  if (count >= OUTBOX_MAX_ROWS) return;
  const value =
    (
      handle.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
        | { value: number }
        | undefined
    )?.value ?? 0;
  if (value <= 0) return;
  const at = Date.now();
  const eventId = randomUUID();
  handle
    .prepare('INSERT INTO events (event_id, priority, created_at, body) VALUES (?, 2, ?, ?)')
    .run(
      eventId,
      at,
      JSON.stringify({
        event_id: eventId,
        type,
        occurred_at: new Date(at).toISOString(),
        metadata: { [metric]: value },
      }),
    );
  handle.prepare('UPDATE meta SET value = 0 WHERE key = ?').run(key);
}

function quarantine(handle: Database.Database, row: PendingEvent, reason: string, notify: boolean) {
  const inserted = handle
    .prepare(
      'INSERT OR IGNORE INTO rejected_events (event_id, body, reason, rejected_at) VALUES (?, ?, ?, ?)',
    )
    .run(row.event_id, row.body, reason, Date.now());
  if (!inserted.changes) return;
  bump(handle, 'rejected', 1);
  if (notify) bump(handle, 'rejected_pending', 1);
}

function limitQuarantine(handle: Database.Database) {
  const { changes } = handle
    .prepare(`
    DELETE FROM rejected_events
    WHERE seq IN (SELECT seq FROM rejected_events ORDER BY seq DESC LIMIT -1 OFFSET ?)`)
    .run(MAX_QUARANTINED_ROWS);
  if (changes) bump(handle, 'quarantine_evicted', changes);
}

/** Removes acknowledged rows and quarantines explicit refusals. Unanswered rows remain queued. */
export async function flushPortalEvents(at = generation): Promise<number> {
  if (flushing || !db) return 0;
  const send = senderOverride ?? defaultSender();
  if (!send) return 0;
  flushing = true;
  try {
    const handle = db;
    const remove = handle.prepare('DELETE FROM events WHERE event_id = ?');
    const candidates = handle.transaction(() => {
      queueOutboxNotice(handle, 'dropped', 'sync.outbox_dropped', 'dropped');
      queueOutboxNotice(handle, 'rejected_pending', 'sync.outbox_rejected', 'rejected');
      return handle
        .prepare('SELECT event_id, body FROM events ORDER BY seq LIMIT ?')
        .all(BATCH_SIZE) as PendingEvent[];
    })();
    const rows: (PendingEvent & { event: { type?: string } })[] = [];
    const envelopeBytes = Buffer.byteLength('{"v":1,"events":[]}');
    let bytes = envelopeBytes;
    for (const row of candidates) {
      const size = Buffer.byteLength(row.body) + 1;
      let event: { event_id?: string; type?: string } | null = null;
      try {
        event = JSON.parse(row.body);
      } catch {}
      const tooLarge = envelopeBytes + size > BATCH_BYTES;
      if (tooLarge || event?.event_id !== row.event_id) {
        handle.transaction(() => {
          quarantine(handle, row, tooLarge ? 'too_large' : 'invalid_body', true);
          limitQuarantine(handle);
          remove.run(row.event_id);
        })();
        continue;
      }
      if (bytes + size > BATCH_BYTES) break;
      rows.push({ ...row, event });
      bytes += size;
    }
    if (!rows.length) return 0;
    const reply = (await send({ v: 1, events: rows.map(({ event }) => event) })) as {
      ok?: boolean;
      results?: BatchResult[];
    } | null;
    if (at !== generation || handle !== db) return 0;
    if (reply?.ok !== true || !Array.isArray(reply.results))
      throw Object.assign(new Error('bad_response'), { code: 'bad_response' });

    const results = new Map<string, BatchResult | null>();
    for (const result of reply.results) {
      if (typeof result?.event_id !== 'string') continue;
      results.set(result.event_id, results.has(result.event_id) ? null : result);
    }
    let unanswered = false;
    handle.transaction(() => {
      for (const row of rows) {
        const answer = results.get(row.event_id);
        if (answer?.result === 'accepted' || answer?.result === 'duplicate')
          remove.run(row.event_id);
        else if (answer?.result === 'rejected') {
          const reason =
            typeof answer.reason === 'string' && /^[a-z_]{1,40}$/.test(answer.reason)
              ? answer.reason
              : 'rejected';
          const notice =
            row.event.type === 'sync.outbox_rejected' || row.event.type === 'sync.outbox_dropped';
          quarantine(handle, row, reason, !notice);
          remove.run(row.event_id);
        } else unanswered = true;
      }
      limitQuarantine(handle);
    })();
    if (unanswered)
      throw Object.assign(new Error('incomplete_response'), { code: 'incomplete_response' });
    return rows.length;
  } finally {
    flushing = false;
  }
}

async function flush(at: number): Promise<void> {
  if (at !== generation) return;
  try {
    const sent = await flushPortalEvents(at);
    if (at !== generation) return;
    failures = 0;
    lastResult = { at: new Date().toISOString(), ok: true, sent };
    schedule(at, sent > 0 && (portalOutboxStats()?.pending ?? 0) > 0 ? DRAIN_MS : IDLE_MS);
  } catch (error) {
    if (at !== generation) return;
    failures += 1;
    const detail = (error as { detail?: string; code?: string }) ?? {};
    lastResult = { at: new Date().toISOString(), ok: false, code: detail.code ?? 'error' };
    // A Cloud without the events route answers 404: keep the queue and retry hourly.
    const unsupported = detail.detail === 'HTTP 404';
    const backoff = Math.min(MAX_BACKOFF_MS, 5_000 * 2 ** Math.min(failures, 6));
    schedule(at, unsupported ? UNSUPPORTED_MS : backoff + Math.floor(Math.random() * 5_000));
  }
}

export function startPortalEventOutbox(): void {
  generation += 1;
  failures = 0;
  try {
    open();
    accepting = true;
  } catch {
    accepting = false;
    return;
  }
  if (!startedEmitted) {
    startedEmitted = true;
    enqueuePortalEvent('pos.started');
  }
  schedule(generation, 3_000);
}

export function stopPortalEventOutbox(): void {
  generation += 1;
  accepting = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

export function closePortalEventOutbox(): void {
  try {
    db?.close();
  } catch {
    // Already closed.
  }
  db = null;
  dbPath = '';
}

export function portalOutboxStatus() {
  return {
    accepting,
    failures,
    last: lastResult,
    running: timer !== null,
    stats: portalOutboxStats(),
  };
}

export function __setPortalEventSenderForTests(sender: Sender | null): void {
  senderOverride = sender;
}

export function __resetPortalEventOutboxForTests(): void {
  stopPortalEventOutbox();
  closePortalEventOutbox();
  startedEmitted = false;
  lastResult = null;
}

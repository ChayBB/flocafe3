import { getDatabase, now } from '../../db';
import { guestSearchWords } from '../staff-ordering';
import { recordRecommendationEvents, smartMenuPayload } from '../smart-menu';
import {
  connectorRecommendationEvents,
  connectorSmartMenu,
  QrCloudClientError,
  type ConnectorSmartMenuBody,
} from './client';
import { readConnectorSetting, type QrCloudConfig } from './config';
import { readApprovedCa } from './tls';

const READ_EVERY_MS = 30_000;
const FAILURE_RETRY_MS = 60_000;
const UNSUPPORTED_RETRY_MS = 60 * 60_000;
const PULL_EVERY_MS = 60_000;
export const EVENT_CURSOR_KEY = 'qr_cloud_recommendation_event_cursor';

let synced: string | null = null;
let retry: { key: string; at: number } | null = null;
let running: Promise<void> | null = null;
let cached: { at: number; body: ConnectorSmartMenuBody } | null = null;
let pullAt = 0;

export function __resetSmartMenuSyncForTests(): void {
  synced = null;
  retry = null;
  running = null;
  cached = null;
  pullAt = 0;
}

/** A catalog publish adds rows without badges, so the next poll pushes them again. */
export function markSmartMenuUnsynced(): void {
  synced = null;
  retry = null;
  cached = null;
}

/** Badges per POS item and the suggestion data for the Cloud QR page; no sales figures. */
export function readCloudSmartMenu(includeLocalWords = false): ConnectorSmartMenuBody {
  const db = getDatabase();
  const payload = smartMenuPayload(db, 'qr');
  const { badges, ...meta } = payload;
  const words = includeLocalWords ? guestSearchWords(db) : [];
  return {
    badges: Object.entries(badges)
      .map(([pos_product_id, badge]) => ({ pos_product_id, badge }))
      .sort((a, b) => (a.pos_product_id < b.pos_product_id ? -1 : 1)),
    meta: words.length ? { ...meta, search_words: words } : meta,
  };
}

function connectorOptions(config: QrCloudConfig, signal: AbortSignal) {
  return {
    config,
    token: readConnectorSetting(),
    caPem: readApprovedCa()?.pem,
    signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]),
  };
}

/** Pushes badges and suggestion data when they differ from what the Cloud last accepted. */
export function syncCloudSmartMenu(
  config: QrCloudConfig,
  signal: AbortSignal,
  nowMs = Date.now(),
): Promise<void> {
  if (running) return running;
  if (!cached || nowMs - cached.at >= READ_EVERY_MS)
    cached = { at: nowMs, body: readCloudSmartMenu() };
  const body = cached.body;
  const key = `${config.cloudUrl}|${JSON.stringify(body)}`;
  if (key === synced || (retry?.key === key && nowMs < retry.at)) return Promise.resolve();
  running = connectorSmartMenu(connectorOptions(config, signal), body)
    .then(() => {
      synced = key;
      retry = null;
    })
    .catch((error) => {
      const unsupported = error instanceof QrCloudClientError && error.detail === 'HTTP 404';
      retry = { key, at: nowMs + (unsupported ? UNSUPPORTED_RETRY_MS : FAILURE_RETRY_MS) };
      throw error;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

interface CloudEventRow {
  seq: string;
  table_session_id: string;
  event_id: string;
  kind: string;
  recommendation_id: string | null;
  recommendation_type: string | null;
  rule_id: string | null;
  source_product_id: string | null;
  target_product_id: string | null;
  occurred_at: string;
}

function storeStamp(value: string): string | undefined {
  const time = Date.parse(value);
  return Number.isFinite(time)
    ? new Date(time).toISOString().replace('T', ' ').slice(0, 19)
    : undefined;
}

/** Copies guest suggestion events from the Cloud; the stored cursor makes a retry safe. */
export async function pullCloudRecommendationEvents(
  config: QrCloudConfig,
  signal: AbortSignal,
  nowMs = Date.now(),
): Promise<number> {
  if (nowMs < pullAt) return 0;
  pullAt = nowMs + PULL_EVERY_MS;
  const db = getDatabase();
  const cursorRow = db.prepare('SELECT value FROM settings WHERE key = ?').get(EVENT_CURSOR_KEY) as
    | { value: string | null }
    | undefined;
  const after = Number(cursorRow?.value) || 0;
  let response: unknown;
  try {
    response = await connectorRecommendationEvents(connectorOptions(config, signal), after);
  } catch (error) {
    if (error instanceof QrCloudClientError && error.detail === 'HTTP 404') {
      pullAt = nowMs + UNSUPPORTED_RETRY_MS;
    }
    throw error;
  }
  const events = (response as { events?: CloudEventRow[] } | null)?.events;
  if (!Array.isArray(events) || !events.length) return 0;
  const last = Math.max(...events.map((event) => Number(event.seq) || 0));
  db.transaction(() => {
    recordRecommendationEvents(
      db,
      events.map((event) => ({
        event_id: event.event_id,
        kind: event.kind,
        recommendation_id: event.recommendation_id ?? undefined,
        recommendation_type: event.recommendation_type ?? undefined,
        rule_id: event.rule_id ?? undefined,
        source_product_id: event.source_product_id ?? undefined,
        target_product_id: event.target_product_id ?? undefined,
        session_key: `cloud:${event.table_session_id}`,
        surface: 'cloud_qr',
        occurred_at: storeStamp(event.occurred_at),
      })),
      'cloud',
      null,
    );
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    ).run(EVENT_CURSOR_KEY, String(last), now());
  })();
  if (events.length >= 200) pullAt = 0;
  return events.length;
}

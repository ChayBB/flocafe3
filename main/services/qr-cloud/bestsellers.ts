import { getDatabase } from '../../db';
import { activeBestsellerRunId, bestsellerMenuPayload } from '../bestseller';
import { connectorBestsellers, QrCloudClientError, type ConnectorBestsellersBody } from './client';
import { readConnectorSetting, type QrCloudConfig } from './config';
import { readApprovedCa } from './tls';

const FAILURE_RETRY_MS = 60_000;
const UNSUPPORTED_RETRY_MS = 60 * 60_000;

let synced: string | null = null;
let retry: { key: string; at: number } | null = null;
let running: Promise<void> | null = null;

export function __resetBestsellerSyncForTests(): void {
  synced = null;
  retry = null;
  running = null;
}

/** A catalog publish adds rows without ranks, so the next poll pushes the ranks again. */
export function markBestsellersUnsynced(): void {
  synced = null;
  retry = null;
}

/** Ranks and badge look for the Cloud QR menu; no badge and no ranks while QR menus hide it. */
export function readCloudBestsellers(): ConnectorBestsellersBody {
  const db = getDatabase();
  const payload = bestsellerMenuPayload(db, 'qr');
  if (!payload) return { badge: null, items: [] };
  return {
    badge: {
      style: payload.badge.style,
      label_th: payload.badge.label_th,
      label_en: payload.badge.label_en,
    },
    items: Object.entries(payload.ranks)
      .map(([pos_product_id, rank]) => ({ pos_product_id, rank }))
      .sort((a, b) => (a.pos_product_id < b.pos_product_id ? -1 : 1)),
  };
}

/**
 * Pushes the active ranking to the Cloud when it differs from what the Cloud last accepted.
 * A Cloud without the endpoint is asked again after an hour; the POS keeps working either way.
 */
export function syncCloudBestsellers(
  config: QrCloudConfig,
  signal: AbortSignal,
  now = Date.now(),
): Promise<void> {
  if (running) return running;
  const body = readCloudBestsellers();
  const key = [
    config.cloudUrl,
    activeBestsellerRunId(getDatabase()) ?? '',
    JSON.stringify(body),
  ].join('|');
  if (key === synced || (retry?.key === key && now < retry.at)) return Promise.resolve();
  running = connectorBestsellers(
    {
      config,
      token: readConnectorSetting(),
      caPem: readApprovedCa()?.pem,
      signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]),
    },
    body,
  )
    .then(() => {
      synced = key;
      retry = null;
    })
    .catch((error) => {
      const unsupported = error instanceof QrCloudClientError && error.detail === 'HTTP 404';
      retry = { key, at: now + (unsupported ? UNSUPPORTED_RETRY_MS : FAILURE_RETRY_MS) };
      throw error;
    })
    .finally(() => {
      running = null;
    });
  return running;
}

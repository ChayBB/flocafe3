import { postConnectorLocalOrders, readConnectorMenuIds } from './client';
import { readConfig, readConnectorSetting } from './config';
import { openInbox } from './inbox';
import { readApprovedCa } from './tls';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const BATCH = 50;
const PENDING_MS = 30_000;
const IDLE_MS = 5 * 60_000;
const MENU_IDS_MS = 10 * 60_000;
const MAX_BACKOFF_MS = 30 * 60_000;

export interface LocalOrderRecord {
  client_key: string;
  pos_table_id: string;
  request_hash: string;
  items: { menu_item_id: string; quantity: number }[];
  note?: string;
  total_satang: number;
}

export interface CloudMenuIds {
  revision: string;
  revisionHash: string;
  ids: Map<string, string>;
}

let lastSuccessAt: string | null = null;
let lastError: string | null = null;
let menuIdsAt = 0;

function cloudUrl(): string | null {
  const config = readConfig();
  return config.mode === 'integrated' && config.cloudUrl ? config.cloudUrl : null;
}

function connectorOptions() {
  const config = readConfig();
  return {
    config,
    token: readConnectorSetting(),
    caPem: readApprovedCa()?.pem,
    signal: AbortSignal.timeout(config.timeoutMs),
  };
}

/** The Cloud's ids for the menu it last published, so the gateway can serve the same ids. */
export function readCloudMenuIds(): CloudMenuIds | null {
  const url = cloudUrl();
  if (!url) return null;
  const row = openInbox()
    .prepare('SELECT revision, revision_hash, ids FROM cloud_menu_ids WHERE cloud_url = ?')
    .get(url) as { revision: string; revision_hash: string; ids: string } | undefined;
  if (!row) return null;
  try {
    return {
      revision: row.revision,
      revisionHash: row.revision_hash,
      ids: new Map(Object.entries(JSON.parse(row.ids) as Record<string, string>)),
    };
  } catch {
    return null;
  }
}

export async function refreshCloudMenuIds(): Promise<boolean> {
  const url = cloudUrl();
  if (!url) return false;
  const body = (await readConnectorMenuIds(connectorOptions())) as {
    revision?: unknown;
    revision_hash?: unknown;
    items?: unknown;
  } | null;
  if (
    typeof body?.revision !== 'string' ||
    !UUID.test(body.revision) ||
    typeof body.revision_hash !== 'string' ||
    !/^[a-f0-9]{64}$/.test(body.revision_hash) ||
    !Array.isArray(body.items)
  ) {
    return false;
  }
  const ids: Record<string, string> = {};
  for (const item of body.items as { external_id?: unknown; id?: unknown }[]) {
    if (
      typeof item?.external_id === 'string' &&
      typeof item.id === 'string' &&
      UUID.test(item.id)
    ) {
      ids[item.external_id] = item.id.toLowerCase();
    }
  }
  openInbox()
    .prepare(
      `INSERT INTO cloud_menu_ids (cloud_url, revision, revision_hash, ids) VALUES (?, ?, ?, ?)
       ON CONFLICT (cloud_url) DO UPDATE SET revision = excluded.revision,
         revision_hash = excluded.revision_hash, ids = excluded.ids, fetched_at = datetime('now')`,
    )
    .run(url, body.revision.toLowerCase(), body.revision_hash, JSON.stringify(ids));
  menuIdsAt = Date.now();
  return true;
}

/** Remembers a gateway order for the Cloud. Never throws: the order is already placed. */
export function queueLocalOrder(record: LocalOrderRecord): void {
  try {
    const url = cloudUrl();
    if (!url) return;
    openInbox()
      .prepare(
        'INSERT OR IGNORE INTO local_order_sync (cloud_url, client_key, payload) VALUES (?, ?, ?)',
      )
      .run(url, record.client_key, JSON.stringify(record));
    if (active && timer) {
      clearTimeout(timer);
      timer = setTimeout(tick, 2000);
      timer.unref?.();
    }
  } catch (error) {
    console.warn('[Local QR] Could not queue the order for the Cloud:', error);
  }
}

/** Sends waiting gateway orders; returns how many the Cloud stored or already had. */
export async function syncLocalOrders(now = Date.now()): Promise<number> {
  const url = cloudUrl();
  if (!url || !readConfig().enabled) return 0;
  const inbox = openInbox();
  const rows = inbox
    .prepare(
      `SELECT client_key, payload, attempts FROM local_order_sync
       WHERE cloud_url = ? AND state = 'pending' AND retry_at <= ? ORDER BY created_at LIMIT ?`,
    )
    .all(url, now, BATCH) as { client_key: string; payload: string; attempts: number }[];
  if (!rows.length) return 0;
  let response: { results?: { client_key?: unknown; status?: unknown; code?: unknown }[] } | null;
  try {
    response = (await postConnectorLocalOrders(
      connectorOptions(),
      rows.map((row) => JSON.parse(row.payload)),
    )) as typeof response;
  } catch (error) {
    lastError = (error as { code?: string }).code ?? 'failed';
    const retry = inbox.prepare(
      `UPDATE local_order_sync SET attempts = attempts + 1, retry_at = ?, last_error = ?
       WHERE cloud_url = ? AND client_key = ?`,
    );
    for (const row of rows) {
      const backoff = Math.min(MAX_BACKOFF_MS, PENDING_MS * 2 ** Math.min(row.attempts, 10));
      retry.run(now + backoff, lastError, url, row.client_key);
    }
    return 0;
  }
  let done = 0;
  const remove = inbox.prepare(
    'DELETE FROM local_order_sync WHERE cloud_url = ? AND client_key = ?',
  );
  const reject = inbox.prepare(
    `UPDATE local_order_sync SET state = 'rejected', last_error = ? WHERE cloud_url = ? AND client_key = ?`,
  );
  for (const result of response?.results ?? []) {
    if (typeof result?.client_key !== 'string') continue;
    if (result.status === 'stored' || result.status === 'duplicate') {
      remove.run(url, result.client_key);
      done++;
    } else if (result.status === 'rejected') {
      reject.run(
        typeof result.code === 'string' ? result.code : 'rejected',
        url,
        result.client_key,
      );
    }
  }
  lastSuccessAt = new Date(now).toISOString();
  lastError = null;
  return done;
}

export function localOrderSyncStatus() {
  const url = cloudUrl();
  const counts = url
    ? (openInbox()
        .prepare(
          `SELECT sum(state = 'pending') AS pending, sum(state = 'rejected') AS rejected
           FROM local_order_sync WHERE cloud_url = ?`,
        )
        .get(url) as { pending: number | null; rejected: number | null })
    : { pending: 0, rejected: 0 };
  return {
    available: url !== null,
    pending: counts.pending ?? 0,
    rejected: counts.rejected ?? 0,
    last_success_at: lastSuccessAt,
    last_error: lastError,
    menu_ids_ready: readCloudMenuIds() !== null,
  };
}

let timer: NodeJS.Timeout | null = null;
let active = false;

async function tick(): Promise<void> {
  let pending = false;
  try {
    if (cloudUrl() && readConfig().enabled) {
      if (Date.now() - menuIdsAt > MENU_IDS_MS) {
        menuIdsAt = Date.now();
        await refreshCloudMenuIds().catch(() => false);
      }
      await syncLocalOrders();
      pending = localOrderSyncStatus().pending > 0;
    }
  } catch (error) {
    console.warn('[Local QR] Cloud order sync failed:', error);
  }
  if (!active) return;
  timer = setTimeout(tick, pending ? PENDING_MS : IDLE_MS);
  timer.unref?.();
}

/** Sends waiting orders every 30 s while any wait, and refreshes the Cloud menu ids every 10 min. */
export function startLocalOrderSync(): void {
  stopLocalOrderSync();
  active = true;
  timer = setTimeout(tick, 3000);
  timer.unref?.();
}

export function stopLocalOrderSync(): void {
  active = false;
  if (timer) clearTimeout(timer);
  timer = null;
}

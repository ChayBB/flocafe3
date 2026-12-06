import {
  dayBoundsInTimezone,
  getDatabase,
  parseDbTimestamp,
  tenantBusinessDayStartTime,
} from '../../db';
import { businessDateForInstant } from '../../../shared/business-date';
import { resolveExportTimezone } from '../daily-sales-export';
import { getTenantCurrency } from '../refund';
import { KITCHEN_ON_TIME_MINUTES } from '../owner-metrics';
import { publishBusinessLive, QrCloudClientError } from './client';
import { readConnectorSetting, type QrCloudConfig } from './config';
import { readApprovedCa } from './tls';

const MAX_ORDERS = 60;
const MAX_ITEMS = 25;
const ACTIVE = "('pending','preparing','ready','served')";
const WAITING = "('pending','preparing','ready')";
const stamp = (value: string | null) => {
  const date = value ? parseDbTimestamp(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const text = (value: string | null) => value?.slice(0, 160) ?? null;

export function buildBusinessLive(now: Date = new Date()) {
  const db = getDatabase();
  const timezone = resolveExportTimezone(db);
  const startTime = tenantBusinessDayStartTime(db);
  const date = businessDateForInstant({ instant: now, timezone, startTime });
  const [start] = dayBoundsInTimezone(date, timezone, startTime);
  const captured_at = now.toISOString();
  const deadline = new Date(now.getTime() - KITCHEN_ON_TIME_MINUTES * 60_000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ');
  const rows = db
    .prepare(`
    SELECT o.id, o.order_number, o.status, o.type, o.online_platform, o.total, o.created_at, o.updated_at,
      o.cooking_started_at, o.ready_at, o.served_at, o.completed_at, o.cancelled_at,
      t.number AS table_number, u.name AS staff,
      (SELECT CASE
        WHEN count(*) = 0 THEN 'unknown'
        WHEN sum(CASE WHEN b.balance > 0 AND b.payment_status IN ('unpaid','partial','partially_paid') THEN 1 ELSE 0 END) > 0 THEN 'unpaid'
        WHEN count(*) = count(b.paid_at) THEN 'paid' ELSE 'unknown' END FROM bills b WHERE b.order_id = o.id) AS payment,
      (SELECT max(b.paid_at) FROM bills b WHERE b.order_id = o.id) AS paid_at
    FROM orders o LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN users u ON u.id = o.user_id
    WHERE o.status IN ${ACTIVE} OR o.created_at >= ? OR o.updated_at >= ?
      OR (o.release_status = 'released' AND o.status <> 'cancelled' AND EXISTS (
        SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.requires_kitchen = 1 AND oi.status IN ${WAITING}))
    ORDER BY CASE WHEN o.status IN ${ACTIVE} THEN 0 ELSE 1 END, o.updated_at DESC, o.id DESC LIMIT ?`)
    .all(start, start, MAX_ORDERS + 1) as {
    id: number;
    order_number: string;
    status: string;
    type: string;
    online_platform: string | null;
    total: number;
    created_at: string;
    updated_at: string | null;
    cooking_started_at: string | null;
    ready_at: string | null;
    served_at: string | null;
    completed_at: string | null;
    cancelled_at: string | null;
    paid_at: string | null;
    table_number: string | null;
    staff: string | null;
    payment: string;
  }[];
  const selected = rows.slice(0, MAX_ORDERS);
  const ids = selected.map((row) => row.id);
  const lines = ids.length
    ? (db
        .prepare(`
    SELECT * FROM (
      SELECT oi.id, oi.order_id, oi.product_name, oi.quantity, oi.status,
        CASE WHEN o.released_at > oi.created_at THEN o.released_at ELSE oi.created_at END AS received_at,
        CASE WHEN o.release_status = 'released' AND o.status <> 'cancelled' THEN oi.requires_kitchen ELSE 0 END AS kitchen,
        ks.name AS station,
        row_number() OVER (PARTITION BY oi.order_id ORDER BY
          CASE WHEN oi.requires_kitchen = 1 AND oi.status IN ${WAITING} THEN 0 ELSE 1 END, oi.id) AS line
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN kitchen_stations ks ON ks.id = t.kitchen_station_id AND ks.is_active = 1
      WHERE oi.order_id IN (${ids.map(() => '?').join(',')})
    ) WHERE line <= ?`)
        .all(...ids, MAX_ITEMS + 1) as {
        id: number;
        order_id: number;
        product_name: string;
        quantity: number;
        status: string;
        received_at: string | null;
        kitchen: number;
        station: string | null;
      }[])
    : [];
  const byOrder = new Map<number, typeof lines>();
  for (const line of lines) {
    const items = byOrder.get(line.order_id) ?? [];
    items.push(line);
    byOrder.set(line.order_id, items);
  }
  const kitchen = db
    .prepare(`
    SELECT count(*) FILTER (WHERE oi.status = 'pending') AS pending,
      count(*) FILTER (WHERE oi.status = 'preparing') AS preparing,
      count(*) FILTER (WHERE oi.status = 'ready') AS ready,
      count(*) FILTER (WHERE oi.status IN ('pending','preparing') AND oi.created_at < ? AND (o.released_at IS NULL OR o.released_at < ?)) AS overdue
    FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.release_status = 'released' AND o.status <> 'cancelled' AND oi.requires_kitchen = 1 AND oi.status IN ${WAITING}`)
    .get(deadline, deadline) as {
    pending: number;
    preparing: number;
    ready: number;
    overdue: number;
  };
  const orders = selected.flatMap((row) => {
    const placed = stamp(row.created_at);
    if (!placed) return [];
    const items = byOrder.get(row.id) ?? [];
    const stages = {
      received: row.created_at,
      cooking: row.cooking_started_at,
      ready: row.ready_at,
      served: row.served_at,
      paid: row.payment === 'paid' ? row.paid_at : null,
      completed: row.completed_at,
      cancelled: row.cancelled_at,
    };
    return [
      {
        id: row.id,
        reference: text(row.order_number) ?? String(row.id),
        table: text(row.table_number),
        staff: text(row.staff),
        channel: text(row.online_platform || row.type) ?? 'unknown',
        status: text(row.status) ?? 'unknown',
        payment: row.payment,
        total: Number.isFinite(row.total) ? row.total : 0,
        placed_at: placed,
        updated_at: stamp(row.updated_at) ?? placed,
        timeline: Object.entries(stages)
          .flatMap(([stage, time]) => {
            const at = stamp(time);
            return at ? [{ stage, at }] : [];
          })
          .sort((a, b) => a.at.localeCompare(b.at)),
        items: items.slice(0, MAX_ITEMS).map((item) => ({
          id: item.id,
          name: text(item.product_name) ?? '',
          quantity: item.quantity ?? 0,
          status: text(item.status) ?? 'unknown',
          station: text(item.station),
          kitchen: !!item.kitchen,
          received_at: stamp(item.received_at),
          overdue:
            !!item.kitchen &&
            !!item.received_at &&
            item.received_at < deadline &&
            ['pending', 'preparing'].includes(item.status),
        })),
        items_truncated: items.length > MAX_ITEMS,
      },
    ];
  });
  const snapshot = {
    v: 1 as const,
    captured_at,
    currency: getTenantCurrency(db),
    kitchen,
    orders,
    truncated: rows.length > MAX_ORDERS,
  };
  while (Buffer.byteLength(JSON.stringify(snapshot)) > 105_000 && orders.length > 0) {
    orders.pop();
    snapshot.truncated = true;
  }
  return snapshot;
}

let nextAttempt = 0;
let publishing = false;

export async function syncBusinessLive(config: QrCloudConfig, signal: AbortSignal) {
  if (publishing || Date.now() < nextAttempt || signal.aborted) return;
  nextAttempt = Date.now() + 10_000;
  publishing = true;
  try {
    await publishBusinessLive(
      {
        config,
        token: readConnectorSetting(),
        caPem: readApprovedCa()?.pem,
        signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeoutMs)]),
      },
      buildBusinessLive(),
    );
  } catch (error) {
    const detail = error instanceof QrCloudClientError ? error.detail : '';
    if (detail === 'HTTP 404' || detail === 'HTTP 403') nextAttempt = Date.now() + 3_600_000;
  } finally {
    publishing = false;
  }
}

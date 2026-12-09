import { readConfig } from './config';
import { openInbox } from './inbox';

export function cloudDayCloseReview(periodStart: string, periodEnd: string) {
  const config = readConfig();
  if (!config.enabled || config.mode !== 'integrated' || !config.cloudUrl) return null;

  try {
    const counts = openInbox()
      .prepare(`
      WITH orders AS (
        SELECT e.status, e.last_error
        FROM inbox_events e
        LEFT JOIN order_acceptances a ON a.event_id = e.event_id
        WHERE e.kind = 'order.created' AND a.event_id IS NULL
          AND coalesce(julianday(e.cloud_created_at), julianday(e.received_at)) >= julianday(?)
          AND coalesce(julianday(e.cloud_created_at), julianday(e.received_at)) < julianday(?)
      )
      SELECT
        (SELECT count(*) FROM orders WHERE status = 'received' AND last_error IS NULL) AS pending,
        (SELECT count(*) FROM order_ack_jobs j JOIN order_acceptances a ON a.event_id = j.event_id
          WHERE j.cloud_url = ? AND j.acknowledged_at IS NULL
            AND a.accepted_at >= ? AND a.accepted_at < ?) AS unacknowledged,
        (SELECT count(*) FROM orders WHERE status != 'received' OR last_error IS NOT NULL) AS unresolved
    `)
      .get(periodStart, periodEnd, config.cloudUrl, periodStart, periodEnd) as {
      pending: number;
      unacknowledged: number;
      unresolved: number;
    };
    return { available: true as const, ...counts };
  } catch {
    return { available: false as const };
  }
}

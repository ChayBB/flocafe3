import { createDenialThrottle, type OrderAccessCode } from '../../shared/order-access-rules';
import { emitPortalEvent } from './qr-cloud/event-outbox';

const throttle = createDenialThrottle();

/** A refused guest order becomes one deduplicated, rate-limited security event; no token is logged. */
export function reportOrderAccessDenied(event: {
  channel: 'local_qr' | 'cloud_ingest';
  code: OrderAccessCode;
  tableId?: string | null;
  correlationId?: string | null;
}): void {
  const decision = throttle(
    `${event.channel}:${event.code}:${event.tableId ?? ''}`,
    event.code,
    Date.now(),
  );
  if (!decision.report) return;
  emitPortalEvent('security.order_access_denied', {
    correlation_id: event.correlationId ?? null,
    metadata: { reason_code: event.code, channel: event.channel, repeat_count: decision.repeats },
  });
}

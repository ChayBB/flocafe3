/** Maps existing POS hooks (order changes, operation failures) onto Control Center events. */

import type { OperationFailure } from '../../lib/operation-failure';
import { onOperationFailure, onOrderChanged } from '../cloud-sync';
import { KITCHEN_ON_TIME_MINUTES } from '../owner-metrics';
import { emitPortalEvent } from './event-outbox';

const ORDER_EVENTS: Record<string, string> = {
  'order.created': 'order.created',
  'order.cancelled': 'order.cancelled',
  'order.item_voided': 'order.item_voided',
  'order.completed': 'order.completed',
  'order.preparing': 'kitchen.started',
  'order.ready': 'kitchen.ready',
  'order.served': 'kitchen.served',
};

export function portalEventForOrderChange(eventType: string): string | null {
  return ORDER_EVENTS[eventType] ?? null;
}

/** Only unexpected failures become events; printing reports through its own outcome hook. */
export function portalEventForFailure(
  failure: OperationFailure,
): { type: string; metadata: Record<string, string> } | null {
  if (failure.classification !== 'unexpected_failure' || failure.operation === 'printer.print')
    return null;
  const base = {
    reason_code: failure.reason_code,
    operation: failure.operation,
    stage: failure.stage,
  };
  if (failure.operation.startsWith('payment.')) return { type: 'payment.failed', metadata: base };
  if (failure.operation.startsWith('order.')) return { type: 'order.failed', metadata: base };
  return {
    type: 'pos.operation_failed',
    metadata: { ...base, capture_point: failure.capture_point },
  };
}

let installed: (() => void) | null = null;

export function installPortalEventHooks(): void {
  if (installed) return;
  const offOrder = onOrderChanged((orderId, eventType) => {
    const type = portalEventForOrderChange(eventType);
    if (!type) return;
    emitPortalEvent(type, {
      order_ref: orderId,
      metadata:
        type === 'kitchen.started' ? { standard_minutes: KITCHEN_ON_TIME_MINUTES } : undefined,
    });
  });
  const offFailure = onOperationFailure((failure) => {
    const event = portalEventForFailure(failure);
    if (event)
      emitPortalEvent(event.type, {
        correlation_id: failure.correlation_id ?? null,
        metadata: event.metadata,
      });
  });
  installed = () => {
    offOrder();
    offFailure();
  };
}

export function uninstallPortalEventHooks(): void {
  installed?.();
  installed = null;
}

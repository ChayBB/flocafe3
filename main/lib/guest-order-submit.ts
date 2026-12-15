import type { Request } from 'express';
import type Database from 'better-sqlite3';
import type { GuestOrderItem } from './guest-order';
import { placeGuestOrder } from './guest-order-placement';
import {
  gateGuestOrder,
  releaseGuestOrderQuota,
  type GuestDevice,
  type GuestTableSession,
} from './guest-table-session';
import { reportOrderAccessDenied } from '../services/order-access-events';
import { ORDER_ACCESS_CODES, type OrderAccessCode } from '../../shared/order-access-rules';

export type GuestOrderSubmission =
  | { kind: 'placed'; orderNumber: string | null; replayed: boolean }
  | { kind: 'refused'; status: number; body: Record<string, unknown> };

const isOrderAccessCode = (code: string | undefined): code is OrderAccessCode =>
  code !== undefined && (ORDER_ACCESS_CODES as readonly string[]).includes(code);

/**
 * One table-QR order from a joined phone on the local gateway: the store's order-access rules,
 * the phone's cooldown and the session quota apply before placement; a failure returns the quota.
 */
export async function submitGuestTableOrder(
  req: Request,
  db: Database.Database,
  found: { device: GuestDevice; session: GuestTableSession },
  order: {
    tableId: string;
    items: GuestOrderItem[];
    note: string | null;
    key: string;
    /** `qr`: the Cloud page's key, shared with Cloud orders for the same submission. */
    source?: 'qr';
  },
): Promise<GuestOrderSubmission> {
  const { tableId, items, note, key, source } = order;
  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  let counted = false;
  const outcome = await placeGuestOrder(
    req,
    { tableId, items, note, key, source, access: { table: 'open' } },
    () => {
      const gate = gateGuestOrder(db, found, {
        quantity,
        key,
        payload: { items, note, device_id: found.device.id },
      });
      if (gate.kind === 'cooldown') {
        return {
          status: 429,
          body: {
            code: 'order_cooldown',
            error: 'Please wait a moment before ordering again',
            retry_after: gate.retryAfter,
          },
        };
      }
      if (gate.kind === 'held') {
        return gate.rejected
          ? {
              status: 409,
              body: { code: 'order_rejected', error: 'Staff did not accept this order' },
            }
          : { status: 202, body: { code: 'order_held', held: true } };
      }
      counted = true;
      return null;
    },
  );
  if (outcome.kind === 'held')
    return { kind: 'refused', status: outcome.status, body: outcome.body };
  if (outcome.kind === 'failed') {
    if (counted) releaseGuestOrderQuota(db, found.session.id, quantity);
    if (isOrderAccessCode(outcome.code)) {
      reportOrderAccessDenied({ channel: 'local_qr', code: outcome.code, tableId });
    }
    return {
      kind: 'refused',
      status: outcome.status,
      body: { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) },
    };
  }
  return { kind: 'placed', orderNumber: outcome.orderNumber, replayed: outcome.replayed };
}

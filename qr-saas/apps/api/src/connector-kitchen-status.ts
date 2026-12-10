import type { Sql } from 'postgres';
import { inTenant } from './tenant-scope';

export const kitchenStatuses = ['pending', 'preparing', 'ready', 'served', 'cancelled'] as const;
export type KitchenStatus = typeof kitchenStatuses[number];

const progress: KitchenStatus[] = ['pending', 'preparing', 'ready', 'served'];

/** The order-level status the guest sees: the least advanced live item, or cancelled when none is live. */
export function orderStatusOf(statuses: KitchenStatus[]): 'pos_accepted' | 'preparing' | 'ready' | 'served' | 'cancelled' {
  const live = statuses.filter((status) => status !== 'cancelled');
  if (!live.length) return 'cancelled';
  const least = progress[Math.min(...live.map((status) => progress.indexOf(status)))];
  return least === 'pending' ? 'pos_accepted' : least;
}

/**
 * Records the POS kitchen status of each line of an acknowledged order. Lines are positional, in
 * the same `order_items.id` order the connector read them. Reject snapshots we cannot align.
 */
export async function recordKitchenStatus(
  sql: Sql,
  { tenantId, branchId, installationId }: { tenantId: string; branchId: string; installationId: string | null },
  input: { order_id: string; statuses: KitchenStatus[]; revision?: number },
): Promise<'updated' | 'missing' | 'conflict' | 'unaligned'> {
  return inTenant(sql, { tenantId, branchId }, async (tx) => {
    const [order] = await tx`
      SELECT o.id, o.status, o.kitchen_revision FROM orders o
      JOIN table_sessions s ON (s.id, s.tenant_id, s.branch_id) = (o.table_session_id, o.tenant_id, o.branch_id)
      JOIN dining_tables t ON (t.id, t.tenant_id, t.branch_id) = (s.table_id, s.tenant_id, s.branch_id)
      WHERE o.id = ${input.order_id} AND o.tenant_id = ${tenantId} AND o.branch_id = ${branchId}
        AND (t.pos_installation_id IS NULL OR t.pos_installation_id = ${installationId}::uuid)
      FOR UPDATE OF o
    `;
    if (!order) return 'missing';
    if (['created', 'sent_to_pos'].includes(order.status)) return 'conflict';
    if (order.kitchen_revision != null &&
        (input.revision === undefined || input.revision <= Number(order.kitchen_revision))) {
      return 'updated';
    }
    const items = await tx<{ id: string }[]>`SELECT id FROM order_items WHERE order_id = ${order.id} ORDER BY id`;
    if (items.length !== input.statuses.length) return 'unaligned';
    for (const [index, item] of items.entries()) {
      await tx`UPDATE order_items SET kitchen_status = ${input.statuses[index]} WHERE id = ${item.id}`;
    }
    const status = orderStatusOf(input.statuses);
    if (status !== order.status || input.revision !== undefined) {
      await tx`UPDATE orders SET status = ${status}, kitchen_revision = ${input.revision ?? null}
        WHERE id = ${order.id}`;
    }
    return 'updated';
  });
}

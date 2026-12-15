import { randomUUID } from 'node:crypto';
import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import { sha256 } from '../../../packages/shared/src/index';
import type { ConnectorIdentity } from './connector-auth';
import { inTenant } from './tenant-scope';

const reply = (status: number, body: object) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

const LocalOrder = t.Object({
  client_key: t.String({ pattern: '^[A-Za-z0-9_-]{8,80}$' }),
  pos_table_id: t.String({ minLength: 1, maxLength: 128 }),
  request_hash: t.String({ pattern: '^[a-f0-9]{64}$' }),
  items: t.Array(
    t.Object({ menu_item_id: t.String({ maxLength: 64 }), quantity: t.Integer({ minimum: 1, maximum: 99 }) }),
    { minItems: 1, maxItems: 30 },
  ),
  note: t.Optional(t.String({ maxLength: 200 })),
  total_satang: t.Integer({ minimum: 0, maximum: 100_000_000 }),
});

type Result = { client_key: string; status: 'stored' | 'duplicate' | 'rejected'; code?: string };

/**
 * Orders guests placed through the shop's local QR gateway, reported once the internet is back.
 * Each is stored with the guest page's Idempotency-Key, so a retry of the same submission through
 * the Cloud replays it instead of sending a second order to the POS.
 */
export function localOrders({
  sql,
  authorize,
}: {
  sql: Sql;
  authorize(request: Request): ConnectorIdentity | null | Promise<ConnectorIdentity | null>;
}) {
  return new Elysia({ name: 'local-orders' })
    .get('/api/v1/connectors/menu-ids', async ({ request }) => {
      const identity = await authorize(request);
      if (!identity) return reply(401, { error: 'unauthorized' });
      return inTenant(sql, identity, async (tx) => {
        const [branch] = await tx<{ menu_revision: string | null; menu_revision_hash: string | null }[]>`
          SELECT menu_revision, menu_revision_hash FROM branches
          WHERE tenant_id = ${identity.tenantId} AND id = ${identity.branchId}`;
        if (!branch) return reply(404, { error: 'branch not found' });
        const items = await tx<{ external_id: string; id: string }[]>`
          SELECT external_id, id FROM menu_items
          WHERE tenant_id = ${identity.tenantId} AND branch_id = ${identity.branchId} AND available
          ORDER BY external_id`;
        return reply(200, { revision: branch.menu_revision, revision_hash: branch.menu_revision_hash, items });
      });
    })
    .post(
      '/api/v1/connectors/local-orders',
      async ({ request, body }) => {
        const identity = await authorize(request);
        if (!identity) return reply(401, { error: 'unauthorized' });
        const { tenantId, branchId, installationId } = identity;
        const results: Result[] = [];
        for (const order of body.orders) {
          results.push(
            await inTenant(sql, identity, async (tx): Promise<Result> => {
              await tx`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([tenantId, branchId, order.client_key])}, 0))`;
              const [prior] = await tx`SELECT 1 FROM idempotency_records
                WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND key = ${order.client_key}`;
              if (prior) return { client_key: order.client_key, status: 'duplicate' };
              const [table] = await tx<{ id: string; qr_session_generation: string | null }[]>`
                SELECT id, qr_session_generation FROM dining_tables
                WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND pos_table_id = ${order.pos_table_id}
                  AND pos_installation_id IS NOT DISTINCT FROM ${installationId ?? null}::uuid`;
              if (!table) return { client_key: order.client_key, status: 'rejected', code: 'unknown_table' };
              const [session] = await tx<{ id: string }[]>`
                INSERT INTO table_sessions (tenant_id, branch_id, table_id, token_hash, expires_at, revoked_at, qr_generation)
                VALUES (${tenantId}, ${branchId}, ${table.id}, ${sha256(`local:${randomUUID()}`)}, now(), now(),
                  ${table.qr_session_generation})
                RETURNING id`;
              const [created] = await tx<{ id: string }[]>`
                INSERT INTO orders (tenant_id, branch_id, table_session_id, status, total_satang, note)
                VALUES (${tenantId}, ${branchId}, ${session.id}, 'pos_accepted', ${order.total_satang}, ${order.note ?? ''})
                RETURNING id`;
              const ids = order.items.map((item) => item.menu_item_id);
              const quantities = order.items.map((item) => item.quantity);
              await tx`
                INSERT INTO order_items (order_id, menu_item_id, name_snapshot, unit_price_satang, quantity, line_total_satang)
                SELECT ${created.id}, m.id, m.name, m.price_satang, line.quantity, m.price_satang * line.quantity
                FROM unnest(${ids}::text[], ${quantities}::int[]) AS line(menu_item_id, quantity)
                JOIN menu_items m ON m.id::text = line.menu_item_id
                  AND m.tenant_id = ${tenantId} AND m.branch_id = ${branchId}`;
              await tx`
                INSERT INTO idempotency_records (tenant_id, branch_id, key, request_hash, order_id)
                VALUES (${tenantId}, ${branchId}, ${order.client_key}, ${order.request_hash}, ${created.id})`;
              return { client_key: order.client_key, status: 'stored' };
            }),
          );
        }
        return reply(200, { results });
      },
      { body: t.Object({ orders: t.Array(LocalOrder, { minItems: 1, maxItems: 50 }) }) },
    );
}

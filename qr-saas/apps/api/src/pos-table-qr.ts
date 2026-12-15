import { branchQrOrigin } from './branch-qr-host';
import { moduleEnabled } from './modules';
import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import { sha256, token } from '../../../packages/shared/src/index';
import type { ConnectorIdentity } from './connector-auth';
import { enterTenant, inTenant } from './tenant-scope';

interface Options {
  sql: Sql;
  authorize(request: Request): ConnectorIdentity | null | Promise<ConnectorIdentity | null>;
  publicOrigin?: string;
  /** Parent domain of branch QR hosts; a branch with a QR host label gets its stickers there. */
  branchHostDomain?: string | null;
}

const BillSnapshot = t.Object({
  order_number: t.String({ maxLength: 80 }),
  items: t.Array(
    t.Object({
      id: t.Integer(),
      product_id: t.String({ maxLength: 128 }),
      product_name: t.String({ maxLength: 200 }),
      quantity: t.Number({ minimum: 0, maximum: 100000 }),
      status: t.String({ maxLength: 40 }),
      total: t.Number(),
      ordered_by: t.Union([t.Null(), t.String({ maxLength: 120 })]),
      ordered_by_guest: t.Boolean(),
    }),
    { maxItems: 300 },
  ),
  bill: t.Object({
    subtotal: t.Number(),
    discount_amount: t.Number(),
    service_charge: t.Number(),
    tax_amount: t.Number(),
    tax_included: t.Boolean(),
    round_off: t.Number(),
    total: t.Number(),
  }),
});

function reply(status: number, body: object) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

export function posTableQr({ sql, authorize, publicOrigin, branchHostDomain = null }: Options) {
  return new Elysia({ name: 'pos-table-qr' })
    .post(
      '/api/v1/connectors/table-states',
      async ({ request, body }) => {
        const identity = await authorize(request);
        if (!identity) return reply(401, { error: 'unauthorized' });
        const { tenantId, branchId, installationId } = identity;
        const rejected = body.rejected_bill_requests ?? [];
        const billRequests = await inTenant(sql, identity, async (tx) => {
          await tx`
          UPDATE dining_tables d SET name = s.name, bill_awaiting_payment = s.awaiting_payment,
            pos_bill = s.bill,
            bill_requested_at = CASE WHEN s.awaiting_payment OR NOT s.active OR s.pos_table_id = ANY(${rejected}::text[])
              THEN NULL ELSE d.bill_requested_at END,
            pos_active_order_numbers = coalesce(s.active_order_numbers, d.pos_active_order_numbers),
            pos_active_orders_synced_at = CASE WHEN s.active_order_numbers IS NOT NULL THEN now() ELSE d.pos_active_orders_synced_at END,
            qr_ordering_until = CASE WHEN s.active THEN timestamptz '9999-12-31 00:00:00+00' ELSE NULL END,
            qr_session_generation = CASE WHEN NOT s.active THEN NULL
              WHEN d.qr_ordering_until > now() THEN coalesce(d.qr_session_generation, gen_random_uuid())
              ELSE gen_random_uuid() END
          FROM jsonb_to_recordset(${tx.json(body.tables)})
            AS s(pos_table_id text, name text, active boolean, awaiting_payment boolean, active_order_numbers jsonb, bill jsonb)
          WHERE d.tenant_id = ${tenantId} AND d.branch_id = ${branchId}
            AND d.pos_installation_id IS NOT DISTINCT FROM ${installationId}::uuid
            AND d.pos_table_id = s.pos_table_id
            AND (d.name IS DISTINCT FROM s.name OR d.bill_awaiting_payment IS DISTINCT FROM s.awaiting_payment
              OR d.pos_bill IS DISTINCT FROM s.bill
              OR (d.bill_requested_at IS NOT NULL AND (s.awaiting_payment OR NOT s.active OR s.pos_table_id = ANY(${rejected}::text[])))
              OR (s.active_order_numbers IS NOT NULL AND (d.pos_active_order_numbers IS DISTINCT FROM s.active_order_numbers OR d.pos_active_orders_synced_at IS NULL))
              OR (s.active AND (d.qr_ordering_until IS NULL OR d.qr_ordering_until < now() + interval '1 day' OR d.qr_session_generation IS NULL))
              OR (NOT s.active AND (d.qr_ordering_until IS NOT NULL OR d.qr_session_generation IS NOT NULL)))
        `;
          const inactive = body.tables
            .filter((table) => !table.active)
            .map((table) => table.pos_table_id);
          if (inactive.length)
            await tx`
          UPDATE table_sessions s SET revoked_at = now() FROM dining_tables d
          WHERE s.table_id = d.id AND s.tenant_id = d.tenant_id AND s.branch_id = d.branch_id
            AND d.tenant_id = ${tenantId} AND d.branch_id = ${branchId}
            AND d.pos_installation_id IS NOT DISTINCT FROM ${installationId}::uuid
            AND d.pos_table_id = ANY(${inactive}) AND s.revoked_at IS NULL
        `;
          return tx<{ pos_table_id: string; requested_at: Date }[]>`
          SELECT pos_table_id, bill_requested_at AS requested_at FROM dining_tables
          WHERE tenant_id = ${tenantId} AND branch_id = ${branchId}
            AND pos_installation_id IS NOT DISTINCT FROM ${installationId}::uuid
            AND pos_table_id = ANY(${body.tables.map((table) => table.pos_table_id)}::text[])
            AND bill_requested_at IS NOT NULL AND NOT bill_awaiting_payment
        `;
        });
        return reply(200, { ok: true, bill_requests: billRequests });
      },
      {
        body: t.Object({
          tables: t.Array(
            t.Object({
              pos_table_id: t.String({ minLength: 1, maxLength: 128 }),
              name: t.String({ minLength: 1, maxLength: 80 }),
              active: t.Boolean(),
              awaiting_payment: t.Boolean(),
              active_order_numbers: t.Optional(t.Array(t.String({ minLength: 1, maxLength: 80 }))),
              bill: t.Optional(t.Union([t.Null(), BillSnapshot])),
            }),
            { minItems: 1, maxItems: 250 },
          ),
          rejected_bill_requests: t.Optional(
            t.Array(t.String({ minLength: 1, maxLength: 128 }), { maxItems: 250 }),
          ),
        }),
      },
    )
    .post(
      '/api/v1/connectors/table-qr',
      async ({ request, body }) => {
        const identity = await authorize(request);
        if (!identity) return reply(401, { error: 'unauthorized' });
        const { tenantId, branchId, installationId } = identity;
        if (body.action === 'payment-state') {
          if (typeof body.awaiting_payment !== 'boolean')
            return reply(400, { error: 'payment state required' });
          const awaitingPayment = body.awaiting_payment;
          const [table] = await inTenant(sql, identity, (tx) => tx`
          UPDATE dining_tables SET bill_awaiting_payment = ${awaitingPayment}
          WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND pos_table_id = ${body.pos_table_id}
            AND pos_installation_id IS NOT DISTINCT FROM ${installationId}::uuid
          RETURNING bill_awaiting_payment
        `);
          return table
            ? reply(200, { awaiting_payment: table.bill_awaiting_payment })
            : reply(404, { error: 'table not found' });
        }
        if (body.action === 'close') {
          await inTenant(sql, identity, async (tx) => {
            const [table] = await tx`
            UPDATE dining_tables SET qr_ordering_until = NULL
            WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND pos_table_id = ${body.pos_table_id}
              AND pos_installation_id IS NOT DISTINCT FROM ${installationId}::uuid
            RETURNING id
          `;
            if (table)
              await tx`
            UPDATE table_sessions SET revoked_at = now()
            WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND table_id = ${table.id}
              AND revoked_at IS NULL AND expires_at > now()
          `;
          });
          return reply(200, { closed: true });
        }
        const origin = URL.parse(publicOrigin ?? '');
        if (!origin || origin.protocol !== 'https:' || origin.origin !== publicOrigin) {
          return reply(503, { error: 'public ordering origin unavailable' });
        }
        const opened = await inTenant(sql, identity, async (tx) => {
          const [branch] = branchHostDomain
            ? await tx<{ qr_host_label: string | null }[]>`
            SELECT qr_host_label FROM branches WHERE tenant_id = ${tenantId} AND id = ${branchId}`
            : [];
          const [table] = await tx<{ qr_public_id: string; qr_ordering_until: Date }[]>`
        INSERT INTO dining_tables (tenant_id, branch_id, name, pos_table_id, pos_installation_id,
          qr_ordering_until, qr_session_generation, bill_awaiting_payment)
        VALUES (${tenantId}, ${branchId}, ${body.name}, ${body.pos_table_id}, ${installationId},
          timestamptz '9999-12-31 00:00:00+00', gen_random_uuid(), ${body.awaiting_payment ?? false})
        ON CONFLICT (tenant_id, branch_id, pos_table_id) DO UPDATE
        SET name = excluded.name, pos_installation_id = excluded.pos_installation_id,
          qr_ordering_until = excluded.qr_ordering_until,
          bill_awaiting_payment = coalesce(${body.awaiting_payment ?? null}::boolean, dining_tables.bill_awaiting_payment),
          qr_session_generation = CASE WHEN dining_tables.qr_ordering_until > now()
            THEN coalesce(dining_tables.qr_session_generation, excluded.qr_session_generation)
            ELSE excluded.qr_session_generation END
        WHERE dining_tables.pos_installation_id IS NULL
          OR dining_tables.pos_installation_id = excluded.pos_installation_id
        RETURNING qr_public_id, qr_ordering_until
      `;
          return { table, label: branch?.qr_host_label ?? null };
        });
        const { table, label } = opened;
        if (!table) return reply(409, { error: 'table is linked to another installation' });
        const url = new URL(label && branchHostDomain ? branchQrOrigin(label, branchHostDomain) : origin);
        url.hash = new URLSearchParams({ table: table.qr_public_id }).toString();
        return reply(200, { url: url.href, expires_at: table.qr_ordering_until });
      },
      {
        body: t.Object({
          action: t.Union([t.Literal('open'), t.Literal('close'), t.Literal('payment-state')]),
          awaiting_payment: t.Optional(t.Boolean()),
          pos_table_id: t.String({ minLength: 1, maxLength: 128 }),
          name: t.String({ minLength: 1, maxLength: 80 }),
        }),
      },
    )
    .post(
      '/api/v1/table-qr/session',
      async ({ body }) => {
        return sql.begin(async (tx) => {
          const [table] = await tx`
          SELECT id, tenant_id, branch_id, qr_ordering_until, qr_session_generation FROM dining_tables
          WHERE qr_public_id = ${body.table_key} AND pos_table_id IS NOT NULL AND qr_ordering_until > now()
            AND qr_session_generation IS NOT NULL
            AND (pos_installation_id IS NULL OR EXISTS (
              SELECT 1 FROM connector_installations c WHERE c.id = dining_tables.pos_installation_id
                AND c.tenant_id = dining_tables.tenant_id AND c.branch_id = dining_tables.branch_id AND c.revoked_at IS NULL
            ))
          FOR UPDATE
        `;
          if (!table) return reply(409, { error: 'table closed', code: 'TABLE_NOT_OPEN' });
          await enterTenant(tx, { tenantId: table.tenant_id, branchId: table.branch_id });
          if (!(await moduleEnabled(tx, table.tenant_id, table.branch_id, 'qr_ordering')))
            return reply(403, { error: 'qr_ordering_disabled', code: 'qr_ordering_disabled' });
          // Phones stay signed in while the table is open; past 20, the longest-joined phone signs out.
          await tx`
          UPDATE table_sessions SET revoked_at = now() WHERE id IN (
            SELECT id FROM table_sessions
            WHERE table_id = ${table.id} AND revoked_at IS NULL AND expires_at > now()
            ORDER BY created_at DESC OFFSET 19)
        `;
          const secret = token();
          await tx`
          INSERT INTO table_sessions (tenant_id, branch_id, table_id, token_hash, expires_at, qr_generation)
          VALUES (${table.tenant_id}, ${table.branch_id}, ${table.id}, ${sha256(secret)},
            ${table.qr_ordering_until},
            ${table.qr_session_generation})
        `;
          return reply(200, { table_token: secret });
        });
      },
      { body: t.Object({ table_key: t.String({ format: 'uuid' }) }) },
    );
}

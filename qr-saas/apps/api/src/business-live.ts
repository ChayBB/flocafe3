import { Elysia, t } from 'elysia';
import { Value } from '@sinclair/typebox/value';
import { readConnectorJson } from './connector-json';
import type { Sql } from 'postgres';
import type { ConnectorIdentity } from './connector-auth';
import { moduleEnabled } from './modules';
import { inTenant } from './tenant-scope';
import { attemptLimiter } from './pairing';

const DateTime = t.String({ format: 'date-time', maxLength: 35 });
const Strict = { additionalProperties: false } as const;
const MAX_SNAPSHOT_BYTES = 110_000;
const Text = t.String({ maxLength: 160 });
const Count = t.Integer({ minimum: 0 });
const maybe = <S extends ReturnType<typeof t.String>>(schema: S) => t.Union([schema, t.Null()]);
const Item = t.Object({
  id: t.Integer(), name: Text, quantity: t.Number(), status: Text, station: maybe(Text), received_at: maybe(DateTime),
  overdue: t.Boolean(), kitchen: t.Boolean(),
}, Strict);
const Order = t.Object({
  id: t.Integer(), reference: Text, table: maybe(Text), staff: maybe(Text), channel: Text, status: Text,
  payment: Text, total: t.Number(), placed_at: DateTime, updated_at: DateTime,
  timeline: t.Array(t.Object({ stage: Text, at: DateTime }, Strict), { maxItems: 8 }),
  items: t.Array(Item, { maxItems: 25 }), items_truncated: t.Boolean(),
}, Strict);
const Snapshot = t.Object({
  v: t.Literal(1), captured_at: DateTime, currency: t.String({ pattern: '^[A-Z]{3}$' }), truncated: t.Boolean(),
  kitchen: t.Object({ pending: Count, preparing: Count, ready: Count, overdue: Count }, Strict),
  orders: t.Array(Order, { maxItems: 60 }),
}, Strict);

const reply = (body: object, status = 200) => new Response(JSON.stringify(body), { status,
  headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export function connectorLiveSnapshots(sql: Sql, authorize: (request: Request) => Promise<ConnectorIdentity | null>) {
  const rate = attemptLimiter(20, 60_000);
  return new Elysia().post('/api/v1/connectors/business-live', async ({ request }) => {
    const scope = await authorize(request);
    if (!scope?.installationId) return reply({ code: 'unauthorized' }, 401);
    if (!rate.allow(scope.installationId)) return reply({ code: 'too_many_requests' }, 429);
    const payload = await readConnectorJson(request, MAX_SNAPSHOT_BYTES);
    if (payload.kind === 'too_large') return reply({ code: 'snapshot_too_large' }, 413);
    if (payload.kind === 'invalid' || !Value.Check(Snapshot, payload.value)) return reply({ code: 'invalid_snapshot' }, 422);
    const body = payload.value;
    const captured = Date.parse(body.captured_at);
    if (!Number.isFinite(captured) || Math.abs(Date.now() - captured) > 5 * 60_000) return reply({ code: 'invalid_snapshot_time' }, 422);
    if (!(await moduleEnabled(sql, scope.tenantId, scope.branchId, 'reports'))) return reply({ code: 'module_disabled' }, 403);
    await inTenant(sql, scope, async (tx) => {
      await tx`
        INSERT INTO branch_live_snapshots (tenant_id, branch_id, installation_id, captured_at, snapshot)
        SELECT tenant_id, branch_id, id, ${new Date(captured)}, ${tx.json(body as never)}
        FROM connector_installations WHERE id = ${scope.installationId} AND revoked_at IS NULL
        ON CONFLICT (tenant_id, branch_id, installation_id) DO UPDATE SET
          captured_at = excluded.captured_at, received_at = now(), snapshot = excluded.snapshot
        WHERE branch_live_snapshots.captured_at < excluded.captured_at`;
    });
    return reply({ ok: true });
  }, { parse: 'none' });
}

export async function branchLiveSnapshot(sql: Sql, tenantId: string, branchId: string, managerId: string | null = null) {
  const [row] = await sql`
    SELECT s.snapshot, s.received_at FROM branch_live_snapshots s
    JOIN connector_installations c ON (c.tenant_id, c.branch_id, c.id) = (s.tenant_id, s.branch_id, s.installation_id)
    WHERE s.tenant_id = ${tenantId} AND s.branch_id = ${branchId} AND c.revoked_at IS NULL
      AND (${managerId}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM portal_user_branches a
        WHERE a.user_id = ${managerId} AND a.tenant_id = s.tenant_id AND a.branch_id = s.branch_id))`;
  return row ?? { snapshot: null, received_at: null };
}

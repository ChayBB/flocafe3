import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import { RULE_KEYS, validateThreshold, resolveThreshold, type RuleKey } from './incidents';
import { branchInScope, type Permission } from './permissions';
import { audit, type PortalUser } from './portal-auth';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (status: number, code: string) => json({ code }, status);

const SEVERITIES = ['info', 'warning', 'error', 'critical'] as const;
const INCIDENT_STATUSES = ['open', 'acknowledged', 'in_progress', 'resolved'] as const;
const Uuid = t.String({ format: 'uuid' });
const Timestamp = t.String({ format: 'date-time', maxLength: 40 });
const Reference = t.String({ minLength: 1, maxLength: 80 });
const IncidentId = t.String({ pattern: '^[1-9][0-9]{0,17}$' });

const RELATED_TYPES: Record<RuleKey, string[]> = {
  pos_offline: ['pos.status_changed', 'pos.started'],
  qr_ack_delay: ['qr.order_acked', 'qr.order_failed'],
  qr_retry_exceeded: ['qr.order_failed'],
  printer_errors: ['printer.job_failed', 'printer.job_sent'],
  sync_delay: ['sync.failed', 'sync.recovered', 'sync.outbox_dropped', 'sync.outbox_rejected'],
  disk_high: ['pos.status_changed'],
  ram_high: ['pos.status_changed'],
  kitchen_overdue: ['kitchen.started', 'kitchen.ready', 'kitchen.served'],
};

/** Opaque keyset cursor: the newest row of the next page is strictly older than this one. */
export function encodeCursor(occurredAt: string | Date, eventId: string) {
  return Buffer.from(`${typeof occurredAt === 'string' ? occurredAt : occurredAt.toISOString()}|${eventId}`).toString('base64url');
}

export function decodeCursor(cursor: string | undefined): { at: string; id: string } | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  if (!at || !id || !Number.isFinite(Date.parse(at)) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  return { at, id };
}

/** Allowed incident moves; resolving is possible from any unresolved state. */
export const TRANSITIONS: Record<'ack' | 'progress' | 'resolve', readonly string[]> = {
  ack: ['open'],
  progress: ['open', 'acknowledged'],
  resolve: ['open', 'acknowledged', 'in_progress'],
};

export function incidentCenter(options: {
  sql: Sql;
  guard(request: Request, permission: Permission): Promise<PortalUser | Response>;
}) {
  const { sql, guard } = options;

  const scopedBranch = async (user: PortalUser, branchId: string | undefined) => {
    if (!branchId) return true;
    return !!(await branchInScope(sql, user, branchId));
  };

  return new Elysia()
    .get('/api/v1/portal/cc/events', async ({ request, query }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      if (!(await scopedBranch(user, query.branch))) return fail(404, 'branch_not_found');
      if (query.from && query.to && Date.parse(query.from) > Date.parse(query.to)) return fail(400, 'range_invalid');
      const cursor = decodeCursor(query.cursor);
      if (query.cursor && !cursor) return fail(400, 'invalid_cursor');
      const size = query.size ?? 50;
      const rows = await sql<{ cursor_at: string; event_id: string }[]>`
        SELECT e.event_id, e.event_type, e.severity, e.source, e.occurred_at, e.occurred_at::text AS cursor_at, e.received_at, e.correlation_id,
          e.installation_id, c.label AS installation_label,
          e.order_ref, e.bill_ref, e.actor_ref, e.message, e.metadata, e.tenant_id, e.branch_id,
          t.name AS tenant_name, b.name AS branch_name
        FROM pos_events e
        JOIN branches b ON b.id = e.branch_id AND b.tenant_id = e.tenant_id
        JOIN tenants t ON t.id = e.tenant_id
        LEFT JOIN connector_installations c ON c.id = e.installation_id AND c.tenant_id = e.tenant_id AND c.branch_id = e.branch_id
        WHERE (${query.branch ?? null}::uuid IS NULL OR e.branch_id = ${query.branch ?? null})
          AND (${query.tenant ?? null}::uuid IS NULL OR e.tenant_id = ${query.tenant ?? null})
          AND (${query.type ?? null}::text IS NULL OR e.event_type = ${query.type ?? null} OR e.event_type LIKE ${query.type ? `${query.type.replace(/[\\%_]/g, '')}.%` : null})
          AND (${query.severity ?? null}::text IS NULL OR e.severity = ${query.severity ?? null})
          AND (${query.device ?? null}::uuid IS NULL OR e.installation_id = ${query.device ?? null})
          AND (${query.from ?? null}::text::timestamptz IS NULL OR e.occurred_at >= ${query.from ?? null})
          AND (${query.to ?? null}::text::timestamptz IS NULL OR e.occurred_at <= ${query.to ?? null})
          AND (${query.order ?? null}::text IS NULL OR e.order_ref = ${query.order ?? null})
          AND (${query.bill ?? null}::text IS NULL OR e.bill_ref = ${query.bill ?? null})
          AND (${query.correlation ?? null}::text IS NULL OR e.correlation_id = ${query.correlation ?? null})
          AND (${cursor?.at ?? null}::text::timestamptz IS NULL OR (e.occurred_at, e.event_id) < (${cursor?.at ?? null}::text::timestamptz, ${cursor?.id ?? null}::uuid))
        ORDER BY e.occurred_at DESC, e.event_id DESC
        LIMIT ${size + 1}`;
      const page = rows.slice(0, size);
      const last = page.at(-1);
      return json({ events: page.map(({ cursor_at: _, ...event }) => event), next_cursor: rows.length > size && last ? encodeCursor(last.cursor_at, last.event_id) : null });
    }, {
      query: t.Object({
        branch: t.Optional(Uuid),
        tenant: t.Optional(Uuid),
        type: t.Optional(t.String({ maxLength: 40, pattern: '^[a-z_.]+$' })),
        severity: t.Optional(t.Union(SEVERITIES.map((s) => t.Literal(s)))),
        device: t.Optional(Uuid),
        from: t.Optional(Timestamp), to: t.Optional(Timestamp),
        order: t.Optional(Reference), bill: t.Optional(Reference), correlation: t.Optional(Reference),
        cursor: t.Optional(t.String({ maxLength: 200 })),
        size: t.Optional(t.Numeric({ minimum: 5, maximum: 100 })),
      }),
    })
    .get('/api/v1/portal/cc/event-sources', async ({ request }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      const [branches, devices] = await Promise.all([
        sql`SELECT b.id, b.name, t.id AS tenant_id, t.name AS tenant_name
          FROM branches b JOIN tenants t ON t.id = b.tenant_id ORDER BY t.name, b.name, b.id`,
        sql`SELECT id, branch_id, label FROM connector_installations ORDER BY label, id`,
      ]);
      return json({ branches, devices });
    })
    .get('/api/v1/portal/cc/incidents', async ({ request, query }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      if (!(await scopedBranch(user, query.branch))) return fail(404, 'branch_not_found');
      const status = query.status ?? 'active';
      const size = query.size ?? 25;
      const page = query.page ?? 1;
      const matchesStatus = sql`(${status} = 'all' OR (${status} = 'active' AND i.status <> 'resolved') OR i.status = ${status})`;
      const where = sql`
        WHERE (${query.branch ?? null}::uuid IS NULL OR i.branch_id = ${query.branch ?? null})
          AND (${query.tenant ?? null}::uuid IS NULL OR i.tenant_id = ${query.tenant ?? null})
          AND (${query.severity ?? null}::text IS NULL OR i.severity = ${query.severity ?? null})`;
      const [rows, [counts]] = await Promise.all([
        sql`
          SELECT i.id, i.tenant_id, i.branch_id, i.rule_key, i.status, i.severity, i.title, i.detail,
            i.first_seen_at, i.last_seen_at, i.occurrences, i.acknowledged_at, i.resolved_at, i.auto_resolved,
            i.resolution_note, t.name AS tenant_name, b.name AS branch_name,
            ua.display_name AS acknowledged_by_name, ur.display_name AS resolved_by_name,
            i.assigned_to, assignee.display_name AS assignee_name
          FROM incidents i
          JOIN branches b ON b.id = i.branch_id AND b.tenant_id = i.tenant_id
          JOIN tenants t ON t.id = i.tenant_id
          LEFT JOIN portal_users ua ON ua.id = i.acknowledged_by
          LEFT JOIN portal_users ur ON ur.id = i.resolved_by
          LEFT JOIN portal_users assignee ON assignee.id = i.assigned_to
          ${where} AND ${matchesStatus}
          ORDER BY (i.status = 'resolved'),
            array_position(ARRAY['critical','error','warning','info'], i.severity), i.last_seen_at DESC
          LIMIT ${size} OFFSET ${(page - 1) * size}`,
        sql<{ total: number; critical: number; warning: number; open: number; resolved: number }[]>`
          SELECT count(*) FILTER (WHERE ${matchesStatus})::int AS total,
            count(*) FILTER (WHERE i.severity = 'critical' AND i.status <> 'resolved')::int AS critical,
            count(*) FILTER (WHERE i.severity = 'warning' AND i.status <> 'resolved')::int AS warning,
            count(*) FILTER (WHERE i.status = 'open')::int AS open,
            count(*) FILTER (WHERE i.status = 'resolved')::int AS resolved
          FROM incidents i ${where}`,
      ]);
      return json({ total: counts.total, counts, page, size, incidents: rows });
    }, {
      query: t.Object({
        status: t.Optional(t.Union([...INCIDENT_STATUSES, 'active', 'all'].map((s) => t.Literal(s)))),
        severity: t.Optional(t.Union(SEVERITIES.map((s) => t.Literal(s)))),
        branch: t.Optional(Uuid),
        tenant: t.Optional(Uuid),
        page: t.Optional(t.Numeric({ minimum: 1, maximum: 100_000 })),
        size: t.Optional(t.Numeric({ minimum: 5, maximum: 100 })),
      }),
    })
    .get('/api/v1/portal/cc/incidents/:id/events', async ({ request, params }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      const [incident] = await sql<{ tenant_id: string; branch_id: string; rule_key: RuleKey; first_seen_at: Date; last_seen_at: Date }[]>`
        SELECT tenant_id, branch_id, rule_key, first_seen_at, last_seen_at FROM incidents WHERE id = ${params.id}`;
      if (!incident) return fail(404, 'incident_not_found');
      const events = await sql`
        SELECT e.event_id, e.event_type, e.severity, e.source, e.occurred_at, e.received_at, e.correlation_id,
          e.order_ref, e.bill_ref, e.message, e.metadata, e.installation_id, c.label AS installation_label,
          b.name AS branch_name, t.name AS tenant_name, e.branch_id
        FROM pos_events e
        JOIN branches b ON b.id = e.branch_id AND b.tenant_id = e.tenant_id
        JOIN tenants t ON t.id = e.tenant_id
        LEFT JOIN connector_installations c ON c.id = e.installation_id AND c.tenant_id = e.tenant_id AND c.branch_id = e.branch_id
        WHERE e.tenant_id = ${incident.tenant_id} AND e.branch_id = ${incident.branch_id}
          AND e.event_type = ANY(${RELATED_TYPES[incident.rule_key] ?? []}::text[])
          AND e.occurred_at BETWEEN ${incident.first_seen_at}::timestamptz - interval '15 minutes' AND ${incident.last_seen_at}
        ORDER BY e.occurred_at DESC, e.event_id DESC LIMIT 20`;
      return json({ events });
    }, { params: t.Object({ id: IncidentId }) })
    .post('/api/v1/portal/cc/incidents/:id/assignment', async ({ request, params, body }) => {
      const user = await guard(request, 'incidents.manage');
      if (user instanceof Response) return user;
      return sql.begin(async (tx) => {
        const [incident] = await tx`
          UPDATE incidents SET assigned_to = ${body.claim ? user.id : null}
          WHERE id = ${params.id} AND status <> 'resolved'
            AND (assigned_to = ${user.id} OR (${body.claim} AND assigned_to IS NULL))
          RETURNING tenant_id, branch_id, assigned_to`;
        if (!incident) return fail(409, 'assignment_unavailable');
        await audit(tx, { userId: user.id, action: body.claim ? 'incident_claimed' : 'incident_released',
          tenantId: incident.tenant_id, branchId: incident.branch_id, detail: { incident_id: params.id } });
        return json({ assigned_to: incident.assigned_to });
      });
    }, { params: t.Object({ id: IncidentId }), body: t.Object({ claim: t.Boolean() }) })
    .post('/api/v1/portal/cc/incidents/:id/:action', async ({ request, params, body }) => {
      const user = await guard(request, 'incidents.manage');
      if (user instanceof Response) return user;
      const action = params.action as keyof typeof TRANSITIONS;
      const from = TRANSITIONS[action];
      if (!from) return fail(404, 'unknown_action');
      const note = body.note?.trim().slice(0, 500) || null;
      return sql.begin(async (tx) => {
        const [row] = await (action === 'ack'
          ? tx`UPDATE incidents SET status = 'acknowledged', acknowledged_by = ${user.id}, acknowledged_at = now()
                WHERE id = ${params.id} AND status = ANY(${from}::text[]) RETURNING id, tenant_id, branch_id, rule_key, status`
          : action === 'progress'
            ? tx`UPDATE incidents SET status = 'in_progress',
                    acknowledged_by = coalesce(acknowledged_by, ${user.id}), acknowledged_at = coalesce(acknowledged_at, now())
                  WHERE id = ${params.id} AND status = ANY(${from}::text[]) RETURNING id, tenant_id, branch_id, rule_key, status`
            : tx`UPDATE incidents SET status = 'resolved', resolved_by = ${user.id}, resolved_at = now(),
                    auto_resolved = false, clear_streak = 0, resolution_note = ${note}
                  WHERE id = ${params.id} AND status = ANY(${from}::text[]) RETURNING id, tenant_id, branch_id, rule_key, status`);
        if (!row) {
          const [exists] = await tx`SELECT status FROM incidents WHERE id = ${params.id}`;
          return exists ? fail(409, 'invalid_transition') : fail(404, 'incident_not_found');
        }
        await audit(tx, {
          userId: user.id, action: `incident_${action}`, tenantId: row.tenant_id, branchId: row.branch_id,
          detail: { incident_id: Number(row.id), rule: row.rule_key, ...(note ? { note } : {}) },
        });
        return json({ ok: true, status: row.status });
      });
    }, {
      params: t.Object({ id: IncidentId, action: t.Union([t.Literal('ack'), t.Literal('progress'), t.Literal('resolve')]) }),
      body: t.Object({ note: t.Optional(t.String({ maxLength: 500 })) }),
    })
    .get('/api/v1/portal/cc/alert-rules', async ({ request }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      const rows = await sql<{ rule_key: RuleKey; enabled: boolean; severity: string; threshold: unknown; updated_at: Date }[]>`
        SELECT rule_key, enabled, severity, threshold, updated_at FROM alert_rules ORDER BY rule_key`;
      return json({
        rules: rows.filter((row) => (RULE_KEYS as readonly string[]).includes(row.rule_key))
          .map((row) => ({ ...row, threshold: resolveThreshold(row.rule_key, row.threshold) })),
      });
    })
    .post('/api/v1/portal/cc/alert-rules/:ruleKey', async ({ request, params, body }) => {
      const user = await guard(request, 'monitor.settings');
      if (user instanceof Response) return user;
      const ruleKey = params.ruleKey as RuleKey;
      if (!(RULE_KEYS as readonly string[]).includes(ruleKey)) return fail(404, 'rule_not_found');
      if (body.threshold) {
        const problem = validateThreshold(ruleKey, body.threshold);
        if (problem) return fail(400, problem);
      }
      return sql.begin(async (tx) => {
        const [row] = await tx`
          UPDATE alert_rules SET
            enabled = coalesce(${body.enabled ?? null}::boolean, enabled),
            severity = coalesce(${body.severity ?? null}::text, severity),
            threshold = CASE WHEN ${body.threshold ? 1 : 0}::int = 1 THEN threshold || ${tx.json((body.threshold ?? {}) as never)} ELSE threshold END,
            updated_at = now()
          WHERE rule_key = ${ruleKey}
          RETURNING rule_key, enabled, severity, threshold`;
        if (!row) return fail(404, 'rule_not_found');
        await audit(tx, { userId: user.id, action: 'alert_rule_changed', detail: { rule: ruleKey, ...body } });
        return json({ rule: { ...row, threshold: resolveThreshold(ruleKey, row.threshold) } });
      });
    }, {
      params: t.Object({ ruleKey: t.String({ maxLength: 40 }) }),
      body: t.Object({
        enabled: t.Optional(t.Boolean()),
        severity: t.Optional(t.Union(SEVERITIES.map((s) => t.Literal(s)))),
        threshold: t.Optional(t.Record(t.String({ maxLength: 40 }), t.Integer())),
      }),
    });
}

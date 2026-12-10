import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import { stateKey, type SettingsLoader, type StateStore } from './heartbeat';
import { modulesJson } from './modules';
import { branchInScope, type Permission } from './permissions';
import { audit, type PortalUser } from './portal-auth';
import { DEFAULT_MONITOR_SETTINGS, deriveStatus, validateSettings, type DerivedStatus, type StoredState } from './pos-status';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const fail = (status: number, code: string) => json({ code }, status);

interface BranchRecord {
  tenant_id: string;
  tenant_name: string;
  branch_id: string;
  branch_name: string;
  installation_id: string | null;
  pos_label: string | null;
  paired_at: string | null;
  last_seen_at: Date | string | null;
  app_version: string | null;
  code_expires_at: string | null;
  modules: Record<string, boolean>;
}

export interface BranchRow extends BranchRecord {
  status: DerivedStatus['status'];
  health: DerivedStatus['health'];
  colour: DerivedStatus['colour'];
  last_heartbeat_at: string | null;
  issues: string[];
  waiting_sync: boolean;
}

const STATUS_ORDER = ['offline', 'warning', 'unknown', 'online', 'closed', 'not_paired'];
const HEALTH_ORDER = ['error', 'warning', 'unknown', 'ok'];
export const SORT_KEYS = ['status', 'shop', 'branch', 'last_heartbeat', 'last_contact', 'version'] as const;
type SortKey = typeof SORT_KEYS[number];

function compareRows(key: SortKey, a: BranchRow, b: BranchRow) {
  const text = (x: string | null, y: string | null) => (x ?? '').localeCompare(y ?? '', 'th');
  switch (key) {
    case 'status':
      return STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status)
        || HEALTH_ORDER.indexOf(a.health) - HEALTH_ORDER.indexOf(b.health)
        || text(a.tenant_name, b.tenant_name) || text(a.branch_name, b.branch_name);
    case 'shop':
      return text(a.tenant_name, b.tenant_name) || text(a.branch_name, b.branch_name);
    case 'branch':
      return text(a.branch_name, b.branch_name) || text(a.tenant_name, b.tenant_name);
    case 'last_heartbeat':
      return text(a.last_heartbeat_at, b.last_heartbeat_at);
    case 'last_contact':
      return (a.last_seen_at ? new Date(a.last_seen_at).getTime() : 0) - (b.last_seen_at ? new Date(b.last_seen_at).getTime() : 0);
    case 'version':
      return text(a.app_version, b.app_version);
  }
}

/** Filters, sorts and pages rows in memory; status depends on Redis, so it cannot be a SQL filter. */
export function pageRows<Row extends BranchRow>(rows: Row[], query: { status?: string; health?: string; sort?: SortKey; dir?: 'asc' | 'desc'; page: number; size: number }) {
  let filtered = rows;
  if (query.status === 'waiting_sync') filtered = filtered.filter((row) => row.waiting_sync);
  else if (query.status === 'registered') filtered = filtered.filter((row) => row.installation_id);
  else if (query.status) filtered = filtered.filter((row) => row.status === query.status);
  if (query.health) filtered = filtered.filter((row) => row.health === query.health);
  const sort = query.sort ?? 'status';
  const sign = query.dir === 'desc' ? -1 : 1;
  const sorted = [...filtered].sort((a, b) => sign * compareRows(sort, a, b));
  const start = (query.page - 1) * query.size;
  return { total: sorted.length, page: query.page, size: query.size, rows: sorted.slice(start, start + query.size) };
}

export function summarize(rows: BranchRow[]) {
  const pos = { online: 0, warning: 0, offline: 0, closed: 0, unknown: 0 };
  let issues = 0;
  let waiting = 0;
  for (const row of rows) {
    if (row.status in pos) pos[row.status as keyof typeof pos] += 1;
    if (row.health === 'warning' || row.health === 'error') issues += 1;
    if (row.waiting_sync) waiting += 1;
  }
  return { pos, health_issues: issues, waiting_sync: waiting };
}

export function controlCenter(options: {
  sql: Sql;
  store?: StateStore;
  settings?: SettingsLoader;
  guard(request: Request, permission: Permission): Promise<PortalUser | Response>;
  now?: () => number;
}) {
  const { sql, store, settings: loader, guard } = options;
  const now = options.now ?? Date.now;

  async function records(filter: { q?: string; tenant?: string; branchId?: string }) {
    const like = filter.q ? `%${filter.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    return sql<BranchRecord[]>`
      SELECT t.id AS tenant_id, t.name AS tenant_name, b.id AS branch_id, b.name AS branch_name,
        c.id AS installation_id, c.label AS pos_label, c.created_at AS paired_at, c.last_seen_at, c.app_version,
        (SELECT max(p.expires_at) FROM connector_pairing_codes p
          WHERE p.tenant_id = b.tenant_id AND p.branch_id = b.id AND p.used_at IS NULL AND p.expires_at > now()) AS code_expires_at,
        ${modulesJson(sql)} AS modules
      FROM branches b
      JOIN tenants t ON t.id = b.tenant_id
      LEFT JOIN connector_installations c ON c.tenant_id = b.tenant_id AND c.branch_id = b.id AND c.revoked_at IS NULL
      WHERE (${like}::text IS NULL OR t.name ILIKE ${like} OR b.name ILIKE ${like} OR c.label ILIKE ${like})
        AND (${filter.tenant ?? null}::uuid IS NULL OR t.id = ${filter.tenant ?? null})
        AND (${filter.branchId ?? null}::uuid IS NULL OR b.id = ${filter.branchId ?? null})`;
  }

  async function states(list: BranchRecord[]) {
    if (!store) return { ok: false, byInstallation: new Map<string, StoredState | null>() };
    const keyed = list.filter((row) => row.installation_id);
    try {
      const values = await store.readMany(keyed.map((row) => stateKey({ tenantId: row.tenant_id, branchId: row.branch_id, installationId: row.installation_id! })));
      return { ok: true, byInstallation: new Map(keyed.map((row, index) => [row.installation_id!, values[index]])) };
    } catch {
      return { ok: false, byInstallation: new Map<string, StoredState | null>() };
    }
  }

  async function rows(filter: { q?: string; tenant?: string; branchId?: string }) {
    const [list, settings] = await Promise.all([records(filter), loader?.get() ?? DEFAULT_MONITOR_SETTINGS]);
    const { ok, byInstallation } = await states(list);
    const at = now();
    const built = list.map((record): BranchRow & { state: StoredState | null; derived: DerivedStatus } => {
      const state = record.installation_id ? byInstallation.get(record.installation_id) ?? null : null;
      const derived = deriveStatus({ paired: !!record.installation_id, state, now: at, lastSeenAt: record.last_seen_at }, settings);
      return {
        ...record,
        status: derived.status,
        health: derived.health,
        colour: derived.colour,
        last_heartbeat_at: state?.received_at ?? null,
        issues: derived.issues,
        waiting_sync: derived.waiting_sync,
        state,
        derived,
      };
    });
    return { redisOk: ok, settings, rows: built };
  }

  const strip = ({ state: _state, derived: _derived, ...row }: BranchRow & { state: unknown; derived: unknown }) => row;

  return new Elysia()
    .get('/api/v1/portal/cc/overview', async ({ request }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      if (!loader) return fail(404, 'monitoring_disabled');
      const [{ redisOk, rows: all, settings }, [counts], recent, [reports], [incidents]] = await Promise.all([
        rows({}),
        sql<{ tenants: number; branches: number }[]>`SELECT (SELECT count(*) FROM tenants)::int AS tenants, (SELECT count(*) FROM branches)::int AS branches`,
        sql`
          SELECT h.changed_at, h.status, h.health, h.reason, t.name AS tenant_name, b.name AS branch_name, h.branch_id
          FROM pos_status_history h
          JOIN branches b ON b.id = h.branch_id AND b.tenant_id = h.tenant_id
          JOIN tenants t ON t.id = h.tenant_id
          ORDER BY h.changed_at DESC LIMIT 20`,
        sql<{ newest: string | null }[]>`SELECT max(updated_at) AS newest FROM branch_daily_reports`,
        sql<{ total: number; critical: number; error: number; warning: number }[]>`
          SELECT count(*)::int AS total, count(*) FILTER (WHERE severity = 'critical')::int AS critical,
            count(*) FILTER (WHERE severity = 'error')::int AS error, count(*) FILTER (WHERE severity = 'warning')::int AS warning
          FROM incidents WHERE status <> 'resolved'`,
      ]);
      const heartbeats = all.map((row) => row.last_heartbeat_at).filter((value): value is string => !!value).sort();
      return json({
        generated_at: new Date(now()).toISOString(),
        shops: counts.tenants,
        branches: counts.branches,
        pos_registered: all.filter((row) => row.installation_id).length,
        ...summarize(all),
        open_incidents: incidents,
        cloud: { api: 'ok', database: 'ok', redis: redisOk ? 'ok' : 'error' },
        freshness: { newest_heartbeat_at: heartbeats.at(-1) ?? null, newest_report_at: reports?.newest ?? null },
        attention: all.filter((row) => row.status === 'offline' || row.status === 'warning' || row.health === 'error' || row.health === 'warning')
          .sort((a, b) => compareRows('status', a, b)).slice(0, 10).map(strip),
        recent_changes: recent,
        settings,
      });
    })
    .get('/api/v1/portal/cc/branches', async ({ request, query }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      const { redisOk, rows: all } = await rows({ q: query.q?.trim() || undefined, tenant: query.tenant });
      const page = pageRows(all, {
        status: query.status, health: query.health, sort: query.sort, dir: query.dir,
        page: query.page ?? 1, size: query.size ?? 25,
      });
      const branchIds = page.rows.map((row) => row.branch_id);
      const counts = branchIds.length ? await sql<{ branch_id: string; total: number }[]>`
        SELECT branch_id, count(*)::int AS total
        FROM incidents
        WHERE status <> 'resolved' AND branch_id = ANY(${branchIds}::uuid[])
        GROUP BY branch_id` : [];
      const byBranch = new Map(counts.map(({ branch_id, total }) => [branch_id, total]));
      const unknown = { status: 'unknown', colour: 'grey' };
      return json({ redis: redisOk ? 'ok' : 'error', ...page, rows: page.rows.map((row) => ({
        ...strip(row),
        qr_ordering: row.modules.qr_ordering === false ? { status: 'off', colour: 'grey' }
          : row.derived.stale ? unknown : row.derived.services.qr_ordering,
        kds: row.derived.stale ? unknown : row.derived.services.kds,
        open_incidents: byBranch.get(row.branch_id) ?? 0,
      })) });
    }, {
      query: t.Object({
        q: t.Optional(t.String({ maxLength: 100 })),
        tenant: t.Optional(t.String({ format: 'uuid' })),
        status: t.Optional(t.Union(['online', 'warning', 'offline', 'closed', 'unknown', 'not_paired', 'waiting_sync', 'registered'].map((s) => t.Literal(s)))),
        health: t.Optional(t.Union(['ok', 'warning', 'error', 'unknown'].map((s) => t.Literal(s)))),
        sort: t.Optional(t.Union(SORT_KEYS.map((s) => t.Literal(s)))),
        dir: t.Optional(t.Union([t.Literal('asc'), t.Literal('desc')])),
        page: t.Optional(t.Numeric({ minimum: 1, maximum: 100_000 })),
        size: t.Optional(t.Numeric({ minimum: 5, maximum: 100 })),
      }),
    })
    .get('/api/v1/portal/cc/branches/:branchId', async ({ request, params }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      if (!(await branchInScope(sql, user, params.branchId))) return fail(404, 'branch_not_found');
      const [{ redisOk, rows: found }, history, [device]] = await Promise.all([
        rows({ branchId: params.branchId }),
        sql`
          SELECT changed_at, status, health, reason, snapshot FROM pos_status_history
          WHERE branch_id = ${params.branchId} ORDER BY changed_at DESC LIMIT 50`,
        sql<{ device_info: unknown }[]>`
          SELECT device_info FROM connector_installations WHERE branch_id = ${params.branchId} AND revoked_at IS NULL`,
      ]);
      const row = found[0];
      if (!row) return fail(404, 'branch_not_found');
      const beat = row.state?.heartbeat;
      return json({
        redis: redisOk ? 'ok' : 'error',
        branch: strip(row),
        derived: row.derived,
        device: beat?.device ?? device?.device_info ?? null,
        health: beat?.health ?? null,
        business_open: beat?.business_open ?? null,
        sync: beat?.sync ?? null,
        sent_at: beat?.sent_at ?? null,
        history,
      });
    }, { params: t.Object({ branchId: t.String({ format: 'uuid' }) }) })
    .get('/api/v1/portal/cc/settings', async ({ request }) => {
      const user = await guard(request, 'monitor.read');
      if (user instanceof Response) return user;
      if (!loader) return fail(404, 'monitoring_disabled');
      return json({ settings: await loader.get(), defaults: DEFAULT_MONITOR_SETTINGS });
    })
    .post('/api/v1/portal/cc/settings', async ({ request, body }) => {
      const user = await guard(request, 'monitor.settings');
      if (user instanceof Response) return user;
      if (!loader) return fail(404, 'monitoring_disabled');
      const problem = validateSettings(body.settings);
      if (problem) return fail(400, problem.split(':')[0]);
      await sql.begin(async (tx) => {
        await tx`UPDATE monitor_settings SET settings = ${tx.json(body.settings as never)}, updated_at = now() WHERE id`;
        await audit(tx, { userId: user.id, action: 'monitor_settings_changed', detail: body.settings });
      });
      loader.invalidate();
      return json({ settings: await loader.get() });
    }, { body: t.Object({ settings: t.Record(t.String({ maxLength: 40 }), t.Integer()) }) });
}

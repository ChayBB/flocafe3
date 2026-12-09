import { Elysia, t } from 'elysia';
import type { Sql } from 'postgres';
import { bearer, sha256 } from '../../../packages/shared/src/index';

/** First DNS label of a branch's own QR host, for example `qr-siam` in `qr-siam.aiwittaya.com`. */
export const BRANCH_QR_HOST_LABEL = /^qr-[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$/;
const DOMAIN = /^(?=.{1,200}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const UUID = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

export interface BranchRef {
  tenant_id: string;
  branch_id: string;
}

export interface BranchQrHostLookup {
  branchForLabel(label: string): Promise<BranchRef | null>;
  branchForSession(tokenHash: string): Promise<BranchRef | null>;
  branchForTableKey(tableKey: string): Promise<BranchRef | null>;
}

/** The parent domain of branch QR hosts; unset or invalid turns branch hosts off. */
export function branchQrHostDomain(raw = process.env.QR_BRANCH_HOST_DOMAIN): string | null {
  const domain = raw?.trim().toLowerCase();
  return domain && DOMAIN.test(domain) ? domain : null;
}

export function branchQrOrigin(label: string, domain: string): string {
  return `https://${label}.${domain}`;
}

/** The QR host label of the request, or null when it is not on a branch QR host. */
function requestLabel(request: Request, domain: string): string | null {
  const host = URL.parse(request.url)?.hostname.toLowerCase() ?? '';
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return null;
  const label = host.slice(0, -suffix.length);
  return label.startsWith('qr-') && !label.includes('.') ? label : null;
}

const CUSTOMER_ROUTES: Record<string, RegExp> = {
  GET: /^\/api\/v1\/(menu|table-session\/orders|menu-images\/[^/]+|menu-images\/branding\/[^/]+)$/,
  HEAD: /^\/api\/v1\/(menu-images\/[^/]+|menu-images\/branding\/[^/]+)$/,
  POST: /^\/api\/v1\/(orders|table-qr\/session|table-session\/bill-request|recommendation-events)$/,
};

const same = (a: BranchRef | null, b: BranchRef) =>
  a?.tenant_id === b.tenant_id && a.branch_id === b.branch_id;

const refuse = (status: number, error: string) =>
  Response.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } });

/**
 * A branch QR host answers only that branch's guests: customer routes only, and a table key or table
 * session from another branch is refused as if it did not exist.
 */
export function branchQrHostGuard({
  lookup,
  domain = branchQrHostDomain(),
}: {
  lookup: BranchQrHostLookup;
  domain?: string | null;
}) {
  return new Elysia({ name: 'branch-qr-host-guard' }).onBeforeHandle(
    { as: 'global' },
    async ({ request, body }) => {
      if (!domain) return;
      const label = requestLabel(request, domain);
      if (label === null) return;
      const path = URL.parse(request.url)?.pathname ?? '';
      if (!BRANCH_QR_HOST_LABEL.test(label) || !CUSTOMER_ROUTES[request.method]?.test(path))
        return refuse(404, 'not found');
      const branch = await lookup.branchForLabel(label);
      if (!branch) return refuse(404, 'not found');
      const secret = bearer(request);
      if (secret) {
        const owner = await lookup.branchForSession(sha256(secret));
        if (owner && !same(owner, branch)) return refuse(401, 'invalid session');
        return;
      }
      if (request.method === 'POST' && path === '/api/v1/table-qr/session') {
        const key = (body as { table_key?: unknown } | undefined)?.table_key;
        const owner =
          typeof key === 'string' && UUID.test(key) ? await lookup.branchForTableKey(key) : null;
        if (!same(owner, branch)) return refuse(409, 'table closed');
        return;
      }
      if (path === '/api/v1/menu') {
        const key = request.headers.get('x-flo-table-key');
        const owner = key && UUID.test(key) ? await lookup.branchForTableKey(key) : null;
        if (!same(owner, branch)) return refuse(404, 'table not found');
      }
    },
  );
}

/** Lookups run before any tenant is known, as the API's own role (outside row-level security). */
export function postgresBranchQrHostLookup(sql: Sql): BranchQrHostLookup {
  return {
    async branchForLabel(label) {
      const [row] = await sql<BranchRef[]>`
        SELECT tenant_id, id AS branch_id FROM branches WHERE qr_host_label = ${label}`;
      return row ?? null;
    },
    async branchForSession(tokenHash) {
      const [row] = await sql<BranchRef[]>`
        SELECT tenant_id, branch_id FROM table_sessions WHERE token_hash = ${tokenHash}`;
      return row ?? null;
    },
    async branchForTableKey(tableKey) {
      const [row] = await sql<BranchRef[]>`
        SELECT tenant_id, branch_id FROM dining_tables WHERE qr_public_id = ${tableKey}`;
      return row ?? null;
    },
  };
}

/** Administrator sets or clears a branch's QR host label once its DNS and edge are ready. */
export function branchQrHostAdmin({
  isAdmin,
  setLabel,
  domain = branchQrHostDomain(),
}: {
  isAdmin(request: Request): boolean;
  setLabel(scope: BranchRef, label: string | null): Promise<'set' | 'missing' | 'taken'>;
  domain?: string | null;
}) {
  return new Elysia({ name: 'branch-qr-host-admin' }).put(
    '/api/v1/admin/branch-qr-host',
    async ({ request, body }) => {
      const headers = { 'Cache-Control': 'no-store' };
      if (!isAdmin(request)) return Response.json({ error: 'unauthorized' }, { status: 401, headers });
      if (!domain)
        return Response.json({ error: 'branch QR hosts are not configured' }, { status: 503, headers });
      const result = await setLabel(body, body.label);
      if (result === 'missing') return Response.json({ error: 'branch not found' }, { status: 404, headers });
      if (result === 'taken') return Response.json({ error: 'label in use' }, { status: 409, headers });
      return Response.json(
        { label: body.label, origin: body.label ? branchQrOrigin(body.label, domain) : null },
        { headers },
      );
    },
    {
      body: t.Object({
        tenant_id: t.String({ format: 'uuid' }),
        branch_id: t.String({ format: 'uuid' }),
        label: t.Union([t.Null(), t.String({ pattern: BRANCH_QR_HOST_LABEL.source })]),
      }),
    },
  );
}

export function postgresBranchQrHostLabelWriter(sql: Sql) {
  return async (scope: BranchRef, label: string | null): Promise<'set' | 'missing' | 'taken'> => {
    try {
      const rows = await sql`
        UPDATE branches SET qr_host_label = ${label}
        WHERE tenant_id = ${scope.tenant_id} AND id = ${scope.branch_id} RETURNING id`;
      return rows.length ? 'set' : 'missing';
    } catch (error) {
      if ((error as { code?: string }).code === '23505') return 'taken';
      throw error;
    }
  };
}

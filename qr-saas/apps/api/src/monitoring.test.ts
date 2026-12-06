import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';

const databaseUrl = process.env.QR_NOTIFICATION_TEST_DATABASE_URL;
const redisUrl = process.env.QR_NOTIFICATION_TEST_REDIS_URL;

test.skipIf(!databaseUrl || !redisUrl)(
  'paired POS heartbeats feed the Control Center for admin and support only',
  async () => {
    const url = new URL(databaseUrl!);
    if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
      throw Error('Use a loopback test database');
    const sql = postgres(databaseUrl!, { max: 1, onnotice: () => {} });
    const schema = `monitor_${randomUUID().replaceAll('-', '')}`;
    let api: Bun.Subprocess<'ignore', 'pipe', 'pipe'> | undefined;
    try {
      await sql.unsafe(`CREATE SCHEMA ${schema}`);
      await sql.unsafe(`SET search_path TO ${schema}, public`);
      for (const file of [...new Bun.Glob('*.sql').scanSync('db/migrations')].sort()) {
        await sql.begin(async (tx) => {
          await tx.unsafe(await Bun.file(`db/migrations/${file}`).text());
        });
      }
      const scoped = new URL(databaseUrl!);
      scoped.searchParams.set('options', `-csearch_path=${schema},public`);
      const env = { ...process.env, DATABASE_URL: scoped.href, PORTAL_PUBLIC_ORIGIN: 'https://portal.example.test' };
      const bootstrap = Bun.spawnSync([process.execPath, 'run', 'scripts/create-admin.ts', 'admin@example.test', 'Cloud admin'], { env });
      expect(bootstrap.exitCode).toBe(0);
      const adminInvite = /#invite=([A-Za-z0-9_-]+)/.exec(bootstrap.stdout.toString())![1];

      api = Bun.spawn([process.execPath, 'run', 'apps/api/src/index.ts'], {
        env: { ...env, REDIS_URL: redisUrl!, PORT: '0', ADMIN_BOOTSTRAP_TOKEN: 'fixture-admin-monitor-only-0123456789', ALLOW_LEGACY_CONNECTOR_TOKEN: 'false', PORTAL_V1_MONITOR: 'on' },
        stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
      });
      const errors = new Response(api.stderr).text();
      const reader = api.stdout.getReader();
      let output = '';
      const port = await Promise.race([
        (async () => {
          while (true) {
            const { value, done } = await reader.read();
            if (done) throw Error(`Cloud API did not start: ${await errors}`);
            output += new TextDecoder().decode(value);
            const matched = /QR API listening (\d+)/.exec(output);
            if (matched) return matched[1];
          }
        })(),
        Bun.sleep(15000).then(() => { throw Error('Cloud API startup timed out'); }),
      ]);
      const base = `http://127.0.0.1:${port}`;
      const call = async (path: string, init: { session?: string; body?: object; bearer?: string } = {}) => {
        const response = await fetch(`${base}${path}`, {
          method: init.body ? 'POST' : 'GET',
          headers: {
            'content-type': 'application/json',
            'x-flo-portal': '1',
            ...(init.session ? { cookie: `flo_portal=${init.session}` } : {}),
            ...(init.bearer ? { authorization: `Bearer ${init.bearer}` } : {}),
          },
          body: init.body ? JSON.stringify(init.body) : undefined,
        });
        const text = await response.text();
        let body: any = text;
        try { body = JSON.parse(text); } catch { /* not json */ }
        return { status: response.status, body, cookie: response.headers.get('set-cookie') };
      };
      const accept = async (inviteUrl: string, password: string) => {
        const tokenValue = /#invite=([A-Za-z0-9_-]+)/.exec(inviteUrl)![1];
        const reply = await call('/api/v1/portal/invite/accept', { body: { token: tokenValue, password } });
        return /flo_portal=([^;]*)/.exec(reply.cookie ?? '')![1];
      };
      const admin = await accept(`#invite=${adminInvite}`, 'correct horse battery');

      const north = (await call('/api/v1/portal/admin/shops', { session: admin, body: { shop: 'Kuk Nop', branch: 'Hat Yai' } })).body;
      const south = (await call('/api/v1/portal/admin/shops', { session: admin, body: { shop: 'Kuk Chim', branch: 'Songkhla' } })).body;
      const code = (await call(`/api/v1/portal/admin/branches/${north.branch_id}/pairing-code`, { session: admin, body: {} })).body.code;
      const pos = (await call('/api/v1/connectors/pair', { body: { code } })).body.connector_token as string;

      const before = await call('/api/v1/portal/cc/overview', { session: admin });
      expect(before.status).toBe(200);
      expect(before.body).toMatchObject({ shops: 2, branches: 2, pos_registered: 1, pos: { unknown: 1, online: 0 } });

      const heartbeat = {
        v: 1, sent_at: new Date().toISOString(), app_version: '3.14.0', device: { os: 'win32' },
        health: { cpu_percent: 12, ram_used_percent: 50, ram_total_mb: 8192, disk_used_percent: 95, disk_free_mb: 1000 },
        business_open: true, services: { database: { status: 'ok' }, printer: { status: 'error', detail: 'timeout' } },
        sync: { outbox_pending: 2, outbox_oldest_s: 10 },
      };
      const sent = await call('/api/v1/connectors/heartbeat', { bearer: pos, body: { ...heartbeat, tenant_id: south.tenant_id } });
      expect(sent.status).toBe(200);
      expect(sent.body.interval_s).toBe(30);

      const after = (await call('/api/v1/portal/cc/overview', { session: admin })).body;
      expect(after.pos.online).toBe(1);
      expect(after.waiting_sync).toBe(1);
      expect(after.health_issues).toBe(1);
      expect(after.recent_changes[0]).toMatchObject({ branch_name: 'Hat Yai', status: 'online', health: 'error' });

      const table = (await call('/api/v1/portal/cc/branches?size=5&sort=shop', { session: admin })).body;
      expect(table.total).toBe(2);
      expect(table.rows.map((r: any) => [r.branch_name, r.status])).toEqual([['Songkhla', 'not_paired'], ['Hat Yai', 'online']]);
      expect(table.rows.find((row: { branch_id: string }) => row.branch_id === north.branch_id)).toMatchObject({
        qr_ordering: { status: 'unknown', colour: 'grey' }, kds: { status: 'unknown', colour: 'grey' }, open_incidents: 0,
      });
      expect((await call('/api/v1/portal/cc/branches?status=registered', { session: admin })).body.total).toBe(1);
      expect((await call('/api/v1/portal/cc/branches?q=hat', { session: admin })).body.total).toBe(1);
      expect((await call('/api/v1/portal/cc/branches?status=not_paired', { session: admin })).body.rows[0].branch_name).toBe('Songkhla');

      const detail = (await call(`/api/v1/portal/cc/branches/${north.branch_id}`, { session: admin })).body;
      expect(detail.derived.services.printer).toMatchObject({ status: 'error', colour: 'red' });
      expect(detail.derived.issues).toEqual(expect.arrayContaining(['printer_error', 'disk_high']));
      expect(detail.history).toHaveLength(1);
      const [stored] = await sql`SELECT h.tenant_id, c.app_version FROM pos_status_history h JOIN connector_installations c ON c.id = h.installation_id`;
      expect(stored).toMatchObject({ tenant_id: north.tenant_id, app_version: '3.14.0' });

      const supportInvite = (await call('/api/v1/portal/admin/users', { session: admin, body: { email: 'help@example.test', display_name: 'Help', role: 'support' } })).body.invite_url;
      expect(supportInvite).toContain('/admin/login#invite=');
      const support = await accept(supportInvite, 'support password 1');
      expect((await call('/api/v1/portal/cc/overview', { session: support })).status).toBe(200);
      expect((await call('/api/v1/portal/admin/shops', { session: support })).status).toBe(200);
      expect((await call('/api/v1/portal/admin/shops', { session: support, body: { shop: 'X', branch: 'Y' } })).status).toBe(403);
      expect((await call('/api/v1/portal/admin/users', { session: support })).status).toBe(403);
      expect((await call('/api/v1/portal/cc/settings', { session: support, body: { settings: { warning_after_s: 90 } } })).status).toBe(403);
      expect((await call('/api/v1/portal/owner/shop', { session: support })).status).toBe(403);

      expect((await call('/api/v1/portal/cc/settings', { session: admin, body: { settings: { warning_after_s: 30 } } })).body.code).toBe('warning_must_exceed_interval');
      const saved = await call('/api/v1/portal/cc/settings', { session: admin, body: { settings: { warning_after_s: 90, offline_after_s: 200 } } });
      expect(saved.body.settings).toMatchObject({ warning_after_s: 90, offline_after_s: 200, heartbeat_interval_s: 30 });

      const ownerInvite = (await call('/api/v1/portal/admin/users', { session: admin, body: { email: 'owner@chim.test', display_name: 'Chim', role: 'owner', tenant_id: south.tenant_id } })).body.invite_url;
      const owner = await accept(ownerInvite, 'owner password 1');
      expect((await call('/api/v1/portal/cc/overview', { session: owner })).status).toBe(403);
      expect((await call(`/api/v1/portal/cc/branches/${north.branch_id}`, { session: owner })).status).toBe(403);

      const deleted = await call(`/api/v1/portal/admin/shops/${north.tenant_id}/delete`, { session: admin, body: { confirm_name: 'Kuk Nop' } });
      expect(deleted.status).toBe(200);
      expect((await sql`SELECT count(*)::int AS n FROM pos_status_history`)[0].n).toBe(0);
    } finally {
      if (api) {
        api.kill();
        await api.exited;
      }
      await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await sql.end();
    }
  },
  60000,
);

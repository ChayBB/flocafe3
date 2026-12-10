import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import Redis from 'ioredis';
import { monitorSettingsLoader, redisStateStore } from './heartbeat';
import { applyFindings, evaluateRules, loadInputs, loadRules, ramTracker } from './incidents';

const databaseUrl = process.env.QR_NOTIFICATION_TEST_DATABASE_URL;
const redisUrl = process.env.QR_NOTIFICATION_TEST_REDIS_URL;

test.skipIf(!databaseUrl || !redisUrl)(
  'POS events raise deduplicated incidents that staff can manage and that clear themselves',
  async () => {
    const url = new URL(databaseUrl!);
    if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
      throw Error('Use a loopback test database');
    const sql = postgres(databaseUrl!, { max: 1, onnotice: () => {} });
    const redis = new Redis(redisUrl!);
    const schema = `incidents_${randomUUID().replaceAll('-', '')}`;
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
        env: { ...env, REDIS_URL: redisUrl!, PORT: '0', ADMIN_BOOTSTRAP_TOKEN: 'fixture-admin-incidents-only-0123456789', ALLOW_LEGACY_CONNECTOR_TOKEN: 'false', PORTAL_V1_MONITOR: 'on' },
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

      const heartbeat = {
        v: 1, sent_at: new Date().toISOString(), app_version: '3.14.0', device: { os: 'win32' },
        health: { cpu_percent: 12, ram_used_percent: 50, ram_total_mb: 8192, disk_used_percent: 95, disk_free_mb: 1000 },
        business_open: true, services: { database: { status: 'ok' } },
      };
      expect((await call('/api/v1/connectors/heartbeat', { bearer: pos, body: heartbeat })).status).toBe(200);

      const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
      const event = (type: string, extra: Record<string, unknown> = {}) => ({ event_id: randomUUID(), type, occurred_at: ago(1), ...extra });
      const kitchen = event('kitchen.started', { order_ref: '501', occurred_at: ago(30), metadata: { standard_minutes: 20 } });
      const batch = [
        kitchen,
        event('printer.job_failed', { metadata: { kind: 'kot', failure_class: 'timeout' } }),
        event('printer.job_failed', { metadata: { kind: 'kot', failure_class: 'timeout' } }),
        event('printer.job_failed', { metadata: { kind: 'kot', failure_class: 'timeout' } }),
        event('qr.order_failed', { metadata: { reason_code: 'pos_price_changed' } }),
        event('qr.order_failed', { metadata: { reason_code: 'pos_price_changed' } }),
        event('qr.order_failed', { metadata: { reason_code: 'pos_price_changed' } }),
      ];
      const uploaded = await call('/api/v1/connectors/events', { bearer: pos, body: { v: 1, events: batch, tenant_id: south.tenant_id } });
      expect(uploaded.status).toBe(200);
      expect(uploaded.body.results.every((r: any) => r.result === 'accepted')).toBe(true);
      const again = await call('/api/v1/connectors/events', { bearer: pos, body: { v: 1, events: batch.slice(0, 2) } });
      expect(again.body.results.map((r: any) => r.result)).toEqual(['duplicate', 'duplicate']);
      expect((await call('/api/v1/connectors/events', { body: { v: 1, events: batch } })).status).toBe(401);
      const [counts] = await sql`SELECT count(*) FILTER (WHERE source = 'pos')::int AS pos, count(*) FILTER (WHERE tenant_id = ${south.tenant_id})::int AS south,
        count(*) FILTER (WHERE event_type = 'security.pairing_used')::int AS paired, count(*) FILTER (WHERE event_type = 'pos.status_changed')::int AS status
        FROM pos_events`;
      expect(counts).toEqual({ pos: 7, south: 0, paired: 1, status: 1 });

      const store = redisStateStore(redis);
      const settings = monitorSettingsLoader(sql);
      const ram = ramTracker();
      const cycle = async () => {
        const rules = await loadRules(sql);
        const inputs = await loadInputs(sql, store, await settings.get(), rules, Date.now());
        const { findings, evaluated } = evaluateRules(rules, inputs, ram);
        return applyFindings(sql, findings, evaluated);
      };
      expect((await cycle()).opened).toBe(4);
      expect((await cycle()).opened).toBe(0);
      const listed = (await call('/api/v1/portal/cc/incidents', { session: admin })).body;
      expect(listed.total).toBe(4);
      expect(listed.incidents.map((i: any) => i.rule_key).sort()).toEqual(['disk_high', 'kitchen_overdue', 'printer_errors', 'qr_retry_exceeded']);
      expect(listed.incidents.every((i: any) => i.branch_name === 'Hat Yai' && i.occurrences === 1)).toBe(true);
      expect((await call('/api/v1/portal/cc/overview', { session: admin })).body.open_incidents).toMatchObject({ total: 4, error: 2, warning: 2 });

      const printer = listed.incidents.find((i: any) => i.rule_key === 'printer_errors');
      expect(listed.counts).toMatchObject({ open: 4, resolved: 0, warning: 2 });
      expect((await call(`/api/v1/portal/cc/incidents/${printer.id}/events`, { session: admin })).body.events).toHaveLength(3);
      const assigned = await call(`/api/v1/portal/cc/incidents/${printer.id}/assignment`, { session: admin, body: { claim: true } });
      expect(assigned.status).toBe(200);
      expect(assigned.body.assigned_to).toBeTruthy();
      expect((await call(`/api/v1/portal/cc/incidents/${printer.id}/assignment`, { session: admin, body: { claim: false } })).body.assigned_to).toBeNull();
      expect((await call(`/api/v1/portal/cc/incidents/${printer.id}/ack`, { session: admin, body: {} })).body.status).toBe('acknowledged');
      expect((await call(`/api/v1/portal/cc/incidents/${printer.id}/ack`, { session: admin, body: {} })).status).toBe(409);
      expect((await call(`/api/v1/portal/cc/incidents/999999/ack`, { session: admin, body: {} })).status).toBe(404);
      expect((await call(`/api/v1/portal/cc/incidents/${printer.id}/resolve`, { session: admin, body: { note: 'Replaced cable' } })).body.status).toBe('resolved');
      const [audit] = await sql`SELECT action, detail FROM portal_audit WHERE action = 'incident_resolve'`;
      expect(audit.detail).toMatchObject({ rule: 'printer_errors', note: 'Replaced cable' });
      expect((await cycle()).opened).toBe(1);

      const supportInvite = (await call('/api/v1/portal/admin/users', { session: admin, body: { email: 'help@example.test', display_name: 'Help', role: 'support' } })).body.invite_url;
      const support = await accept(supportInvite, 'support password 1');
      const disk = listed.incidents.find((i: any) => i.rule_key === 'disk_high');
      expect((await call(`/api/v1/portal/cc/incidents/${disk.id}/progress`, { session: support, body: {} })).body.status).toBe('in_progress');
      expect((await call('/api/v1/portal/cc/alert-rules/printer_errors', { session: support, body: { enabled: false } })).status).toBe(403);
      expect((await call('/api/v1/portal/cc/alert-rules/printer_errors', { session: admin, body: { threshold: { consecutive: 0 } } })).status).toBe(400);
      expect((await call('/api/v1/portal/cc/alert-rules/printer_errors', { session: admin, body: { threshold: { consecutive: 5 } } })).body.rule.threshold).toEqual({ consecutive: 5 });
      const ownerInvite = (await call('/api/v1/portal/admin/users', { session: admin, body: { email: 'owner@nop.test', display_name: 'Nop', role: 'owner', tenant_id: north.tenant_id } })).body.invite_url;
      const owner = await accept(ownerInvite, 'owner password 1');
      expect((await call('/api/v1/portal/cc/incidents', { session: owner })).status).toBe(403);
      expect((await call('/api/v1/portal/cc/events', { session: owner })).status).toBe(403);
      expect((await call(`/api/v1/portal/cc/incidents/${disk.id}/resolve`, { session: owner, body: {} })).status).toBe(403);

      const snapshot = { v: 1, captured_at: new Date().toISOString(), currency: 'THB', truncated: false, orders: [],
        kitchen: { pending: 3, preparing: 1, ready: 0, overdue: 1 } };
      expect((await call('/api/v1/connectors/business-live', { bearer: pos, body: snapshot })).status).toBe(200);
      expect((await call(`/api/v1/portal/owner/live/${north.branch_id}`, { session: owner })).body.snapshot.kitchen).toEqual(snapshot.kitchen);
      expect((await call(`/api/v1/portal/owner/live/${south.branch_id}`, { session: owner })).status).toBe(404);
      expect((await call(`/api/v1/portal/owner/live/${north.branch_id}`, { session: support })).status).toBe(403);
      const ownerFeed = await call('/api/v1/portal/owner/notifications', { session: owner });
      expect(ownerFeed.status).toBe(200);
      expect(ownerFeed.body.notifications.every((notification: any) => notification.branch_id === north.branch_id && !('detail' in notification))).toBe(true);
      expect(ownerFeed.body.notifications.map((notification: any) => notification.kind)).not.toContain('disk_high');
      expect((await call(`/api/v1/portal/owner/notifications?branch=${south.branch_id}`, { session: owner })).status).toBe(404);
      expect((await call('/api/v1/portal/owner/notifications', { session: support })).status).toBe(403);
      const filtered = await call(`/api/v1/portal/cc/events?tenant=${north.tenant_id}&branch=${north.branch_id}&order=501&from=${encodeURIComponent(ago(45))}&to=${encodeURIComponent(ago(20))}`, { session: support });
      expect(filtered.body.events.map((row: any) => row.event_id)).toEqual([kitchen.event_id]);
      await call('/api/v1/connectors/events', { bearer: pos, body: { v: 1, events: [event('kitchen.ready', { order_ref: '501' })] } });
      await cycle();
      await cycle();
      const [kitchenIncident] = await sql`SELECT status, auto_resolved FROM incidents WHERE rule_key = 'kitchen_overdue'`;
      expect(kitchenIncident).toEqual({ status: 'resolved', auto_resolved: true });
      const [printerOpen] = await sql`SELECT count(*)::int AS n FROM incidents WHERE rule_key = 'printer_errors' AND status <> 'resolved'`;
      expect(printerOpen.n).toBe(0);

      const first = (await call('/api/v1/portal/cc/events?size=5', { session: admin })).body;
      expect(first.events).toHaveLength(5);
      const second = (await call(`/api/v1/portal/cc/events?size=5&cursor=${first.next_cursor}`, { session: admin })).body;
      const ids = new Set([...first.events, ...second.events].map((e: any) => e.event_id));
      expect(ids.size).toBe(first.events.length + second.events.length);
      expect((await call('/api/v1/portal/cc/events?type=printer', { session: admin })).body.events.every((e: any) => e.event_type.startsWith('printer.'))).toBe(true);
      expect((await call('/api/v1/portal/cc/events?cursor=bad', { session: admin })).status).toBe(400);

      expect((await call(`/api/v1/portal/admin/branches/${north.branch_id}/revoke-pos`, { session: admin, body: { confirm_name: 'Hat Yai' } })).status).toBe(200);
      expect((await sql`SELECT count(*)::int AS n FROM pos_events WHERE event_type = 'security.pos_revoked'`)[0].n).toBe(1);
      await cycle();
      await cycle();
      expect((await sql`SELECT count(*)::int AS n FROM incidents WHERE rule_key = 'disk_high' AND status <> 'resolved'`)[0].n).toBe(0);

      expect((await call(`/api/v1/portal/admin/shops/${north.tenant_id}/delete`, { session: admin, body: { confirm_name: 'Kuk Nop' } })).status).toBe(200);
      const [left] = await sql`SELECT (SELECT count(*) FROM pos_events)::int AS events, (SELECT count(*) FROM incidents)::int AS incidents`;
      expect(left).toEqual({ events: 0, incidents: 0 });
    } finally {
      if (api) {
        api.kill();
        await api.exited;
      }
      await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await sql.end();
      redis.disconnect();
    }
  },
  90000,
);

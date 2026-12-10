import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { sha256 } from '../../../packages/shared/src/index';
import { posTableQr } from './pos-table-qr';

const testUrl = process.env.QR_NOTIFICATION_TEST_DATABASE_URL;

test.skipIf(!testUrl)(
  'POS stickers retain their key and active tables recover without manual reopening',
  async () => {
    const url = new URL(testUrl!);
    if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
      throw Error('Use a loopback test database');
    const sql = postgres(testUrl!, { max: 1 });
    const tenantId = randomUUID();
    const branchId = randomUUID();
    try {
      await sql`CREATE TEMP TABLE dining_tables (
      id uuid DEFAULT gen_random_uuid(), qr_public_id uuid DEFAULT gen_random_uuid(),
      tenant_id uuid, branch_id uuid, name text, pos_table_id text, pos_installation_id uuid,
      qr_ordering_until timestamptz, qr_session_generation uuid,
      bill_awaiting_payment boolean NOT NULL DEFAULT false,
      pos_active_order_numbers jsonb,
      pos_active_orders_synced_at timestamptz,
      bill_requested_at timestamptz, pos_bill jsonb,
      UNIQUE(tenant_id, branch_id, pos_table_id)
    )`;
      await sql`CREATE TEMP TABLE table_sessions (
      id uuid DEFAULT gen_random_uuid(), created_at timestamptz DEFAULT clock_timestamp(),
      tenant_id uuid, branch_id uuid, table_id uuid, token_hash text,
      expires_at timestamptz, revoked_at timestamptz, qr_generation uuid
    )`;
      await sql`CREATE TEMP TABLE connector_installations (id uuid, tenant_id uuid, branch_id uuid, revoked_at timestamptz)`;
      await sql`CREATE TEMP TABLE branch_modules (tenant_id uuid, branch_id uuid, module text, enabled boolean)`;
      await sql.unsafe(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'qr_app') THEN CREATE ROLE qr_app NOLOGIN; END IF; END $$`);
      await sql.unsafe('GRANT ALL ON dining_tables, table_sessions, connector_installations, branch_modules TO qr_app');
      const app = posTableQr({
        sql,
        publicOrigin: 'https://ordering.example',
        authorize: (request) =>
          request.headers.get('authorization') === 'Bearer fixture'
            ? { tenantId, branchId, installationId: null }
            : null,
      });
      const call = (path: string, body: object, admin = false) =>
        app.handle(
          new Request(`https://ordering.example${path}`, {
            method: 'POST',
            body: JSON.stringify(body),
            headers: {
              'content-type': 'application/json',
              ...(admin ? { authorization: 'Bearer fixture' } : {}),
            },
          }),
        );
      const connector = '/api/v1/connectors/table-qr';
      const guest = '/api/v1/table-qr/session';
      const table = { action: 'open', pos_table_id: 'local-08', name: '08' };
      expect((await call(connector, table)).status).toBe(401);
      const opened = await call(connector, table, true);
      expect(opened.status).toBe(200);
      const sticker = await opened.json();
      const key = new URLSearchParams(new URL(sticker.url).hash.slice(1)).get('table');
      expect(key).toBeTruthy();
      expect((await (await call(connector, table, true)).json()).url).toBe(sticker.url);
      expect((await call(guest, { table_key: randomUUID() })).status).toBe(409);
      const joined = await call(guest, { table_key: key });
      expect(joined.status).toBe(200);
      expect(joined.headers.get('cache-control')).toBe('no-store');
      const { table_token: token } = await joined.json();
      const [saved] =
        await sql`SELECT token_hash, tenant_id, branch_id, expires_at FROM table_sessions`;
      expect(saved.token_hash).toBe(sha256(token));
      expect(saved.tenant_id).toBe(tenantId);
      expect(saved.branch_id).toBe(branchId);
      expect(new Date(sticker.expires_at).getUTCFullYear()).toBe(9999);
      expect(saved.expires_at.getUTCFullYear()).toBe(9999);
      for (let index = 0; index < 20; index++)
        expect((await call(guest, { table_key: key })).status).toBe(200);
      const sessions = await sql`SELECT token_hash FROM table_sessions WHERE revoked_at IS NULL`;
      expect(sessions.length).toBe(20);
      expect(sessions.map((row) => row.token_hash)).not.toContain(sha256(token));
      expect((await call(connector, { ...table, action: 'close' }, true)).status).toBe(200);
      expect((await call(guest, { table_key: key })).status).toBe(409);
      const [active] =
        await sql`SELECT COUNT(*)::int AS count FROM table_sessions WHERE revoked_at IS NULL`;
      expect(active.count).toBe(0);
      const otherBranch = randomUUID();
      const otherTenant = randomUUID();
      const otherInstallation = randomUUID();
      await sql`INSERT INTO dining_tables(tenant_id,branch_id,pos_table_id,name,pos_installation_id)
      VALUES (${tenantId},${otherBranch},${table.pos_table_id},'Other branch',NULL),
        (${otherTenant},${branchId},${table.pos_table_id},'Other tenant',NULL),
        (${tenantId},${branchId},'other-installation','Other installation',${otherInstallation})`;
      const states = '/api/v1/connectors/table-states';
      const body = {
        tables: [
          { pos_table_id: table.pos_table_id, name: '08', active: true, awaiting_payment: false },
          { pos_table_id: 'other-installation', name: '08', active: true, awaiting_payment: false },
        ],
      };
      expect((await call(states, body)).status).toBe(401);
      expect((await call(states, body, true)).status).toBe(200);
      expect((await call(guest, { table_key: key })).status).toBe(200);
      const untouched = await sql`SELECT name, qr_ordering_until FROM dining_tables
      WHERE branch_id = ${otherBranch} OR tenant_id = ${otherTenant} OR pos_installation_id = ${otherInstallation}`;
      expect(untouched).toHaveLength(3);
      expect(
        untouched.every((row) => row.name.startsWith('Other ') && row.qr_ordering_until === null),
      ).toBe(true);
      expect((await (await call(connector, table, true)).json()).url).toBe(sticker.url);
    } finally {
      await sql.end();
    }
  },
);

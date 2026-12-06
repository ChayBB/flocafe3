import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { deleteShop } from './shop-delete';

const databaseUrl = process.env.QR_NOTIFICATION_TEST_DATABASE_URL;

const TABLES = [
  'tenants', 'branches', 'menu_items', 'dining_tables', 'table_sessions', 'orders', 'order_items',
  'payments', 'idempotency_records', 'outbox_events', 'connector_deliveries', 'connector_installations',
  'connector_pairing_codes', 'branch_live_snapshots', 'menu_change_requests', 'recommendation_events', 'branch_modules',
  'branch_daily_reports', 'branch_sales_targets', 'branding_images', 'branding_uploads', 'menu_images',
  'portal_users', 'portal_audit',
] as const;

async function seedShop(sql: postgres.Sql, name: string) {
  const [tenant] = await sql`INSERT INTO tenants(name) VALUES (${name}) RETURNING id`;
  const t = tenant.id as string;
  const image = () => `${randomUUID().replaceAll('-', '')}${randomUUID().replaceAll('-', '')}.webp`;
  const [branch] = await sql`INSERT INTO branches(tenant_id, name) VALUES (${t}, 'Main') RETURNING id`;
  const b = branch.id as string;
  const [item] = await sql`INSERT INTO menu_items(tenant_id, branch_id, name, price_satang) VALUES (${t}, ${b}, 'Rice', 1500) RETURNING id`;
  const [install] = await sql`INSERT INTO connector_installations(tenant_id, branch_id, label, token_hash, scopes) VALUES (${t}, ${b}, 'POS', ${randomUUID()}, ${sql.array(['orders.read'])}) RETURNING id`;
  await sql`INSERT INTO branch_live_snapshots(tenant_id, branch_id, installation_id, captured_at, snapshot)
    VALUES (${t}, ${b}, ${install.id}, now(), '{}')`;
  const [table] = await sql`INSERT INTO dining_tables(tenant_id, branch_id, name, pos_installation_id) VALUES (${t}, ${b}, '1', ${install.id}) RETURNING id`;
  const [session] = await sql`INSERT INTO table_sessions(tenant_id, branch_id, table_id, token_hash, expires_at) VALUES (${t}, ${b}, ${table.id}, ${randomUUID()}, now() + interval '1 hour') RETURNING id`;
  const [order] = await sql`INSERT INTO orders(tenant_id, branch_id, table_session_id, total_satang) VALUES (${t}, ${b}, ${session.id}, 1500) RETURNING id`;
  await sql`INSERT INTO order_items(order_id, menu_item_id, name_snapshot, unit_price_satang, quantity, line_total_satang) VALUES (${order.id}, ${item.id}, 'Rice', 1500, 1, 1500)`;
  await sql`INSERT INTO payments(tenant_id, branch_id, order_id, method, amount_satang) VALUES (${t}, ${b}, ${order.id}, 'cash', 1500)`;
  await sql`INSERT INTO idempotency_records(tenant_id, branch_id, key, request_hash, order_id) VALUES (${t}, ${b}, ${randomUUID()}, 'h', ${order.id})`;
  const [event] = await sql`INSERT INTO outbox_events(tenant_id, branch_id, kind, payload) VALUES (${t}, ${b}, 'order.created', '{}') RETURNING id`;
  await sql`INSERT INTO connector_deliveries(event_id, tenant_id, branch_id) VALUES (${event.id}, ${t}, ${b})`;
  await sql`INSERT INTO connector_pairing_codes(code_hash, tenant_id, branch_id, label, expires_at) VALUES (${randomUUID()}, ${t}, ${b}, 'POS', now() + interval '1 hour')`;
  const [owner] = await sql`INSERT INTO portal_users(email, display_name, role, tenant_id) VALUES (${`${randomUUID()}@shop.test`}, 'Owner', 'owner', ${t}) RETURNING id`;
  await sql`INSERT INTO portal_audit(user_id, action, tenant_id) VALUES (${owner.id}, 'signed_in', ${t})`;
  await sql`INSERT INTO menu_change_requests(tenant_id, branch_id, menu_item_id, pos_product_id, field, new_value, requested_by) VALUES (${t}, ${b}, ${item.id}, 'p1', 'price', '2000', ${owner.id})`;
  await sql`INSERT INTO recommendation_events(tenant_id, branch_id, table_session_id, event_id, kind) VALUES (${t}, ${b}, ${session.id}, ${randomUUID().replaceAll('-', '')}, 'click')`;
  await sql`INSERT INTO branch_modules(tenant_id, branch_id, module, enabled) VALUES (${t}, ${b}, 'reports', true)`;
  await sql`INSERT INTO branch_daily_reports(tenant_id, branch_id, business_date, report) VALUES (${t}, ${b}, '2026-12-01', '{}')`;
  await sql`INSERT INTO branch_sales_targets(tenant_id, branch_id, month, target) VALUES (${t}, ${b}, '2026-12-01', 1000)`;
  await sql`INSERT INTO branding_images(tenant_id, name, bytes) VALUES (${t}, ${image()}, ${Buffer.from('x')})`;
  await sql`INSERT INTO branding_uploads(tenant_id, branch_id, name, bytes) VALUES (${t}, ${b}, ${image()}, ${Buffer.from('x')})`;
  await sql`INSERT INTO menu_images(tenant_id, name, bytes) VALUES (${t}, ${image()}, ${Buffer.from('x')})`;
  return t;
}

async function rowsOf(sql: postgres.Sql, tenantId: string) {
  const counts: Record<string, number> = {};
  for (const table of TABLES) {
    const [row] =
      table === 'tenants'
        ? await sql`SELECT count(*)::int AS n FROM tenants WHERE id = ${tenantId}`
        : table === 'order_items'
          ? await sql`SELECT count(*)::int AS n FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ${tenantId})`
          : await sql`SELECT count(*)::int AS n FROM ${sql(table)} WHERE tenant_id = ${tenantId}`;
    counts[table] = row.n;
  }
  return counts;
}

test.skipIf(!databaseUrl)('deleting a shop removes all of its rows and leaves other shops intact', async () => {
  const url = new URL(databaseUrl!);
  if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
    throw Error('Use a loopback test database');
  const sql = postgres(databaseUrl!, { max: 1, onnotice: () => {} });
  const schema = `shop_delete_${randomUUID().replaceAll('-', '')}`;
  try {
    await sql.unsafe(`CREATE SCHEMA ${schema}`);
    await sql.unsafe(`SET search_path TO ${schema}, public`);
    for (const file of [...new Bun.Glob('*.sql').scanSync('db/migrations')].sort()) {
      await sql.begin(async (tx) => {
        await tx.unsafe(await Bun.file(`db/migrations/${file}`).text());
      });
    }
    const doomed = await seedShop(sql, 'Doomed shop');
    const kept = await seedShop(sql, 'Kept shop');
    expect(Object.values(await rowsOf(sql, doomed)).every((n) => n > 0)).toBe(true);

    await deleteShop(sql, doomed);

    expect(Object.values(await rowsOf(sql, doomed)).every((n) => n === 0)).toBe(true);
    expect(Object.values(await rowsOf(sql, kept)).every((n) => n > 0)).toBe(true);
  } finally {
    await sql.unsafe(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await sql.end();
  }
});

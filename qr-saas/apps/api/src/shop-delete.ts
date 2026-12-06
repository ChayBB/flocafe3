import type { Sql } from 'postgres';

/** Child tables first: the schema has no ON DELETE CASCADE from a shop to its data. */
const TENANT_TABLES = [
  'idempotency_records',
  'payments',
  'menu_change_requests',
  'orders',
  'table_sessions',
  'connector_deliveries',
  'outbox_events',
  'recommendation_events',
  'dining_tables',
  'connector_pairing_codes',
  'connector_installations',
  'menu_items',
  'branch_daily_reports',
  'branch_modules',
  'branch_sales_targets',
  'branding_uploads',
  'portal_user_branches',
  'pos_status_history',
  'pos_events',
  'incidents',
  'branches',
  'branding_images',
  'menu_images',
] as const;

/** Removes a shop with every branch, menu, table, order and staff account in one transaction. */
export async function deleteShop(sql: Sql, tenantId: string): Promise<void> {
  await sql.begin(async (tx) => {
    await tx`DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE tenant_id = ${tenantId})`;
    for (const table of TENANT_TABLES) {
      await tx`DELETE FROM ${tx(table)} WHERE tenant_id = ${tenantId}`;
    }
    await tx`DELETE FROM portal_audit WHERE user_id IN (SELECT id FROM portal_users WHERE tenant_id = ${tenantId})`;
    await tx`DELETE FROM portal_users WHERE tenant_id = ${tenantId}`;
    await tx`DELETE FROM tenants WHERE id = ${tenantId}`;
  });
}

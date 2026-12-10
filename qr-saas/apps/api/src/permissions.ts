import type { Sql } from 'postgres';

export type PortalRole = 'admin' | 'support' | 'owner' | 'manager';

export type Permission =
  | 'shops.read'
  | 'shops.write'
  | 'users.manage'
  | 'audit.read'
  | 'modules.write'
  | 'pos.pair'
  | 'pos.revoke'
  | 'monitor.read'
  | 'monitor.settings'
  | 'incidents.manage'
  | 'business.read'
  | 'owner.self';

const GRANTS: Record<PortalRole, ReadonlySet<Permission>> = {
  admin: new Set<Permission>([
    'shops.read', 'shops.write', 'users.manage', 'audit.read', 'modules.write',
    'pos.pair', 'pos.revoke', 'monitor.read', 'monitor.settings', 'incidents.manage',
  ]),
  support: new Set<Permission>(['shops.read', 'pos.pair', 'pos.revoke', 'monitor.read', 'incidents.manage']),
  owner: new Set<Permission>(['owner.self', 'business.read']),
  manager: new Set<Permission>(['business.read']),
};

export function can(role: string, permission: Permission): boolean {
  return GRANTS[role as PortalRole]?.has(permission) ?? false;
}

export const isPortalRole = (role: string): role is PortalRole => role in GRANTS;

/** Cross-shop staff (admin, support) have no shop of their own. */
export const isCloudStaff = (role: string) => role === 'admin' || role === 'support';

export interface ScopedBranch {
  tenant_id: string;
  id: string;
  name: string;
}

/**
 * The branch if this user may see it, otherwise undefined. Callers answer "not found" either way,
 * so another shop's branch id reveals nothing.
 */
export async function branchInScope(
  sql: Sql,
  user: { id: string; role: string; tenant_id: string | null },
  branchId: string,
): Promise<ScopedBranch | undefined> {
  const [branch] = await sql<ScopedBranch[]>`SELECT tenant_id, id, name FROM branches WHERE id = ${branchId}`;
  if (!branch) return undefined;
  if (isCloudStaff(user.role)) return branch;
  if (user.role === 'owner') return branch.tenant_id === user.tenant_id ? branch : undefined;
  if (user.role === 'manager') {
    const [assigned] = await sql`
      SELECT 1 FROM portal_user_branches
      WHERE user_id = ${user.id} AND tenant_id = ${branch.tenant_id} AND branch_id = ${branch.id}`;
    return assigned && branch.tenant_id === user.tenant_id ? branch : undefined;
  }
  return undefined;
}

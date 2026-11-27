import type { Sql } from 'postgres';
import type { ConnectorIdentity } from './connector-auth';
import { inTenant } from './tenant-scope';

export const BESTSELLER_STYLES = ['corner_ribbon', 'flame_pill', 'crown_badge', 'gold_ribbon', 'minimal_pill'] as const;

export interface BestsellerBadge {
  style: (typeof BESTSELLER_STYLES)[number];
  label_th: string;
  label_en: string;
}

/** Replaces the branch's bestseller ranks; every variant row of a ranked POS product shares its rank. */
export async function publishBestsellers(sql: Sql, { tenantId, branchId }: ConnectorIdentity, input: {
  badge: BestsellerBadge | null;
  items: { pos_product_id: string; rank: number }[];
}) {
  if (new Set(input.items.map((item) => item.pos_product_id)).size !== input.items.length) return 'invalid';
  const ranked = input.badge ? input.items : [];
  return inTenant(sql, { tenantId, branchId }, async (tx) => {
    const [branch] = await tx`
      UPDATE branches SET bestseller_badge = ${input.badge ? tx.json(input.badge as never) : null}
      WHERE tenant_id = ${tenantId} AND id = ${branchId} RETURNING id
    `;
    if (!branch) return 'missing';
    await tx`
      UPDATE menu_items SET bestseller_rank = NULL
      WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND bestseller_rank IS NOT NULL
    `;
    if (ranked.length) {
      await tx`
        UPDATE menu_items m SET bestseller_rank = r.rank
        FROM unnest(${ranked.map((item) => item.pos_product_id)}::text[], ${ranked.map((item) => item.rank)}::smallint[])
          AS r(pos_product_id, rank)
        WHERE m.tenant_id = ${tenantId} AND m.branch_id = ${branchId} AND m.pos_product_id = r.pos_product_id
      `;
    }
    return 'published';
  });
}

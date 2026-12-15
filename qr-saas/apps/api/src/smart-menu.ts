import type { Sql } from 'postgres';
import type { ConnectorIdentity } from './connector-auth';
import { inTenant } from './tenant-scope';

export const SMART_BADGES = ['sold_out', 'limited', 'signature', 'chef_choice', 'new', 'trending', 'bestseller'] as const;
export const EVENT_KINDS = ['exposure', 'impression', 'click', 'accepted', 'dismissed', 'removed'] as const;
export const SAFE_ID = /^[A-Za-z0-9_-]{8,64}$/;

export interface SmartMenuInput {
  badges: { pos_product_id: string; badge: (typeof SMART_BADGES)[number] }[];
  meta: Record<string, unknown> | null;
}

export async function publishSearchWords(
  sql: Sql,
  { tenantId, branchId }: ConnectorIdentity,
  words: { term: string; synonyms: string[]; kind: string }[],
) {
  const entries = words.map(({ term, synonyms, kind }) => ({ term, synonyms, kind }));
  return inTenant(sql, { tenantId, branchId }, async (tx) => {
    const [branch] = await tx`
      UPDATE branches
      SET smart_menu = jsonb_set(coalesce(smart_menu, '{}'::jsonb), '{search_words}', ${tx.json(entries)}::jsonb)
      WHERE tenant_id = ${tenantId} AND id = ${branchId}
      RETURNING jsonb_array_length(smart_menu->'search_words') AS count
    `;
    return branch?.count;
  });
}

/** Replaces the branch's badges and suggestion data; every variant row of a POS product shares its badge. */
export async function publishSmartMenu(sql: Sql, { tenantId, branchId }: ConnectorIdentity, input: SmartMenuInput) {
  if (new Set(input.badges.map((item) => item.pos_product_id)).size !== input.badges.length) return 'invalid';
  if (input.meta && JSON.stringify(input.meta).length > 256_000) return 'invalid';
  return inTenant(sql, { tenantId, branchId }, async (tx) => {
    const [branch] = await tx`
      UPDATE branches SET smart_menu = NULLIF(
        (coalesce(${input.meta ? tx.json(input.meta as never) : null}::jsonb, '{}'::jsonb) - 'search_words')
        || CASE WHEN smart_menu ? 'search_words'
          THEN jsonb_build_object('search_words', smart_menu->'search_words')
          ELSE '{}'::jsonb END, '{}'::jsonb)
      WHERE tenant_id = ${tenantId} AND id = ${branchId} RETURNING id
    `;
    if (!branch) return 'missing';
    await tx`
      UPDATE menu_items SET smart_badge = NULL
      WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND smart_badge IS NOT NULL
    `;
    if (input.badges.length) {
      await tx`
        UPDATE menu_items m SET smart_badge = b.badge
        FROM unnest(${input.badges.map((item) => item.pos_product_id)}::text[], ${input.badges.map((item) => item.badge)}::text[])
          AS b(pos_product_id, badge)
        WHERE m.tenant_id = ${tenantId} AND m.branch_id = ${branchId} AND m.pos_product_id = b.pos_product_id
      `;
    }
    return 'published';
  });
}

export interface GuestEvent {
  event_id: string;
  kind: (typeof EVENT_KINDS)[number];
  recommendation_id?: string;
  recommendation_type?: string;
  rule_id?: string;
  source_product_id?: string;
  target_product_id?: string;
}

/** Stores a table session's events once each; repeats of an event ID are ignored. */
export async function recordGuestEvents(
  sql: Sql,
  session: { tenant_id: string; branch_id: string; id: string },
  events: GuestEvent[],
) {
  const valid = events.filter((event) => SAFE_ID.test(event.event_id) &&
    (event.recommendation_id === undefined || SAFE_ID.test(event.recommendation_id)));
  if (!valid.length) return 0;
  return inTenant(sql, { tenantId: session.tenant_id, branchId: session.branch_id }, async (tx) => {
    const rows = await tx`
      INSERT INTO recommendation_events ${tx(valid.map((event) => ({
        tenant_id: session.tenant_id,
        branch_id: session.branch_id,
        table_session_id: session.id,
        event_id: event.event_id,
        kind: event.kind,
        recommendation_id: event.recommendation_id ?? null,
        recommendation_type: event.recommendation_type ?? null,
        rule_id: event.rule_id ?? null,
        source_product_id: event.source_product_id ?? null,
        target_product_id: event.target_product_id ?? null,
      })))}
      ON CONFLICT (tenant_id, branch_id, event_id) DO NOTHING RETURNING seq
    `;
    return rows.length;
  });
}

/** Events after `after`, oldest first, for the POS to store; the POS's cursor makes it resumable. */
export async function pullEvents(sql: Sql, { tenantId, branchId }: ConnectorIdentity, after: number, limit = 200) {
  return inTenant(sql, { tenantId, branchId }, async (tx) => {
    const rows = await tx`
      SELECT seq::text AS seq, table_session_id, event_id, kind, recommendation_id, recommendation_type,
        rule_id, source_product_id, target_product_id, occurred_at
      FROM recommendation_events
      WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND seq > ${after}
      ORDER BY seq LIMIT ${limit}
    `;
    await tx`
      DELETE FROM recommendation_events
      WHERE tenant_id = ${tenantId} AND branch_id = ${branchId} AND seq <= ${after}
        AND occurred_at < now() - interval '1 day'
    `;
    return rows;
  });
}

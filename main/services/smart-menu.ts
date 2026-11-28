import { randomUUID } from 'node:crypto';
import type { getDatabase } from '../db';
import { now } from '../db';
import {
  DEFAULT_SMART_MENU_SETTINGS,
  RECOMMENDATION_EVENT_KINDS,
  SMART_MENU_SETTINGS_KEY,
  UPSELL_RULE_TYPES,
  experimentBucket,
  inTreatment,
  primaryBadge,
  type ManagerBadge,
  type RecommendationEventKind,
  type SmartBadgeType,
  type SmartMenuSettings,
  type UpsellRule,
} from '../../shared/smart-menu';
import { bestsellerBadgeConfig, type BestsellerBadgeConfig } from '../../shared/bestseller';
import { invalidateGuestMenu } from '../lib/guest-menu-cache';
import {
  activeBestsellerRanks,
  activeBestsellerRunId,
  readBestsellerSettings,
  surfaceEnabled,
} from './bestseller';
import { readSmartMenuSettings } from './smart-menu-analytics';
import { storeTimezone } from './attendance';

type Db = ReturnType<typeof getDatabase>;

export { readSmartMenuSettings };

export type SmartMenuSurface = 'qr' | 'staff';

export function writeSmartMenuSettings(db: Db, settings: SmartMenuSettings): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(SMART_MENU_SETTINGS_KEY, JSON.stringify(settings), now());
  invalidateGuestMenu();
}

interface ProductFacts {
  id: string;
  track_inventory: number | null;
  stock_quantity: number | null;
  manager_badge: ManagerBadge | null;
  sold_out_at: string | null;
  first_activated_at: string | null;
  tracked_variants: number;
  active_variants: number;
  variant_stock: number | null;
}

function utcDaysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19);
}

/** Primary badge per active menu item. Snapshot lookups plus live stock; no sales aggregation. */
export function smartBadges(db: Db, surface: SmartMenuSurface): Record<string, SmartBadgeType> {
  const settings = readSmartMenuSettings(db);
  const bestsellerSettings = readBestsellerSettings(db);
  const ranks = activeBestsellerRanks(db);
  const runId = activeBestsellerRunId(db);
  const trending = new Set(
    runId
      ? (
          db.prepare('SELECT product_id FROM trending_rankings WHERE run_id = ?').all(runId) as {
            product_id: string;
          }[]
        ).map((row) => row.product_id)
      : [],
  );
  const newSince = utcDaysAgo(settings.newMenu.days);
  const rows = db
    .prepare(
      `SELECT p.id, p.track_inventory, p.stock_quantity, p.manager_badge, p.sold_out_at,
         p.first_activated_at,
         (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1
            AND v.track_inventory = 1) AS tracked_variants,
         (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1)
            AS active_variants,
         (SELECT SUM(MAX(v.stock_quantity, 0)) FROM product_variants v WHERE v.product_id = p.id
            AND v.is_active = 1 AND v.track_inventory = 1) AS variant_stock
       FROM products p WHERE p.is_active = 1 AND p.deleted_at IS NULL`,
    )
    .all() as ProductFacts[];
  const showBestseller = surfaceEnabled(bestsellerSettings, surface);
  const badges: Record<string, SmartBadgeType> = {};
  for (const row of rows) {
    let available: number | null = null;
    if (row.active_variants > 0) {
      if (row.tracked_variants === row.active_variants) available = row.variant_stock ?? 0;
    } else if (row.track_inventory) {
      available = Math.max(0, row.stock_quantity ?? 0);
    }
    const badge = primaryBadge(
      {
        soldOut: Boolean(row.sold_out_at) || available === 0,
        available,
        managerBadge: row.manager_badge,
        isNew: Boolean(row.first_activated_at && row.first_activated_at >= newSince),
        trending: trending.has(row.id),
        bestseller: Boolean(ranks[row.id]),
      },
      settings,
      showBestseller,
    );
    if (badge) badges[row.id] = badge;
  }
  return badges;
}

/** Source item -> ranked related items with a 0-1 score; never counts, support or lift. */
export function publicFbtLinks(db: Db, settings: SmartMenuSettings) {
  const runId = activeBestsellerRunId(db);
  if (!runId || !settings.frequentlyBoughtTogether.enabled) return {};
  const rows = db
    .prepare(
      `SELECT f.product_id, f.related_product_id, f.confidence, f.lift FROM fbt_pairs f
       JOIN products p ON p.id = f.related_product_id AND p.is_active = 1 AND p.deleted_at IS NULL
       WHERE f.run_id = ? ORDER BY f.product_id, f.rank`,
    )
    .all(runId) as {
    product_id: string;
    related_product_id: string;
    confidence: number;
    lift: number;
  }[];
  const links: Record<string, { productId: string; score: number }[]> = {};
  const { weights } = settings;
  for (const row of rows) {
    const score =
      weights.lift * Math.min(row.lift / 3, 1) + weights.confidence * Math.min(row.confidence, 1);
    (links[row.product_id] ??= []).push({
      productId: row.related_product_id,
      score: Math.round(score * 1000) / 1000,
    });
  }
  return links;
}

interface RuleRow {
  id: string;
  name: string;
  type: UpsellRule['type'];
  status: 'active' | 'paused';
  priority: number;
  sources_json: string;
  targets_json: string;
  channels_json: string | null;
  schedule_json: string | null;
  starts_at: string | null;
  ends_at: string | null;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

function parse<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

export function ruleFromRow(row: RuleRow) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    status: row.status,
    priority: row.priority,
    sources: parse<UpsellRule['sources']>(row.sources_json, {}),
    targets: parse<UpsellRule['targets']>(row.targets_json, {}),
    channels: parse<UpsellRule['channels']>(row.channels_json, undefined),
    schedule: parse<UpsellRule['schedule']>(row.schedule_json, undefined),
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function listUpsellRules(db: Db) {
  return (
    db.prepare('SELECT * FROM upsell_rules ORDER BY priority DESC, name, id').all() as RuleRow[]
  ).map(ruleFromRow);
}

/** Rules the resolver needs: active ones only, no names or audit fields. */
export function activeUpsellRules(db: Db): UpsellRule[] {
  return listUpsellRules(db)
    .filter((rule) => rule.status === 'active')
    .map(({ id, type, priority, sources, targets, channels, schedule, startsAt, endsAt }) => ({
      id,
      type,
      priority,
      sources,
      targets,
      ...(channels ? { channels } : {}),
      ...(schedule ? { schedule } : {}),
      startsAt,
      endsAt,
    }));
}

const ID_LIST = (value: unknown) =>
  Array.isArray(value) &&
  value.length <= 200 &&
  value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128);
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;

export type RuleInput = {
  name: string;
  type: UpsellRule['type'];
  status: 'active' | 'paused';
  priority: number;
  sources: UpsellRule['sources'];
  targets: UpsellRule['targets'];
  channels: UpsellRule['channels'] | null;
  schedule: UpsellRule['schedule'] | null;
  startsAt: string | null;
  endsAt: string | null;
};

/** Validates a rule; returns the first bad field name instead of throwing. */
export function normalizeUpsellRule(
  input: unknown,
): { ok: true; rule: RuleInput } | { ok: false; field: string } {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 80) return { ok: false, field: 'name' };
  if (!(UPSELL_RULE_TYPES as readonly unknown[]).includes(raw.type))
    return { ok: false, field: 'type' };
  const type = raw.type as UpsellRule['type'];
  const status = raw.status ?? 'active';
  if (status !== 'active' && status !== 'paused') return { ok: false, field: 'status' };
  const priority = raw.priority ?? 50;
  if (
    typeof priority !== 'number' ||
    !Number.isInteger(priority) ||
    priority < 0 ||
    priority > 100
  ) {
    return { ok: false, field: 'priority' };
  }
  const sources = (raw.sources ?? {}) as Record<string, unknown>;
  const targets = (raw.targets ?? {}) as Record<string, unknown>;
  for (const key of ['productIds', 'categoryIds', 'tags']) {
    if (sources[key] !== undefined && !ID_LIST(sources[key]))
      return { ok: false, field: `sources.${key}` };
  }
  for (const key of ['productIds', 'variantIds', 'addonIds', 'categoryIds']) {
    if (targets[key] !== undefined && !ID_LIST(targets[key]))
      return { ok: false, field: `targets.${key}` };
  }
  const hasSource = ['productIds', 'categoryIds', 'tags'].some(
    (key) => (sources[key] as string[] | undefined)?.length,
  );
  if (!hasSource) return { ok: false, field: 'sources' };
  const need: Record<UpsellRule['type'], string> = {
    addon: 'addonIds',
    upgrade: 'variantIds',
    cross_sell: 'productIds',
    complementary: 'productIds',
    basket_completion: 'productIds',
  };
  if (!(targets[need[type]] as string[] | undefined)?.length) {
    return { ok: false, field: `targets.${need[type]}` };
  }
  if (type === 'basket_completion' && !(targets.categoryIds as string[] | undefined)?.length) {
    return { ok: false, field: 'targets.categoryIds' };
  }
  let channels: UpsellRule['channels'] | null = null;
  if (raw.channels != null) {
    if (
      !Array.isArray(raw.channels) ||
      !raw.channels.length ||
      !raw.channels.every((c) => c === 'pos' || c === 'qr')
    ) {
      return { ok: false, field: 'channels' };
    }
    channels = [...new Set(raw.channels as ('pos' | 'qr')[])];
  }
  let schedule: UpsellRule['schedule'] | null = null;
  if (raw.schedule != null) {
    const s = raw.schedule as Record<string, unknown>;
    const days = s.days;
    if (
      (days !== undefined &&
        (!Array.isArray(days) || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6))) ||
      (s.start !== undefined && (typeof s.start !== 'string' || !HHMM.test(s.start))) ||
      (s.end !== undefined && (typeof s.end !== 'string' || !HHMM.test(s.end))) ||
      Boolean(s.start) !== Boolean(s.end)
    ) {
      return { ok: false, field: 'schedule' };
    }
    schedule = {
      ...(days ? { days: days as number[] } : {}),
      ...(s.start ? { start: s.start as string, end: s.end as string } : {}),
    };
  }
  for (const key of ['startsAt', 'endsAt'] as const) {
    const value = raw[key];
    if (value != null && (typeof value !== 'string' || !STAMP.test(value))) {
      return { ok: false, field: key };
    }
  }
  const startsAt = (raw.startsAt as string | null | undefined) ?? null;
  const endsAt = (raw.endsAt as string | null | undefined) ?? null;
  if (startsAt && endsAt && endsAt <= startsAt) return { ok: false, field: 'endsAt' };
  const pick = (record: Record<string, unknown>, keys: string[]) =>
    Object.fromEntries(
      keys
        .filter((key) => (record[key] as string[] | undefined)?.length)
        .map((key) => [key, [...new Set(record[key] as string[])]]),
    );
  return {
    ok: true,
    rule: {
      name,
      type,
      status,
      priority,
      sources: pick(sources, ['productIds', 'categoryIds', 'tags']),
      targets: pick(targets, ['productIds', 'variantIds', 'addonIds', 'categoryIds']),
      channels,
      schedule,
      startsAt,
      endsAt,
    },
  };
}

function audit(
  db: Db,
  ruleId: string,
  action: 'create' | 'update' | 'delete',
  actor: string | null,
  before: unknown,
  after: unknown,
) {
  db.prepare(
    `INSERT INTO upsell_rule_audit (rule_id, action, actor_user_id, before_json, after_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    ruleId,
    action,
    actor,
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
    now(),
  );
}

export function saveUpsellRule(db: Db, rule: RuleInput, actor: string | null, id?: string) {
  const stamp = now();
  return db.transaction(() => {
    const before = id
      ? (db.prepare('SELECT * FROM upsell_rules WHERE id = ?').get(id) as RuleRow | undefined)
      : undefined;
    if (id && !before) return null;
    const ruleId = id ?? randomUUID();
    const values = [
      rule.name,
      rule.type,
      rule.status,
      rule.priority,
      JSON.stringify(rule.sources),
      JSON.stringify(rule.targets),
      rule.channels ? JSON.stringify(rule.channels) : null,
      rule.schedule ? JSON.stringify(rule.schedule) : null,
      rule.startsAt,
      rule.endsAt,
    ];
    if (before) {
      db.prepare(
        `UPDATE upsell_rules SET name = ?, type = ?, status = ?, priority = ?, sources_json = ?,
           targets_json = ?, channels_json = ?, schedule_json = ?, starts_at = ?, ends_at = ?,
           updated_by = ?, updated_at = ? WHERE id = ?`,
      ).run(...values, actor, stamp, ruleId);
    } else {
      db.prepare(
        `INSERT INTO upsell_rules (name, type, status, priority, sources_json, targets_json,
           channels_json, schedule_json, starts_at, ends_at, created_by, updated_by, created_at,
           updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(...values, actor, actor, stamp, stamp, ruleId);
    }
    const after = db.prepare('SELECT * FROM upsell_rules WHERE id = ?').get(ruleId) as RuleRow;
    audit(
      db,
      ruleId,
      before ? 'update' : 'create',
      actor,
      before ? ruleFromRow(before) : null,
      ruleFromRow(after),
    );
    invalidateGuestMenu();
    return ruleFromRow(after);
  })();
}

export function deleteUpsellRule(db: Db, id: string, actor: string | null): boolean {
  return db.transaction(() => {
    const before = db.prepare('SELECT * FROM upsell_rules WHERE id = ?').get(id) as
      | RuleRow
      | undefined;
    if (!before) return false;
    db.prepare('DELETE FROM upsell_rules WHERE id = ?').run(id);
    audit(db, id, 'delete', actor, ruleFromRow(before), null);
    invalidateGuestMenu();
    return true;
  })();
}

/** Settings a customer page may read; no thresholds, weights or exclusions. */
export function publicSmartSettings(settings: SmartMenuSettings, surface: SmartMenuSurface) {
  const upsell =
    settings.upselling.enabled &&
    (surface === 'staff'
      ? settings.upselling.showOnStaffMenu
      : settings.upselling.showOnQrOrdering);
  return {
    upselling: {
      enabled: upsell,
      tableAware: settings.upselling.tableAware,
      maximumRecommendations: settings.upselling.maximumRecommendations,
      maximumPopupsPerSession: settings.upselling.maximumPopupsPerSession,
      cooldownMinutes: settings.upselling.cooldownMinutes,
    },
    frequentlyBoughtTogether: { enabled: settings.frequentlyBoughtTogether.enabled },
    experiment: settings.experiment,
  };
}

export interface SmartMenuPayload {
  badges: Record<string, SmartBadgeType>;
  bestseller_badge: BestsellerBadgeConfig;
  settings: ReturnType<typeof publicSmartSettings>;
  fbt: Record<string, { productId: string; score: number }[]>;
  rules: UpsellRule[];
  timezone: string;
}

export function smartMenuPayload(db: Db, surface: SmartMenuSurface): SmartMenuPayload {
  const settings = readSmartMenuSettings(db);
  const publicSettings = publicSmartSettings(settings, surface);
  return {
    badges: smartBadges(db, surface),
    bestseller_badge: bestsellerBadgeConfig(readBestsellerSettings(db)),
    settings: publicSettings,
    fbt: publicSettings.upselling.enabled ? publicFbtLinks(db, settings) : {},
    rules: publicSettings.upselling.enabled ? activeUpsellRules(db) : [],
    timezone: storeTimezone(db),
  };
}

/** Adds `smart_badge` per product and the resolver data to the guest menu. */
export function attachSmartMenu<T extends { products: Record<string, unknown>[] }>(
  db: Db,
  menu: T,
): T & { smart_menu?: Omit<SmartMenuPayload, 'badges'> } {
  try {
    const { badges, ...rest } = smartMenuPayload(db, 'qr');
    return {
      ...menu,
      smart_menu: rest,
      products: menu.products.map((product) => {
        const badge = badges[String(product.id)];
        return badge ? { ...product, smart_badge: badge } : product;
      }),
    };
  } catch (error) {
    console.error('[Smart menu] Guest menu data skipped:', error);
    return menu;
  }
}

export function setManagerBadge(db: Db, productId: string, badge: ManagerBadge | null): boolean {
  const result = db
    .prepare(
      'UPDATE products SET manager_badge = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
    )
    .run(badge, now(), productId);
  if (result.changes) invalidateGuestMenu();
  return result.changes > 0;
}

export function setSoldOut(
  db: Db,
  productId: string,
  soldOut: boolean,
  actor: string | null,
): boolean {
  const stamp = now();
  const result = db
    .prepare(
      `UPDATE products SET sold_out_at = ?, sold_out_by = ?, updated_at = ?
       WHERE id = ? AND deleted_at IS NULL`,
    )
    .run(soldOut ? stamp : null, soldOut ? actor : null, stamp, productId);
  if (result.changes) invalidateGuestMenu();
  return result.changes > 0;
}

export function isProductSoldOut(db: Db, productId: string): boolean {
  const row = db.prepare('SELECT sold_out_at FROM products WHERE id = ?').get(productId) as
    | { sold_out_at: string | null }
    | undefined;
  return Boolean(row?.sold_out_at);
}

const RECOMMENDATION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export function validRecommendationId(value: unknown): string | null {
  return typeof value === 'string' && RECOMMENDATION_ID.test(value) ? value : null;
}

/** Links a new order line to the suggestion that put it in the cart. */
export function tagRecommendedLine(
  db: Db,
  orderItemId: number | bigint,
  recommendationId: unknown,
): void {
  const id = validRecommendationId(recommendationId);
  if (!id) return;
  db.prepare('UPDATE order_items SET recommendation_id = ? WHERE id = ?').run(id, orderItemId);
}

export interface EventInput {
  event_id?: unknown;
  kind?: unknown;
  recommendation_id?: unknown;
  surface?: unknown;
  session_key?: unknown;
  recommendation_type?: unknown;
  rule_id?: unknown;
  source_product_id?: unknown;
  target_product_id?: unknown;
  order_id?: unknown;
  occurred_at?: unknown;
}

const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const short = (value: unknown, max = 128) =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

/**
 * Stores events once each; a repeated event ID is ignored. Bad events are skipped, not fatal.
 * The A/B bucket is derived here from the session key, never trusted from the client.
 */
export function recordRecommendationEvents(
  db: Db,
  events: EventInput[],
  source: 'staff' | 'guest' | 'cloud',
  actorUserId: string | null,
): { accepted: number; duplicates: number; rejected: number } {
  const settings = readSmartMenuSettings(db);
  const insert = db.prepare(
    `INSERT INTO recommendation_events (event_id, kind, recommendation_id, source, surface,
       session_key, experiment_bucket, treatment, recommendation_type, rule_id, source_product_id,
       target_product_id, order_id, actor_user_id, occurred_at, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(event_id) DO NOTHING`,
  );
  const result = { accepted: 0, duplicates: 0, rejected: 0 };
  const received = now();
  db.transaction(() => {
    for (const event of events.slice(0, 100)) {
      const eventId =
        typeof event.event_id === 'string' && EVENT_ID.test(event.event_id) ? event.event_id : null;
      const kind = (RECOMMENDATION_EVENT_KINDS as readonly unknown[]).includes(event.kind)
        ? (event.kind as RecommendationEventKind)
        : null;
      if (!eventId || !kind) {
        result.rejected++;
        continue;
      }
      const sessionKey = short(event.session_key);
      const occurred =
        typeof event.occurred_at === 'string' && STAMP.test(event.occurred_at)
          ? event.occurred_at
          : received;
      const changes = insert.run(
        eventId,
        kind,
        validRecommendationId(event.recommendation_id),
        source,
        short(event.surface, 32),
        sessionKey,
        sessionKey ? experimentBucket(sessionKey) : null,
        sessionKey ? (inTreatment(sessionKey, settings) ? 1 : 0) : null,
        short(event.recommendation_type, 32),
        short(event.rule_id),
        short(event.source_product_id),
        short(event.target_product_id),
        short(
          event.order_id === undefined || event.order_id === null
            ? undefined
            : String(event.order_id),
        ),
        actorUserId,
        occurred,
        received,
      ).changes;
      if (changes) result.accepted++;
      else result.duplicates++;
    }
  })();
  return result;
}

/**
 * Funnel and revenue for `[start, end)`. Attributed revenue counts paid, non-voided lines that
 * came from a suggestion, once per line (split bills by their share). Incremental revenue compares
 * the average paid order of treatment and control sessions and is null without both groups.
 */
export function recommendationReport(db: Db, start: string, end: string) {
  const funnel = Object.fromEntries(RECOMMENDATION_EVENT_KINDS.map((kind) => [kind, 0])) as Record<
    RecommendationEventKind,
    number
  >;
  for (const row of db
    .prepare(
      `SELECT kind, COUNT(*) AS count FROM recommendation_events
       WHERE occurred_at >= ? AND occurred_at < ? GROUP BY kind`,
    )
    .all(start, end) as { kind: RecommendationEventKind; count: number }[]) {
    funnel[row.kind] = row.count;
  }
  const lineValue = `CASE WHEN b.split_group_id IS NULL OR b.split_group_id = ''
      THEN oi.total ELSE oi.total * bi.quantity / NULLIF(oi.quantity, 0) END`;
  const attributed = db
    .prepare(
      `SELECT COUNT(DISTINCT oi.id) AS lines, COALESCE(SUM(${lineValue}), 0) AS revenue
       FROM order_items oi
       JOIN bills b ON b.order_id = oi.order_id
         AND b.payment_status IN ('paid', 'partially_refunded') AND b.paid_at >= ? AND b.paid_at < ?
       LEFT JOIN bill_items bi ON bi.bill_id = b.id AND bi.order_item_id = oi.id
       WHERE oi.recommendation_id IS NOT NULL
         AND COALESCE(oi.status, 'pending') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
         AND (b.split_group_id IS NULL OR b.split_group_id = '' OR bi.bill_id IS NOT NULL)`,
    )
    .get(start, end) as { lines: number; revenue: number };
  const reversed = db
    .prepare(
      `SELECT COUNT(*) AS lines, COALESCE(SUM(oi.total), 0) AS revenue FROM order_items oi
       WHERE oi.recommendation_id IS NOT NULL AND oi.status IN ('voided', 'refunded')
         AND oi.updated_at >= ? AND oi.updated_at < ?`,
    )
    .get(start, end) as { lines: number; revenue: number };
  const groups = db
    .prepare(
      `WITH sessions AS (
         SELECT DISTINCT e.order_id, e.treatment FROM recommendation_events e
         WHERE e.kind = 'exposure' AND e.order_id IS NOT NULL AND e.treatment IS NOT NULL
           AND e.occurred_at >= ? AND e.occurred_at < ?
       ), paid AS (
         SELECT CAST(b.order_id AS TEXT) AS order_id, SUM(b.total) AS total FROM bills b
         WHERE b.payment_status IN ('paid', 'partially_refunded') GROUP BY b.order_id
       )
       SELECT s.treatment, COUNT(*) AS orders, AVG(p.total) AS average
       FROM sessions s JOIN paid p ON p.order_id = s.order_id GROUP BY s.treatment`,
    )
    .all(start, end) as { treatment: number; orders: number; average: number }[];
  const treatment = groups.find((group) => group.treatment === 1);
  const control = groups.find((group) => group.treatment === 0);
  return {
    funnel,
    acceptanceRate: funnel.impression ? funnel.accepted / funnel.impression : null,
    attributed: { lines: attributed.lines, revenue: Math.round(attributed.revenue * 100) / 100 },
    reversed: { lines: reversed.lines, revenue: Math.round(reversed.revenue * 100) / 100 },
    experiment: {
      treatment: treatment ? { orders: treatment.orders, average: treatment.average } : null,
      control: control ? { orders: control.orders, average: control.average } : null,
      incrementalPerOrder:
        treatment && control ? Math.round((treatment.average - control.average) * 100) / 100 : null,
    },
  };
}

export const SMART_MENU_DEFAULTS = DEFAULT_SMART_MENU_SETTINGS;

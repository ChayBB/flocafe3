import type Database from 'better-sqlite3';
import type { RfmBand } from '../../../shared/marketing';
import { getPointsConfig } from '../../lib/loyalty-points';
import { storeLocalToUtc } from '../attendance';
import { MarketingError } from './errors';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const RANGE_MAX_DAYS = 400;
const ATTRIBUTION_ROWS = 200;
const PAID = "payment_status = 'paid' AND customer_id IS NOT NULL";
const VISIT_AT = 'COALESCE(paid_at, created_at)';

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addUtcDays(at: string, days: number): string {
  return new Date(new Date(`${at.replace(' ', 'T')}Z`).getTime() + days * 86_400_000)
    .toISOString()
    .replace('T', ' ')
    .replace(/\..*$/, '');
}

const isRealDate = (value: unknown): value is string =>
  typeof value === 'string' &&
  ISO_DATE.test(value) &&
  new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

/** UTC bounds `[start, end)` for inclusive store-local dates, refusing ranges over 400 days. */
export function analyticsRange(
  db: Database.Database,
  from: unknown,
  to: unknown,
): { from: string; to: string; start: string; end: string } {
  if (!isRealDate(from) || !isRealDate(to) || to < from)
    throw new MarketingError('Pick a valid date range', 'range_invalid');
  const days = (Date.parse(to) - Date.parse(from)) / 86_400_000;
  if (days > RANGE_MAX_DAYS) throw new MarketingError('The range is too long', 'range_invalid');
  const start = storeLocalToUtc(db, `${from}T00:00`);
  const end = storeLocalToUtc(db, `${addDays(to, 1)}T00:00`);
  if (!start || !end) throw new MarketingError('Pick a valid date range', 'range_invalid');
  return { from, to, start, end };
}

/**
 * The RFM band for a member, from days since the last paid visit (up to the range end) and paid
 * visits inside the range.
 */
export function rfmBand(recencyDays: number | null, frequency: number): RfmBand {
  if (recencyDays === null) return 'no_visits';
  if (recencyDays <= 30) return frequency >= 4 ? 'champion' : 'recent';
  if (recencyDays <= 90) return frequency >= 4 ? 'loyal' : 'at_risk';
  return 'lapsed';
}

/** Repeat rate, tier mix, points liability, and RFM bands over paid bills in the range. */
export function memberAnalytics(db: Database.Database, from: unknown, to: unknown) {
  const range = analyticsRange(db, from, to);
  const { start, end } = range;
  const visits = db
    .prepare(
      `SELECT COUNT(*) AS customers,
              SUM(CASE WHEN visits >= 2 THEN 1 ELSE 0 END) AS repeat_customers,
              COALESCE(SUM(visits), 0) AS bills,
              COALESCE(SUM(spent), 0) AS revenue
       FROM (SELECT customer_id, COUNT(*) AS visits, SUM(total) AS spent FROM bills
             WHERE ${PAID} AND ${VISIT_AT} >= ? AND ${VISIT_AT} < ? GROUP BY customer_id)`,
    )
    .get(start, end) as {
    customers: number;
    repeat_customers: number | null;
    bills: number;
    revenue: number;
  };
  const members = db
    .prepare(
      `SELECT COUNT(*) AS active,
              SUM(CASE WHEN created_at >= ? AND created_at < ? THEN 1 ELSE 0 END) AS joined
       FROM customers WHERE is_active = 1`,
    )
    .get(start, end) as { active: number; joined: number | null };
  const tierMix = db
    .prepare(
      `SELECT tier AS code, t.name AS name, COUNT(*) AS members
       FROM (SELECT CASE WHEN tier_override_code IS NOT NULL
                          AND (tier_override_until IS NULL OR tier_override_until > ?)
                         THEN tier_override_code ELSE tier_code END AS tier
             FROM customers WHERE is_active = 1) c
       LEFT JOIN member_tiers t ON t.code = c.tier
       GROUP BY tier ORDER BY COALESCE(t.min_qualifying_cents, -1), tier`,
    )
    .all(end) as { code: string | null; name: string | null; members: number }[];
  const config = getPointsConfig(db);
  const outstanding = (
    db
      .prepare(
        `SELECT COALESCE(SUM(p.points), 0) AS points FROM points_ledger p
         JOIN customers c ON c.id = p.customer_id WHERE c.is_active = 1`,
      )
      .get() as { points: number }
  ).points;
  const rows = db
    .prepare(
      `SELECT c.id,
              (SELECT MAX(${VISIT_AT}) FROM bills b
                WHERE b.customer_id = c.id AND b.payment_status = 'paid' AND ${VISIT_AT} < ?) AS last_visit,
              (SELECT COUNT(*) FROM bills b
                WHERE b.customer_id = c.id AND b.payment_status = 'paid'
                  AND ${VISIT_AT} >= ? AND ${VISIT_AT} < ?) AS frequency,
              (SELECT COALESCE(SUM(total), 0) FROM bills b
                WHERE b.customer_id = c.id AND b.payment_status = 'paid'
                  AND ${VISIT_AT} >= ? AND ${VISIT_AT} < ?) AS monetary
       FROM customers c WHERE c.is_active = 1`,
    )
    .all(end, start, end, start, end) as {
    id: string;
    last_visit: string | null;
    frequency: number;
    monetary: number;
  }[];
  const endMs = Date.parse(`${end.replace(' ', 'T')}Z`);
  const bands = new Map<RfmBand, { members: number; revenue: number }>();
  for (const row of rows) {
    const recency = row.last_visit
      ? Math.floor((endMs - Date.parse(`${row.last_visit.replace(' ', 'T')}Z`)) / 86_400_000)
      : null;
    const band = rfmBand(recency, row.frequency);
    const entry = bands.get(band) ?? { members: 0, revenue: 0 };
    entry.members += 1;
    entry.revenue += row.monetary;
    bands.set(band, entry);
  }
  const RFM_ORDER: RfmBand[] = ['champion', 'loyal', 'recent', 'at_risk', 'lapsed', 'no_visits'];
  return {
    from: range.from,
    to: range.to,
    members: { active: members.active, joined: members.joined ?? 0 },
    repeat: {
      customers: visits.customers,
      repeatCustomers: visits.repeat_customers ?? 0,
      rate: visits.customers ? (visits.repeat_customers ?? 0) / visits.customers : null,
      bills: visits.bills,
      revenue: visits.revenue,
    },
    tierMix,
    points: {
      mode: config.mode,
      outstanding,
      value:
        config.mode === 'points' ? (outstanding * config.redeemValue) / config.redeemPoints : null,
    },
    rfm: RFM_ORDER.map((band) => ({ band, ...(bands.get(band) ?? { members: 0, revenue: 0 }) })),
  };
}

/**
 * For each campaign sent and each automation rule run in the range: members messaged, and of
 * those, who paid a bill or redeemed points within `windowDays` after their message.
 */
export function attribution(
  db: Database.Database,
  from: unknown,
  to: unknown,
  windowDays: unknown,
) {
  const range = analyticsRange(db, from, to);
  const window = windowDays === undefined ? 7 : Number(windowDays);
  if (!Number.isInteger(window) || window < 1 || window > 90)
    throw new MarketingError('The window must be 1 to 90 days', 'window_invalid');
  const followUp = (rows: { customer_id: string; at: string }[]) => {
    const bill = db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS revenue FROM bills
       WHERE customer_id = ? AND payment_status = 'paid' AND ${VISIT_AT} > ? AND ${VISIT_AT} <= ?`,
    );
    const redeem = db.prepare(
      `SELECT 1 FROM points_ledger WHERE customer_id = ? AND kind = 'redeem'
         AND created_at > ? AND created_at <= ? LIMIT 1`,
    );
    let returned = 0;
    let redeemed = 0;
    let bills = 0;
    let revenue = 0;
    for (const row of rows) {
      const until = addUtcDays(row.at, window);
      const result = bill.get(row.customer_id, row.at, until) as { n: number; revenue: number };
      if (result.n > 0) returned += 1;
      bills += result.n;
      revenue += result.revenue;
      if (redeem.get(row.customer_id, row.at, until)) redeemed += 1;
    }
    return { messaged: rows.length, returned, redeemed, bills, revenue };
  };
  const campaigns = (
    db
      .prepare(
        `SELECT id, name, send_mode, sent_at FROM marketing_campaigns
         WHERE status = 'sent' AND sent_at >= ? AND sent_at < ? ORDER BY sent_at DESC LIMIT ?`,
      )
      .all(range.start, range.end, ATTRIBUTION_ROWS) as {
      id: string;
      name: string;
      send_mode: string | null;
      sent_at: string;
    }[]
  ).map((campaign) => ({
    id: campaign.id,
    name: campaign.name,
    sendMode: campaign.send_mode,
    at: campaign.sent_at,
    ...followUp(
      db
        .prepare(
          `SELECT customer_id, created_at AS at FROM marketing_campaign_recipients
           WHERE campaign_id = ? AND status IN ('sent', 'dry_run')`,
        )
        .all(campaign.id) as { customer_id: string; at: string }[],
    ),
  }));
  const automations = (
    db
      .prepare(
        `SELECT DISTINCT r.id, r.name, r.trigger FROM marketing_automation_rules r
         JOIN marketing_automation_runs u ON u.rule_id = r.id
         WHERE u.status IN ('sent', 'dry_run') AND u.created_at >= ? AND u.created_at < ?
         ORDER BY r.name LIMIT ?`,
      )
      .all(range.start, range.end, ATTRIBUTION_ROWS) as {
      id: string;
      name: string;
      trigger: string;
    }[]
  ).map((rule) => {
    const runs = db
      .prepare(
        `SELECT customer_id, created_at AS at, send_mode FROM marketing_automation_runs
         WHERE rule_id = ? AND status IN ('sent', 'dry_run') AND created_at >= ? AND created_at < ?`,
      )
      .all(rule.id, range.start, range.end) as {
      customer_id: string;
      at: string;
      send_mode: string;
    }[];
    return {
      id: rule.id,
      name: rule.name,
      trigger: rule.trigger,
      dryRun: runs.some((run) => run.send_mode === 'dry_run'),
      ...followUp(runs),
    };
  });
  return { from: range.from, to: range.to, windowDays: window, campaigns, automations };
}

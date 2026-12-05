import type Database from 'better-sqlite3';
import type { TimelineEvent } from '../../../shared/marketing';
import { upsertSettings } from '../../db';
import { validateTiers } from '../../../shared/marketing';
import {
  evaluateTier,
  getPointsConfig,
  listTiers,
  pointsBalance,
  pointsModeActive,
  type LoyaltyMode,
} from '../../lib/loyalty-points';
import { assertCustomerExists, consentHistory, currentConsents, MarketingError } from './consent';
import { writeMarketingAudit } from './flags';

const MAX_ADJUST_POINTS = 100_000;
const ANONYMIZED_NAME = 'Anonymized member';

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

export function memberSummary(db: Database.Database, customerId: string) {
  const customer = db
    .prepare(
      `SELECT id, name, first_name, last_name, phone, email, birthday, is_active, created_at,
              qualifying_cents, tier_code, tier_grace_until, tier_override_code, tier_override_until
       FROM customers WHERE id = ?`,
    )
    .get(customerId);
  if (!customer) throw new MarketingError('Customer not found', 'customer_not_found', 404);
  const visits = db
    .prepare(
      `SELECT COUNT(*) AS visits, COALESCE(SUM(total), 0) AS total_spent,
              MAX(COALESCE(paid_at, created_at)) AS last_visit
       FROM bills WHERE customer_id = ? AND payment_status = 'paid'`,
    )
    .get(customerId);
  const wallet = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN type = 'credit' THEN amount ELSE -amount END), 0) AS balance
       FROM loyalty_ledger WHERE customer_id = ?`,
    )
    .get(customerId) as { balance: number };
  return {
    customer,
    stats: visits,
    loyaltyMode: getPointsConfig(db).mode,
    pointsBalance: pointsBalance(db, customerId),
    walletBalance: Number(wallet.balance),
    consents: currentConsents(db, customerId),
  };
}

/** One page of events, newest first, drawn from the tables that already record them. */
export function memberTimeline(
  db: Database.Database,
  customerId: string,
  options: { before?: string | null; limit?: number },
): TimelineEvent[] {
  assertCustomerExists(db, customerId);
  const limit = Math.min(100, Math.max(1, Math.floor(options.limit ?? 50)));
  const parts = [
    `SELECT 'bill' AS kind, CAST(id AS TEXT) AS ref, COALESCE(paid_at, created_at) AS at,
            COALESCE(bill_number, CAST(id AS TEXT)) AS label, total AS amount, payment_status AS detail
     FROM bills WHERE customer_id = @customerId`,
    `SELECT 'points', CAST(id AS TEXT), created_at, kind, points, reason
     FROM points_ledger WHERE customer_id = @customerId`,
    `SELECT 'wallet', CAST(id AS TEXT), created_at, type, amount, description
     FROM loyalty_ledger WHERE customer_id = @customerId`,
    `SELECT 'tier', CAST(id AS TEXT), created_at, reason, NULL,
            COALESCE(from_tier, '') || ' > ' || COALESCE(to_tier, '')
     FROM member_tier_audit WHERE customer_id = @customerId`,
    `SELECT 'consent', CAST(id AS TEXT), created_at, purpose, NULL, status
     FROM customer_consents WHERE customer_id = @customerId`,
  ];
  if (tableExists(db, 'whatsapp_messages'))
    parts.push(
      `SELECT 'message', CAST(id AS TEXT), queued_at, kind, NULL, direction || ':' || status
       FROM whatsapp_messages WHERE customer_id = @customerId`,
    );
  const before = typeof options.before === 'string' && options.before ? options.before : null;
  return db
    .prepare(
      `SELECT * FROM (${parts.join(' UNION ALL ')})
       WHERE at IS NOT NULL ${before ? 'AND at < @before' : ''}
       ORDER BY at DESC, kind, ref DESC LIMIT @limit`,
    )
    .all({ customerId, before, limit }) as TimelineEvent[];
}

/** A signed manual correction. It needs a reason and may not take the balance below zero. */
export function adjustPoints(
  db: Database.Database,
  params: {
    customerId: string;
    points: unknown;
    reason: unknown;
    actorUserId: string | null;
    at: string;
  },
): { balance: number } {
  assertCustomerExists(db, params.customerId);
  if (!pointsModeActive(db))
    throw new MarketingError('Points are not enabled', 'points_disabled', 409);
  const points = params.points;
  if (!Number.isInteger(points) || points === 0 || Math.abs(points as number) > MAX_ADJUST_POINTS)
    throw new MarketingError('Points must be a non-zero whole number', 'points_invalid');
  const reason = typeof params.reason === 'string' ? params.reason.trim().slice(0, 200) : '';
  if (!reason) throw new MarketingError('A reason is required', 'reason_required');
  const balance = pointsBalance(db, params.customerId);
  if (balance + (points as number) < 0)
    throw new MarketingError('Not enough points', 'points_insufficient', 409);
  db.prepare(
    `INSERT INTO points_ledger (customer_id, kind, points, actor_user_id, reason, created_at)
     VALUES (?, 'adjust', ?, ?, ?, ?)`,
  ).run(params.customerId, points, params.actorUserId, reason, params.at);
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'points.adjust',
    targetType: 'customer',
    targetId: params.customerId,
    details: { points, reason },
    at: params.at,
  });
  return { balance: balance + (points as number) };
}

export function exportMember(
  db: Database.Database,
  customerId: string,
  actorUserId: string | null,
  at: string,
) {
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  if (!customer) throw new MarketingError('Customer not found', 'customer_not_found', 404);
  const rows = (sql: string) => db.prepare(sql).all(customerId);
  const result = {
    exported_at: at,
    customer,
    consents: consentHistory(db, customerId),
    points_ledger: rows('SELECT * FROM points_ledger WHERE customer_id = ? ORDER BY id'),
    loyalty_ledger: rows('SELECT * FROM loyalty_ledger WHERE customer_id = ? ORDER BY id'),
    tier_history: rows('SELECT * FROM member_tier_audit WHERE customer_id = ? ORDER BY id'),
    bills: rows(
      `SELECT id, bill_number, total, payment_status, paid_at, created_at
       FROM bills WHERE customer_id = ? ORDER BY id`,
    ),
    messages: tableExists(db, 'whatsapp_messages')
      ? rows(
          `SELECT id, phone_e164, direction, kind, status, body, queued_at
           FROM whatsapp_messages WHERE customer_id = ? ORDER BY id`,
        )
      : [],
  };
  writeMarketingAudit(db, {
    actorUserId,
    action: 'member.export',
    targetType: 'customer',
    targetId: customerId,
    at,
  });
  return result;
}

/**
 * Removes personal details but keeps the customer row, so bills, ledgers and tax records stay
 * intact. Every granted consent is withdrawn.
 */
export function anonymizeMember(
  db: Database.Database,
  customerId: string,
  actorUserId: string | null,
  at: string,
): void {
  assertCustomerExists(db, customerId);
  db.prepare(
    `UPDATE customers SET name = ?, first_name = NULL, last_name = NULL, email = NULL, phone = NULL,
       address = NULL, notes = NULL, birthday = NULL, tag_counts = NULL, is_active = 0, updated_at = ?
     WHERE id = ?`,
  ).run(ANONYMIZED_NAME, at, customerId);
  const withdraw = db.prepare(
    `INSERT INTO customer_consents (customer_id, purpose, status, source, actor_user_id, created_at)
     VALUES (?, ?, 'withdrawn', 'staff', ?, ?)`,
  );
  for (const consent of currentConsents(db, customerId))
    if (consent.status === 'granted') withdraw.run(customerId, consent.purpose, actorUserId, at);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'member.anonymize',
    targetType: 'customer',
    targetId: customerId,
    at,
  });
}

/**
 * Replaces the tier set. A code still held by a customer or an override cannot be removed.
 * Customers with a tier are re-evaluated so new thresholds apply at once.
 */
export function replaceTiers(
  db: Database.Database,
  raw: unknown,
  actorUserId: string | null,
  at: string,
) {
  const { tiers, errors } = validateTiers(raw);
  if (errors.length > 0) throw new MarketingError(errors.join(', '), 'tiers_invalid');
  const before = listTiers(db);
  const keep = new Set(tiers.map((tier) => tier.code));
  const removed = before.filter((tier) => !keep.has(tier.code)).map((tier) => tier.code);
  if (removed.length > 0) {
    const marks = removed.map(() => '?').join(', ');
    const inUse = db
      .prepare(
        `SELECT COUNT(*) AS n FROM customers
         WHERE tier_code IN (${marks}) OR tier_override_code IN (${marks})`,
      )
      .get(...removed, ...removed) as { n: number };
    if (inUse.n > 0)
      throw new MarketingError('A removed tier is still assigned to customers', 'tier_in_use', 409);
    db.prepare(`DELETE FROM member_tiers WHERE code IN (${marks})`).run(...removed);
  }
  const upsert = db.prepare(
    `INSERT INTO member_tiers (code, name, min_qualifying_cents, multiplier, benefits, sort_order)
     VALUES (@code, @name, @min_qualifying_cents, @multiplier, @benefits, @sort_order)
     ON CONFLICT(code) DO UPDATE SET name = excluded.name,
       min_qualifying_cents = excluded.min_qualifying_cents, multiplier = excluded.multiplier,
       benefits = excluded.benefits, sort_order = excluded.sort_order`,
  );
  tiers.forEach((tier, index) =>
    upsert.run({ ...tier, benefits: tier.benefits ?? null, sort_order: index + 1 }),
  );
  const members = db.prepare('SELECT id FROM customers WHERE tier_code IS NOT NULL').all() as {
    id: string;
  }[];
  for (const member of members) evaluateTier(db, member.id, at);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'tiers.replace',
    targetType: 'member_tiers',
    details: { before, after: tiers },
    at,
  });
  return listTiers(db);
}

export function setLoyaltyMode(
  db: Database.Database,
  params: { mode: unknown; confirm: unknown; actorUserId: string | null; at: string },
): LoyaltyMode {
  if (params.mode !== 'cashback' && params.mode !== 'points')
    throw new MarketingError('Mode must be cashback or points', 'mode_invalid');
  if (params.confirm !== true)
    throw new MarketingError('Confirm the change first', 'confirmation_required');
  const from = getPointsConfig(db).mode;
  if (from === params.mode) return from;
  upsertSettings({ loyalty_mode: params.mode });
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'loyalty_mode.change',
    targetType: 'setting',
    targetId: 'loyalty_mode',
    details: { from, to: params.mode },
    at: params.at,
  });
  return params.mode;
}

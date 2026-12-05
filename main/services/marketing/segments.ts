import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { validateSegmentRules, type SegmentRules } from '../../../shared/marketing';
import { MarketingError } from './consent';
import { writeMarketingAudit } from './flags';

interface SegmentRow {
  id: string;
  name: string;
  rules_json: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function daysBefore(at: string, days: number): string {
  const date = new Date(`${at.replace(' ', 'T')}Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function parseRules(json: string): SegmentRules {
  try {
    return validateSegmentRules(JSON.parse(json)).rules;
  } catch {
    return {};
  }
}

function toSegment(row: SegmentRow) {
  return { ...row, rules: parseRules(row.rules_json) };
}

function cleanName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || name.length > 80) throw new MarketingError('Name is required', 'name_invalid');
  return name;
}

function checkedRules(raw: unknown): SegmentRules {
  const { rules, errors } = validateSegmentRules(raw);
  if (errors.length > 0) throw new MarketingError(errors.join(', '), 'rules_invalid');
  return rules;
}

/** Builds a parameterized query over active customers; no rule value is spliced into SQL. */
export function segmentQuery(
  rules: SegmentRules,
  at: string,
): { where: string; params: unknown[] } {
  const clauses = ['c.is_active = 1'];
  const params: unknown[] = [];
  if (rules.tiers) {
    clauses.push(
      `(CASE WHEN c.tier_override_code IS NOT NULL
              AND (c.tier_override_until IS NULL OR c.tier_override_until > ?)
            THEN c.tier_override_code ELSE c.tier_code END) IN (${rules.tiers.map(() => '?').join(', ')})`,
    );
    params.push(at, ...rules.tiers);
  }
  if (rules.lastVisitWithinDays !== undefined) {
    clauses.push('s.last_visit >= ?');
    params.push(daysBefore(at, rules.lastVisitWithinDays));
  }
  if (rules.lastVisitOlderThanDays !== undefined) {
    clauses.push('s.last_visit IS NOT NULL AND s.last_visit < ?');
    params.push(daysBefore(at, rules.lastVisitOlderThanDays));
  }
  if (rules.minVisits !== undefined) {
    clauses.push('COALESCE(s.visits, 0) >= ?');
    params.push(rules.minVisits);
  }
  if (rules.minTotalSpent !== undefined) {
    clauses.push('COALESCE(s.total_spent, 0) >= ?');
    params.push(rules.minTotalSpent);
  }
  if (rules.birthdayMonth !== undefined) {
    clauses.push('substr(c.birthday, 6, 2) = ?');
    params.push(String(rules.birthdayMonth).padStart(2, '0'));
  }
  if (rules.consentPurpose !== undefined) {
    clauses.push(
      `(SELECT status FROM customer_consents k WHERE k.customer_id = c.id AND k.purpose = ?
        ORDER BY k.id DESC LIMIT 1) = 'granted'`,
    );
    params.push(rules.consentPurpose);
  }
  return { where: clauses.join(' AND '), params };
}

const STATS_JOIN = `
  LEFT JOIN (
    SELECT customer_id, COUNT(*) AS visits, SUM(total) AS total_spent,
           MAX(COALESCE(paid_at, created_at)) AS last_visit
    FROM bills WHERE payment_status = 'paid' AND customer_id IS NOT NULL
    GROUP BY customer_id
  ) s ON s.customer_id = c.id`;

export interface SegmentMember {
  id: string;
  name: string;
  first_name: string | null;
  phone: string | null;
  tier_code: string | null;
}

/** Every member the rules match, for building a campaign audience. */
export function segmentMembers(
  db: Database.Database,
  rules: SegmentRules,
  at: string,
): SegmentMember[] {
  const { where, params } = segmentQuery(rules, at);
  return db
    .prepare(
      `SELECT c.id, c.name, c.first_name, c.phone,
              CASE WHEN c.tier_override_code IS NOT NULL
                    AND (c.tier_override_until IS NULL OR c.tier_override_until > ?)
                   THEN c.tier_override_code ELSE c.tier_code END AS tier_code
       FROM customers c ${STATS_JOIN} WHERE ${where} ORDER BY c.id`,
    )
    .all(at, ...params) as SegmentMember[];
}

export function previewRules(
  db: Database.Database,
  rules: SegmentRules,
  at: string,
  limit = 50,
): { count: number; members: unknown[] } {
  const { where, params } = segmentQuery(rules, at);
  const count = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM customers c ${STATS_JOIN} WHERE ${where}`)
      .get(...params) as {
      n: number;
    }
  ).n;
  const members = db
    .prepare(
      `SELECT c.id, c.name, c.phone, c.tier_code, c.birthday,
              COALESCE(s.visits, 0) AS visits, COALESCE(s.total_spent, 0) AS total_spent, s.last_visit
       FROM customers c ${STATS_JOIN} WHERE ${where}
       ORDER BY s.last_visit DESC, c.name LIMIT ?`,
    )
    .all(...params, Math.min(200, Math.max(1, limit)));
  return { count, members };
}

export function listSegments(db: Database.Database) {
  return (db.prepare('SELECT * FROM marketing_segments ORDER BY name').all() as SegmentRow[]).map(
    toSegment,
  );
}

export function getSegment(db: Database.Database, id: string) {
  const row = db.prepare('SELECT * FROM marketing_segments WHERE id = ?').get(id) as
    | SegmentRow
    | undefined;
  if (!row) throw new MarketingError('Segment not found', 'segment_not_found', 404);
  return toSegment(row);
}

export function saveSegment(
  db: Database.Database,
  params: { id?: string; name: unknown; rules: unknown; actorUserId: string | null; at: string },
) {
  const name = cleanName(params.name);
  const rules = checkedRules(params.rules);
  if (params.id) {
    getSegment(db, params.id);
    db.prepare(
      'UPDATE marketing_segments SET name = ?, rules_json = ?, updated_at = ? WHERE id = ?',
    ).run(name, JSON.stringify(rules), params.at, params.id);
  } else {
    params.id = randomUUID();
    db.prepare(
      `INSERT INTO marketing_segments (id, name, rules_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(params.id, name, JSON.stringify(rules), params.actorUserId, params.at, params.at);
  }
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'segment.save',
    targetType: 'segment',
    targetId: params.id,
    details: { name, rules },
    at: params.at,
  });
  return getSegment(db, params.id);
}

export function deleteSegment(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): void {
  const segment = getSegment(db, id);
  db.prepare('DELETE FROM marketing_segments WHERE id = ?').run(id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'segment.delete',
    targetType: 'segment',
    targetId: id,
    details: { name: segment.name },
    at,
  });
}

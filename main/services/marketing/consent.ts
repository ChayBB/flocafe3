import type Database from 'better-sqlite3';
import {
  CONSENT_PURPOSES,
  CONSENT_SOURCES,
  CONSENT_STATUSES,
  type ConsentPurpose,
  type ConsentSource,
  type ConsentState,
  type ConsentStatus,
} from '../../../shared/marketing';
import { writeMarketingAudit } from './flags';

export class MarketingError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly status = 400,
  ) {
    super(message);
  }
}

export function assertCustomerExists(db: Database.Database, customerId: string): void {
  if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customerId))
    throw new MarketingError('Customer not found', 'customer_not_found', 404);
}

/** The latest row per purpose is the current state; a purpose never answered reads as null. */
export function currentConsents(db: Database.Database, customerId: string): ConsentState[] {
  const rows = db
    .prepare(
      `SELECT purpose, status, source, notice_version, created_at FROM customer_consents c
       WHERE customer_id = ? AND id = (
         SELECT MAX(id) FROM customer_consents WHERE customer_id = c.customer_id AND purpose = c.purpose
       )`,
    )
    .all(customerId) as ConsentState[];
  const byPurpose = new Map(rows.map((row) => [row.purpose, row]));
  return CONSENT_PURPOSES.map(
    (purpose) =>
      byPurpose.get(purpose) ?? {
        purpose,
        status: null,
        source: null,
        notice_version: null,
        created_at: null,
      },
  );
}

export function consentHistory(db: Database.Database, customerId: string) {
  return db
    .prepare(
      `SELECT c.id, c.purpose, c.status, c.source, c.notice_version, c.created_at, u.name AS actor_name
       FROM customer_consents c LEFT JOIN users u ON u.id = c.actor_user_id
       WHERE c.customer_id = ? ORDER BY c.id DESC LIMIT 200`,
    )
    .all(customerId);
}

export function recordConsent(
  db: Database.Database,
  params: {
    customerId: string;
    purpose: unknown;
    status: unknown;
    source: unknown;
    noticeVersion: unknown;
    actorUserId: string | null;
    at: string;
  },
): ConsentState[] {
  if (!CONSENT_PURPOSES.includes(params.purpose as ConsentPurpose))
    throw new MarketingError('Unknown consent purpose', 'purpose_invalid');
  if (!CONSENT_STATUSES.includes(params.status as ConsentStatus))
    throw new MarketingError('Unknown consent status', 'status_invalid');
  if (!CONSENT_SOURCES.includes(params.source as ConsentSource))
    throw new MarketingError('Unknown consent source', 'source_invalid');
  const noticeVersion =
    typeof params.noticeVersion === 'string' && params.noticeVersion.trim()
      ? params.noticeVersion.trim().slice(0, 40)
      : null;
  assertCustomerExists(db, params.customerId);
  db.prepare(
    `INSERT INTO customer_consents (customer_id, purpose, status, source, notice_version, actor_user_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    params.customerId,
    params.purpose,
    params.status,
    params.source,
    noticeVersion,
    params.actorUserId,
    params.at,
  );
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'consent.record',
    targetType: 'customer',
    targetId: params.customerId,
    details: { purpose: params.purpose, status: params.status, source: params.source },
    at: params.at,
  });
  return currentConsents(db, params.customerId);
}

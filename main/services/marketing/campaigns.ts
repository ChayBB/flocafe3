import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
  CAMPAIGN_MESSAGE_MAX,
  renderCampaignMessage,
  smsSegments,
  type SkipReason,
} from '../../../shared/marketing';
import { isTimeWithinQuietHours } from '../../../shared/whatsapp-automation';
import { pointsBalance } from '../../lib/loyalty-points';
import { storeTimezone } from '../attendance';
import { MarketingError } from './errors';
import { readCampaignSettings, writeMarketingAudit } from './flags';
import { getSegment, segmentMembers } from './segments';
import { mockSmsProvider, type SmsProvider } from './providers/sms';

interface CampaignRow {
  id: string;
  name: string;
  channel: 'sms';
  segment_id: string | null;
  message: string;
  status: 'draft' | 'sending' | 'sent' | 'cancelled';
  send_mode: string | null;
  provider: string | null;
  recipient_count: number;
  sent_count: number;
  skipped_count: number;
  failed_count: number;
  created_at: string;
  updated_at: string;
  sent_at: string | null;
}

interface PlannedRecipient {
  customerId: string;
  name: string;
  phone: string | null;
  body: string | null;
  skip: SkipReason | null;
}

export function daysBefore(at: string, days: number): string {
  const date = new Date(`${at.replace(' ', 'T')}Z`);
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().replace('T', ' ').replace(/\..*$/, '');
}

export function getCampaign(db: Database.Database, id: string): CampaignRow {
  const row = db.prepare('SELECT * FROM marketing_campaigns WHERE id = ?').get(id) as
    | CampaignRow
    | undefined;
  if (!row) throw new MarketingError('Campaign not found', 'campaign_not_found', 404);
  return row;
}

export function listCampaigns(db: Database.Database): CampaignRow[] {
  return db
    .prepare('SELECT * FROM marketing_campaigns ORDER BY created_at DESC LIMIT 200')
    .all() as CampaignRow[];
}

export function campaignRecipients(db: Database.Database, id: string) {
  getCampaign(db, id);
  return db
    .prepare(
      `SELECT r.id, r.customer_id, c.name, r.phone, r.body, r.status, r.skip_reason, r.error, r.created_at
       FROM marketing_campaign_recipients r LEFT JOIN customers c ON c.id = r.customer_id
       WHERE r.campaign_id = ? ORDER BY r.status, r.id LIMIT 1000`,
    )
    .all(id);
}

export function saveCampaign(
  db: Database.Database,
  params: {
    id?: string;
    name: unknown;
    segmentId: unknown;
    message: unknown;
    actorUserId: string | null;
    at: string;
  },
): CampaignRow {
  const name = typeof params.name === 'string' ? params.name.trim() : '';
  if (!name || name.length > 80) throw new MarketingError('Name is required', 'name_invalid');
  const message = typeof params.message === 'string' ? params.message.trim() : '';
  if ([...message].length > CAMPAIGN_MESSAGE_MAX)
    throw new MarketingError('Message is too long', 'message_too_long');
  const segmentId =
    typeof params.segmentId === 'string' && params.segmentId ? params.segmentId : null;
  if (segmentId) getSegment(db, segmentId);
  let id = params.id;
  if (id) {
    if (getCampaign(db, id).status !== 'draft')
      throw new MarketingError('Only a draft can be edited', 'campaign_not_draft', 409);
    db.prepare(
      'UPDATE marketing_campaigns SET name = ?, segment_id = ?, message = ?, updated_at = ? WHERE id = ?',
    ).run(name, segmentId, message, params.at, id);
  } else {
    id = randomUUID();
    db.prepare(
      `INSERT INTO marketing_campaigns (id, name, segment_id, message, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, name, segmentId, message, params.actorUserId, params.at, params.at);
  }
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'campaign.save',
    targetType: 'campaign',
    targetId: id,
    details: { name, segmentId },
    at: params.at,
  });
  return getCampaign(db, id);
}

export function deleteCampaign(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): void {
  const campaign = getCampaign(db, id);
  if (campaign.status !== 'draft')
    throw new MarketingError('Only a draft can be deleted', 'campaign_not_draft', 409);
  db.prepare('DELETE FROM marketing_campaigns WHERE id = ?').run(id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'campaign.delete',
    targetType: 'campaign',
    targetId: id,
    details: { name: campaign.name },
    at,
  });
}

export function latestSmsConsent(db: Database.Database, customerId: string): string | null {
  return (
    (
      db
        .prepare(
          `SELECT status FROM customer_consents WHERE customer_id = ? AND purpose = 'marketing_sms'
           ORDER BY id DESC LIMIT 1`,
        )
        .get(customerId) as { status: string } | undefined
    )?.status ?? null
  );
}

/** Store name and tier names for rendering placeholders. */
export function messageContext(db: Database.Database): {
  storeName: string;
  tierNames: Map<string, string>;
} {
  const storeName =
    (
      db.prepare("SELECT value FROM settings WHERE key = 'business_name'").get() as
        | { value: string }
        | undefined
    )?.value ?? '';
  const tierNames = new Map(
    (
      db.prepare('SELECT code, name FROM member_tiers').all() as { code: string; name: string }[]
    ).map((tier) => [tier.code, tier.name]),
  );
  return { storeName, tierNames };
}

/**
 * Whether a marketing SMS reached the customer since `since`, from another campaign or any
 * automation, so the frequency cap spans both.
 */
export function recentlyMessaged(
  db: Database.Database,
  customerId: string,
  since: string,
  excludeCampaignId: string | null,
): boolean {
  return !!db
    .prepare(
      `SELECT 1 FROM marketing_campaign_recipients
       WHERE customer_id = ? AND status = 'sent' AND created_at >= ? AND campaign_id != ?
       UNION ALL
       SELECT 1 FROM marketing_automation_runs
       WHERE customer_id = ? AND status = 'sent' AND created_at >= ?
       LIMIT 1`,
    )
    .get(customerId, since, excludeCampaignId ?? '', customerId, since);
}

/** Applies consent, phone, and frequency-cap rules to the segment and renders each message. */
function planRecipients(
  db: Database.Database,
  campaign: CampaignRow,
  at: string,
): PlannedRecipient[] {
  if (!campaign.segment_id) throw new MarketingError('Choose a segment first', 'segment_required');
  if (!campaign.message) throw new MarketingError('Write a message first', 'message_required');
  const segment = getSegment(db, campaign.segment_id);
  const settings = readCampaignSettings(db);
  const { storeName, tierNames } = messageContext(db);
  const capCutoff =
    settings.frequencyCapDays > 0 ? daysBefore(at, settings.frequencyCapDays) : null;
  return segmentMembers(db, segment.rules, at).map((member) => {
    const base = { customerId: member.id, name: member.name, phone: member.phone };
    if (!member.phone) return { ...base, body: null, skip: 'no_phone' as const };
    if (latestSmsConsent(db, member.id) !== 'granted')
      return { ...base, body: null, skip: 'no_consent' as const };
    if (capCutoff && recentlyMessaged(db, member.id, capCutoff, campaign.id))
      return { ...base, body: null, skip: 'frequency_cap' as const };
    const body = renderCampaignMessage(campaign.message, {
      name: member.name,
      first_name: member.first_name || member.name,
      tier: member.tier_code ? (tierNames.get(member.tier_code) ?? member.tier_code) : '',
      points: pointsBalance(db, member.id),
      store_name: storeName,
    });
    return { ...base, body, skip: null };
  });
}

export function inQuietHours(db: Database.Database, nowDate: Date): boolean {
  const settings = readCampaignSettings(db);
  const hhmm = new Intl.DateTimeFormat('en-GB', {
    timeZone: storeTimezone(db),
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(nowDate);
  return isTimeWithinQuietHours(hhmm, settings.quietHoursStart, settings.quietHoursEnd);
}

export function previewCampaign(db: Database.Database, id: string, at: string, nowDate: Date) {
  const campaign = getCampaign(db, id);
  const planned = planRecipients(db, campaign, at);
  const skipped: Record<string, number> = {};
  for (const recipient of planned)
    if (recipient.skip) skipped[recipient.skip] = (skipped[recipient.skip] ?? 0) + 1;
  const eligible = planned.filter((recipient) => !recipient.skip);
  const charCount = (text: string) => Array.from(text).length;
  const longest = eligible.reduce(
    (max, r) => (charCount(r.body ?? '') > charCount(max) ? (r.body ?? '') : max),
    '',
  );
  return {
    matched: planned.length,
    eligible: eligible.length,
    skipped,
    samples: eligible.slice(0, 5).map(({ name, phone, body }) => ({ name, phone, body })),
    sms: smsSegments(longest || campaign.message),
    sendMode: readCampaignSettings(db).sendMode,
    quietHours: inQuietHours(db, nowDate),
  };
}

/**
 * Sends a draft once. `dry_run` records who would receive what and calls nothing; `mock` hands
 * each message to the in-process mock provider. `live` is refused: no live provider exists.
 */
export async function sendCampaign(
  db: Database.Database,
  params: {
    id: string;
    confirm: unknown;
    actorUserId: string | null;
    at: string;
    nowDate: Date;
    provider?: SmsProvider;
  },
): Promise<CampaignRow> {
  if (params.confirm !== true)
    throw new MarketingError('Confirm the send first', 'confirmation_required');
  const settings = readCampaignSettings(db);
  if (settings.sendMode === 'live')
    throw new MarketingError('No live SMS provider is configured', 'live_unavailable', 409);
  if (inQuietHours(db, params.nowDate))
    throw new MarketingError('Sending is paused during quiet hours', 'quiet_hours', 409);
  const mode = settings.sendMode;
  const provider = mode === 'mock' ? (params.provider ?? mockSmsProvider) : null;

  const planned = db.transaction(() => {
    const campaign = getCampaign(db, params.id);
    if (campaign.status !== 'draft')
      throw new MarketingError('This campaign was already sent', 'campaign_not_draft', 409);
    const recipients = planRecipients(db, campaign, params.at);
    db.prepare(
      `UPDATE marketing_campaigns SET status = 'sending', send_mode = ?, provider = ?, sent_by = ?,
         recipient_count = ?, updated_at = ? WHERE id = ?`,
    ).run(mode, provider?.id ?? null, params.actorUserId, recipients.length, params.at, params.id);
    const insert = db.prepare(
      `INSERT INTO marketing_campaign_recipients
         (campaign_id, customer_id, phone, body, status, skip_reason, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of recipients) {
      if (r.skip) insert.run(params.id, r.customerId, r.phone, null, 'skipped', r.skip, params.at);
      else if (mode === 'dry_run')
        insert.run(params.id, r.customerId, r.phone, r.body, 'dry_run', null, params.at);
    }
    return recipients;
  })();

  if (provider) {
    const record = db.prepare(
      `INSERT INTO marketing_campaign_recipients
         (campaign_id, customer_id, phone, body, status, provider_message_id, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const r of planned) {
      if (r.skip) continue;
      let result: { ok: boolean; messageId?: string; error?: string };
      try {
        result = await provider.send(r.phone!, r.body!);
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : 'send failed' };
      }
      record.run(
        params.id,
        r.customerId,
        r.phone,
        r.body,
        result.ok ? 'sent' : 'failed',
        result.messageId ?? null,
        result.ok ? null : (result.error ?? 'send failed').slice(0, 200),
        params.at,
      );
    }
  }

  return db.transaction(() => {
    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN status IN ('sent', 'dry_run') THEN 1 ELSE 0 END) AS sent,
           SUM(CASE WHEN status = 'skipped' THEN 1 ELSE 0 END) AS skipped,
           SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed
         FROM marketing_campaign_recipients WHERE campaign_id = ?`,
      )
      .get(params.id) as { sent: number | null; skipped: number | null; failed: number | null };
    db.prepare(
      `UPDATE marketing_campaigns SET status = 'sent', sent_count = ?, skipped_count = ?,
         failed_count = ?, sent_at = ?, updated_at = ? WHERE id = ?`,
    ).run(
      counts.sent ?? 0,
      counts.skipped ?? 0,
      counts.failed ?? 0,
      params.at,
      params.at,
      params.id,
    );
    writeMarketingAudit(db, {
      actorUserId: params.actorUserId,
      action: 'campaign.send',
      targetType: 'campaign',
      targetId: params.id,
      details: { mode, provider: provider?.id ?? null, ...counts },
      at: params.at,
    });
    return getCampaign(db, params.id);
  })();
}

import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
  AUTOMATION_TRIGGERS,
  CAMPAIGN_MESSAGE_MAX,
  renderCampaignMessage,
  type AutomationRule,
  type AutomationTrigger,
  type SkipReason,
} from '../../../shared/marketing';
import { pointsBalance, pointsExpiringBetween } from '../../lib/loyalty-points';
import { calendarRange, listEvents, storeToday } from './calendar';
import {
  daysBefore,
  inQuietHours,
  latestSmsConsent,
  messageContext,
  recentlyMessaged,
} from './campaigns';
import { MarketingError } from './errors';
import { marketingModuleEnabled, readCampaignSettings, writeMarketingAudit } from './flags';
import { getSegment, segmentMembers } from './segments';
import { mockSmsProvider, type SmsProvider } from './providers/sms';

const WINBACK_WINDOW_DAYS = 30;
const TIER_LOOKBACK_DAYS = 7;
const MAX_NEW_RUNS_PER_RULE = 200;
const STALE_PENDING_MINUTES = 10;

interface Candidate {
  customerId: string;
  periodKey: string;
  tierName?: string;
}

interface CustomerRow {
  id: string;
  name: string;
  first_name: string | null;
  phone: string | null;
  is_active: number;
  tier_code: string | null;
}

interface PlannedRun {
  customerId: string;
  periodKey: string;
  name: string;
  phone: string | null;
  body: string | null;
  skip: SkipReason | null;
}

function addDays(value: string, days: number): string {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function addUtcDays(at: string, days: number): string {
  return daysBefore(at, -days);
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

export function listRules(db: Database.Database): AutomationRule[] {
  return db
    .prepare('SELECT * FROM marketing_automation_rules ORDER BY created_at')
    .all() as AutomationRule[];
}

export function getRule(db: Database.Database, id: string): AutomationRule {
  const row = db.prepare('SELECT * FROM marketing_automation_rules WHERE id = ?').get(id) as
    | AutomationRule
    | undefined;
  if (!row) throw new MarketingError('Automation not found', 'automation_not_found', 404);
  return row;
}

function checkMessage(message: string): void {
  if (!message) throw new MarketingError('Write a message first', 'message_required');
  if ([...message].length > CAMPAIGN_MESSAGE_MAX)
    throw new MarketingError('Message is too long', 'message_too_long');
}

/** Saves a rule's settings. A new rule starts switched off; switching on is a separate step. */
export function saveRule(
  db: Database.Database,
  params: { id?: string; body: Record<string, unknown>; actorUserId: string | null; at: string },
): AutomationRule {
  const { body } = params;
  const existing = params.id ? getRule(db, params.id) : null;
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || [...name].length > 80) throw new MarketingError('Name is required', 'name_invalid');
  const trigger = (existing?.trigger ?? body.trigger) as AutomationTrigger;
  if (!AUTOMATION_TRIGGERS.includes(trigger))
    throw new MarketingError('Pick a trigger', 'trigger_invalid');
  const days = Number(body.days ?? 0);
  if (!Number.isInteger(days) || days < 0 || days > 365)
    throw new MarketingError('Days must be 0 to 365', 'days_invalid');
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if ([...message].length > CAMPAIGN_MESSAGE_MAX)
    throw new MarketingError('Message is too long', 'message_too_long');
  if (existing?.enabled) checkMessage(message);
  const segmentId = typeof body.segment_id === 'string' && body.segment_id ? body.segment_id : null;
  if (segmentId) getSegment(db, segmentId);
  let calendarEventId: string | null = null;
  if (trigger === 'festival') {
    calendarEventId = typeof body.calendar_event_id === 'string' ? body.calendar_event_id : null;
    const event = listEvents(db).find((e) => e.id === calendarEventId);
    if (!event || (event.rule === 'dated' && event.festival_key))
      throw new MarketingError('Pick a festival', 'festival_invalid');
  }
  let id = params.id;
  if (existing) {
    db.prepare(
      `UPDATE marketing_automation_rules SET name = ?, days = ?, calendar_event_id = ?,
         segment_id = ?, message = ?, updated_at = ? WHERE id = ?`,
    ).run(name, days, calendarEventId, segmentId, message, params.at, id);
  } else {
    id = randomUUID();
    db.prepare(
      `INSERT INTO marketing_automation_rules
         (id, name, trigger, days, calendar_event_id, segment_id, message, enabled, created_by,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    ).run(
      id,
      name,
      trigger,
      days,
      calendarEventId,
      segmentId,
      message,
      params.actorUserId,
      params.at,
      params.at,
    );
  }
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'automation.save',
    targetType: 'automation_rule',
    targetId: id!,
    details: { name, trigger, days, segmentId, calendarEventId },
    at: params.at,
  });
  return getRule(db, id!);
}

export function setRuleEnabled(
  db: Database.Database,
  params: { id: string; enabled: unknown; actorUserId: string | null; at: string },
): AutomationRule {
  const rule = getRule(db, params.id);
  const enabled = params.enabled === true;
  if (enabled) checkMessage(rule.message);
  db.prepare('UPDATE marketing_automation_rules SET enabled = ?, updated_at = ? WHERE id = ?').run(
    enabled ? 1 : 0,
    params.at,
    params.id,
  );
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: enabled ? 'automation.enable' : 'automation.disable',
    targetType: 'automation_rule',
    targetId: params.id,
    details: { name: rule.name },
    at: params.at,
  });
  return getRule(db, params.id);
}

/** Deletes a rule that never ran. A rule with history is switched off instead, so its runs stay. */
export function deleteRule(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): void {
  const rule = getRule(db, id);
  const ran = db
    .prepare('SELECT 1 FROM marketing_automation_runs WHERE rule_id = ? LIMIT 1')
    .get(id);
  if (ran) throw new MarketingError('Switch off a rule that has run', 'automation_has_runs', 409);
  db.prepare('DELETE FROM marketing_automation_rules WHERE id = ?').run(id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'automation.delete',
    targetType: 'automation_rule',
    targetId: id,
    details: { name: rule.name },
    at,
  });
}

export function listRuns(db: Database.Database, ruleId: string) {
  getRule(db, ruleId);
  return db
    .prepare(
      `SELECT r.id, r.customer_id, c.name, r.period_key, r.phone, r.body, r.status, r.skip_reason,
              r.send_mode, r.provider, r.error, r.created_at
       FROM marketing_automation_runs r LEFT JOIN customers c ON c.id = r.customer_id
       WHERE r.rule_id = ? ORDER BY r.id DESC LIMIT 200`,
    )
    .all(ruleId);
}

/** Customers the trigger matches today, each with the period that makes the run unique. */
function candidates(
  db: Database.Database,
  rule: AutomationRule,
  today: string,
  at: string,
): Candidate[] {
  switch (rule.trigger) {
    case 'birthday': {
      const rows = db
        .prepare(
          "SELECT id, birthday FROM customers WHERE is_active = 1 AND birthday IS NOT NULL AND birthday != ''",
        )
        .all() as { id: string; birthday: string }[];
      const year = Number(today.slice(0, 4));
      const found: Candidate[] = [];
      for (const row of rows) {
        const md = row.birthday.slice(-5);
        if (!/^\d{2}-\d{2}$/.test(md)) continue;
        for (const y of [year, year + 1]) {
          const date = md === '02-29' && !isLeap(y) ? `${y}-02-28` : `${y}-${md}`;
          if (addDays(date, -rule.days) <= today && today <= date) {
            found.push({ customerId: row.id, periodKey: String(y) });
            break;
          }
        }
      }
      return found;
    }
    case 'winback': {
      const rows = db
        .prepare(
          `SELECT customer_id, MAX(COALESCE(paid_at, created_at)) AS last_visit
           FROM bills WHERE payment_status = 'paid' AND customer_id IS NOT NULL
           GROUP BY customer_id HAVING last_visit < ? AND last_visit >= ?`,
        )
        .all(daysBefore(at, rule.days), daysBefore(at, rule.days + WINBACK_WINDOW_DAYS)) as {
        customer_id: string;
        last_visit: string;
      }[];
      return rows.map((row) => ({
        customerId: row.customer_id,
        periodKey: row.last_visit.slice(0, 10),
      }));
    }
    case 'tier_promoted': {
      const since = [daysBefore(at, TIER_LOOKBACK_DAYS), rule.created_at].sort().pop()!;
      const rows = db
        .prepare(
          `SELECT a.id, a.customer_id, COALESCE(t.name, a.to_tier) AS tier_name
           FROM member_tier_audit a LEFT JOIN member_tiers t ON t.code = a.to_tier
           WHERE a.reason = 'promoted' AND a.to_tier IS NOT NULL AND a.created_at >= ?
           ORDER BY a.id`,
        )
        .all(since) as { id: number; customer_id: string; tier_name: string }[];
      return rows.map((row) => ({
        customerId: row.customer_id,
        periodKey: `tier:${row.id}`,
        tierName: row.tier_name,
      }));
    }
    case 'points_expiry': {
      const until = addUtcDays(at, rule.days);
      const ids = db
        .prepare(
          `SELECT DISTINCT customer_id FROM points_ledger
           WHERE kind = 'earn' AND expires_at > ? AND expires_at <= ?`,
        )
        .all(at, until) as { customer_id: string }[];
      const found: Candidate[] = [];
      for (const { customer_id } of ids) {
        const expiring = pointsExpiringBetween(db, customer_id, at, until);
        if (expiring.points > 0 && expiring.firstExpiry)
          found.push({ customerId: customer_id, periodKey: expiring.firstExpiry.slice(0, 10) });
      }
      return found;
    }
    case 'festival': {
      const event = listEvents(db).find((e) => e.id === rule.calendar_event_id);
      if (!event || !event.active) return [];
      const occurrence = calendarRange(db, today, addDays(today, rule.days)).occurrences.find(
        (o) =>
          o.start >= today &&
          (o.eventId === event.id ||
            (!!event.festival_key && o.festivalKey === event.festival_key)),
      );
      if (!occurrence) return [];
      return segmentMembers(db, {}, at).map((member) => ({
        customerId: member.id,
        periodKey: occurrence.start,
      }));
    }
  }
}

/** Applies the segment, phone, consent, and frequency-cap rules and renders each message. */
function planRuns(
  db: Database.Database,
  rule: AutomationRule,
  today: string,
  at: string,
): PlannedRun[] {
  const found = candidates(db, rule, today, at);
  if (found.length === 0) return [];
  const inSegment = rule.segment_id
    ? new Set(segmentMembers(db, getSegment(db, rule.segment_id).rules, at).map((m) => m.id))
    : null;
  const settings = readCampaignSettings(db);
  const capCutoff =
    settings.frequencyCapDays > 0 ? daysBefore(at, settings.frequencyCapDays) : null;
  const { storeName, tierNames } = messageContext(db);
  const customer = db.prepare(
    `SELECT id, name, first_name, phone, is_active,
            CASE WHEN tier_override_code IS NOT NULL
                  AND (tier_override_until IS NULL OR tier_override_until > ?)
                 THEN tier_override_code ELSE tier_code END AS tier_code
     FROM customers WHERE id = ?`,
  );
  const planned: PlannedRun[] = [];
  for (const candidate of found) {
    if (inSegment && !inSegment.has(candidate.customerId)) continue;
    const row = customer.get(at, candidate.customerId) as CustomerRow | undefined;
    if (!row) continue;
    const base = {
      customerId: row.id,
      periodKey: candidate.periodKey,
      name: row.name,
      phone: row.phone,
    };
    let skip: SkipReason | null = null;
    if (!row.is_active) skip = 'inactive';
    else if (!row.phone) skip = 'no_phone';
    else if (latestSmsConsent(db, row.id) !== 'granted') skip = 'no_consent';
    else if (capCutoff && recentlyMessaged(db, row.id, capCutoff, null)) skip = 'frequency_cap';
    if (skip) {
      planned.push({ ...base, body: null, skip });
      continue;
    }
    const tier =
      candidate.tierName ?? (row.tier_code ? (tierNames.get(row.tier_code) ?? row.tier_code) : '');
    planned.push({
      ...base,
      body: renderCampaignMessage(rule.message, {
        name: row.name,
        first_name: row.first_name || row.name,
        tier,
        points: pointsBalance(db, row.id),
        store_name: storeName,
      }),
      skip: null,
    });
  }
  return planned;
}

const alreadyRan = (db: Database.Database) =>
  db.prepare(
    'SELECT 1 FROM marketing_automation_runs WHERE rule_id = ? AND customer_id = ? AND period_key = ?',
  );

/** Who the rule would reach today, without writing anything. */
export function previewRule(db: Database.Database, id: string, at: string, nowDate: Date) {
  const rule = getRule(db, id);
  const today = storeToday(db, nowDate);
  const ran = alreadyRan(db);
  const all = planRuns(db, rule, today, at);
  const fresh = all.filter((p) => !ran.get(rule.id, p.customerId, p.periodKey));
  const skipped: Record<string, number> = {};
  for (const p of fresh) if (p.skip) skipped[p.skip] = (skipped[p.skip] ?? 0) + 1;
  const eligible = fresh.filter((p) => !p.skip);
  return {
    matched: all.length,
    alreadyHandled: all.length - fresh.length,
    eligible: eligible.length,
    skipped,
    samples: eligible.slice(0, 5).map(({ name, phone, body }) => ({ name, phone, body })),
    sendMode: readCampaignSettings(db).sendMode,
    quietHours: inQuietHours(db, nowDate),
  };
}

export interface AutomationRunSummary {
  status: 'done' | 'quiet_hours' | 'live_unavailable';
  rules: number;
  dryRun: number;
  sent: number;
  skipped: number;
  failed: number;
}

/**
 * Runs every switched-on rule once. Each (rule, customer, period) is claimed by a unique row
 * before any send, so a restart or a second run never messages the same customer twice for the
 * same occasion. Quiet hours defer the whole run; `live` mode sends nothing.
 */
export async function runAutomations(
  db: Database.Database,
  params: { at: string; nowDate: Date; actorUserId?: string | null; provider?: SmsProvider },
): Promise<AutomationRunSummary> {
  const summary: AutomationRunSummary = {
    status: 'done',
    rules: 0,
    dryRun: 0,
    sent: 0,
    skipped: 0,
    failed: 0,
  };
  const { at } = params;
  db.prepare(
    `UPDATE marketing_automation_runs SET status = 'failed', error = 'interrupted', updated_at = ?
     WHERE status = 'pending' AND updated_at < ?`,
  ).run(
    at,
    new Date(new Date(`${at.replace(' ', 'T')}Z`).getTime() - STALE_PENDING_MINUTES * 60_000)
      .toISOString()
      .replace('T', ' ')
      .replace(/\..*$/, ''),
  );
  const settings = readCampaignSettings(db);
  if (settings.sendMode === 'live') return { ...summary, status: 'live_unavailable' };
  if (inQuietHours(db, params.nowDate)) return { ...summary, status: 'quiet_hours' };
  const mode = settings.sendMode;
  const provider = mode === 'mock' ? (params.provider ?? mockSmsProvider) : null;
  const today = storeToday(db, params.nowDate);
  const rules = listRules(db).filter((rule) => rule.enabled);
  summary.rules = rules.length;

  for (const rule of rules) {
    const pending = db.transaction(() => {
      const claim = db.prepare(
        `INSERT OR IGNORE INTO marketing_automation_runs
           (rule_id, customer_id, period_key, phone, body, status, skip_reason, send_mode, provider,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const toSend: (PlannedRun & { runId: number })[] = [];
      let claimed = 0;
      for (const p of planRuns(db, rule, today, at)) {
        if (claimed >= MAX_NEW_RUNS_PER_RULE) break;
        const status = p.skip ? 'skipped' : mode === 'dry_run' ? 'dry_run' : 'pending';
        const result = claim.run(
          rule.id,
          p.customerId,
          p.periodKey,
          p.phone,
          p.body,
          status,
          p.skip,
          mode,
          provider?.id ?? null,
          at,
          at,
        );
        if (result.changes === 0) continue;
        claimed += 1;
        if (status === 'skipped') summary.skipped += 1;
        else if (status === 'dry_run') summary.dryRun += 1;
        else toSend.push({ ...p, runId: Number(result.lastInsertRowid) });
      }
      return toSend;
    })();

    if (!provider) continue;
    const finish = db.prepare(
      `UPDATE marketing_automation_runs SET status = ?, provider_message_id = ?, error = ?,
         updated_at = ? WHERE id = ?`,
    );
    for (const p of pending) {
      let result: { ok: boolean; messageId?: string; error?: string };
      try {
        result = await provider.send(p.phone!, p.body!);
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : 'send failed' };
      }
      finish.run(
        result.ok ? 'sent' : 'failed',
        result.messageId ?? null,
        result.ok ? null : (result.error ?? 'send failed').slice(0, 200),
        at,
        p.runId,
      );
      if (result.ok) summary.sent += 1;
      else summary.failed += 1;
    }
  }

  if (summary.dryRun + summary.sent + summary.skipped + summary.failed > 0 || params.actorUserId)
    writeMarketingAudit(db, {
      actorUserId: params.actorUserId ?? null,
      action: 'automation.run',
      targetType: 'automation',
      targetId: 'sweep',
      details: { mode, ...summary },
      at,
    });
  return summary;
}

const SWEEP_INTERVAL_MS = 15 * 60_000;
let sweepHandle: ReturnType<typeof setInterval> | null = null;
let sweepRunning = false;

export function startAutomationSweep(
  getDb: () => Database.Database,
  nowFn: () => string,
  intervalMs = SWEEP_INTERVAL_MS,
): void {
  stopAutomationSweep();
  sweepHandle = setInterval(() => {
    if (sweepRunning) return;
    let db: Database.Database;
    try {
      db = getDb();
      if (!marketingModuleEnabled(db, 'automation')) return;
    } catch {
      return;
    }
    sweepRunning = true;
    runAutomations(db, { at: nowFn(), nowDate: new Date() })
      .catch((error) => console.error('[Marketing] Automation sweep failed:', error))
      .finally(() => {
        sweepRunning = false;
      });
  }, intervalMs);
  sweepHandle.unref?.();
}

export function stopAutomationSweep(): void {
  if (sweepHandle) {
    clearInterval(sweepHandle);
    sweepHandle = null;
  }
}

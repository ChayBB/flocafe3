import type Database from 'better-sqlite3';
import type { NextFunction, Request, Response } from 'express';
import { upsertSettings } from '../../db';
import { MarketingError } from './errors';
import {
  MARKETING_FLAG_SETTINGS,
  SEND_MODES,
  type CampaignSettings,
  type MarketingFlags,
  type MarketingModule,
  type SendMode,
} from '../../../shared/marketing';

const isOn = (value: unknown) => value === '1' || value === 'true';

function readSetting(db: Database.Database, key: string): string | undefined {
  return (
    db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  )?.value;
}

export function readMarketingFlags(db: Database.Database): MarketingFlags {
  return {
    center: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.center)),
    membership: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.membership)),
    campaigns: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.campaigns)),
    facebook: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.facebook)),
    calendar: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.calendar)),
    automation: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.automation)),
    analytics: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.analytics)),
  };
}

/**
 * Campaigns build on membership segments and consent, so they need membership switched on too.
 * Automation sends through the campaign path, so it needs campaigns as well. Analytics reports on
 * members, so it needs membership.
 */
export function marketingModuleEnabled(db: Database.Database, module: MarketingModule): boolean {
  const flags = readMarketingFlags(db);
  if (!flags.center || !flags[module]) return false;
  if (module === 'campaigns') return flags.membership;
  if (module === 'automation') return flags.membership && flags.campaigns;
  if (module === 'analytics') return flags.membership;
  return true;
}

const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function readCampaignSettings(db: Database.Database): CampaignSettings {
  const mode = readSetting(db, 'marketing_send_mode');
  const cap = Number(readSetting(db, 'marketing_frequency_cap_days'));
  const start = readSetting(db, 'marketing_quiet_hours_start') ?? '';
  const end = readSetting(db, 'marketing_quiet_hours_end') ?? '';
  return {
    sendMode: SEND_MODES.includes(mode as SendMode) ? (mode as SendMode) : 'dry_run',
    quietHoursStart: HH_MM.test(start) ? start : '21:00',
    quietHoursEnd: HH_MM.test(end) ? end : '09:00',
    frequencyCapDays: Number.isInteger(cap) && cap >= 0 && cap <= 90 ? cap : 7,
  };
}

/** Saves campaign settings. `live` is refused because no live SMS provider is configured. */
export function updateCampaignSettings(
  db: Database.Database,
  patch: Record<string, unknown>,
  actorUserId: string | null,
  at: string,
): CampaignSettings {
  const before = readCampaignSettings(db);
  const updates: Record<string, string> = {};
  if (patch.sendMode !== undefined) {
    if (patch.sendMode === 'live')
      throw new MarketingError('No live SMS provider is configured', 'live_unavailable');
    if (patch.sendMode !== 'dry_run' && patch.sendMode !== 'mock')
      throw new MarketingError('Unknown send mode', 'send_mode_invalid');
    updates.marketing_send_mode = patch.sendMode;
  }
  for (const [field, key] of [
    ['quietHoursStart', 'marketing_quiet_hours_start'],
    ['quietHoursEnd', 'marketing_quiet_hours_end'],
  ] as const) {
    if (patch[field] === undefined) continue;
    if (typeof patch[field] !== 'string' || !HH_MM.test(patch[field] as string))
      throw new MarketingError('Time must be HH:MM', 'time_invalid');
    updates[key] = patch[field] as string;
  }
  if (patch.frequencyCapDays !== undefined) {
    const cap = patch.frequencyCapDays;
    if (!Number.isInteger(cap) || (cap as number) < 0 || (cap as number) > 90)
      throw new MarketingError('Cap must be 0 to 90 days', 'cap_invalid');
    updates.marketing_frequency_cap_days = String(cap);
  }
  if (Object.keys(updates).length === 0) return before;
  upsertSettings(updates);
  const after = readCampaignSettings(db);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'campaign_settings.update',
    targetType: 'setting',
    details: { before, after },
    at,
  });
  return after;
}

export function writeMarketingAudit(
  db: Database.Database,
  entry: {
    actorUserId: string | null;
    action: string;
    targetType?: string | null;
    targetId?: string | null;
    details?: Record<string, unknown> | null;
    at: string;
  },
): void {
  db.prepare(
    `INSERT INTO marketing_audit_log (actor_user_id, action, target_type, target_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    entry.actorUserId,
    entry.action,
    entry.targetType ?? null,
    entry.targetId ?? null,
    entry.details ? JSON.stringify(entry.details) : null,
    entry.at,
  );
}

/** Saves the flags that are present in `patch` and audits each change. */
export function updateMarketingFlags(
  db: Database.Database,
  patch: Partial<MarketingFlags>,
  actorUserId: string | null,
  at: string,
): MarketingFlags {
  const before = readMarketingFlags(db);
  for (const name of Object.keys(MARKETING_FLAG_SETTINGS) as (keyof MarketingFlags)[]) {
    const next = patch[name];
    if (typeof next !== 'boolean' || next === before[name]) continue;
    upsertSettings({ [MARKETING_FLAG_SETTINGS[name]]: next ? '1' : '0' });
    writeMarketingAudit(db, {
      actorUserId,
      action: 'flag.update',
      targetType: 'setting',
      targetId: MARKETING_FLAG_SETTINGS[name],
      details: { from: before[name], to: next },
      at,
    });
  }
  return readMarketingFlags(db);
}

/** Answers 404 while the module is switched off, so a disabled feature looks absent. */
export function requireMarketingModule(module: MarketingModule, getDb: () => Database.Database) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (!marketingModuleEnabled(getDb(), module)) {
      res.status(404).json({ error: 'Not found', code: 'marketing_disabled' });
      return;
    }
    next();
  };
}

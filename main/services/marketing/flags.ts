import type Database from 'better-sqlite3';
import type { NextFunction, Request, Response } from 'express';
import { upsertSettings } from '../../db';
import {
  MARKETING_FLAG_SETTINGS,
  type MarketingFlags,
  type MarketingModule,
} from '../../../shared/marketing';

const isOn = (value: unknown) => value === '1' || value === 'true';

function readSetting(db: Database.Database, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as any)?.value;
}

export function readMarketingFlags(db: Database.Database): MarketingFlags {
  return {
    center: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.center)),
    membership: isOn(readSetting(db, MARKETING_FLAG_SETTINGS.membership)),
  };
}

export function marketingModuleEnabled(db: Database.Database, module: MarketingModule): boolean {
  const flags = readMarketingFlags(db);
  return flags.center && flags[module];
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

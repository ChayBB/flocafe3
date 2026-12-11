/**
 * Builds a store's table rotation plan from staff names and table numbers, checked against the
 * database: every name must match exactly one active server (an optional id prefix pins it), and
 * every table number exactly one active table. Dry run by default; --apply saves the plan in one
 * transaction through the same service the app uses. Writes only to a database under FLO_QA_ROOT.
 *
 * Usage: node tests/run-electron-node-test.cjs scripts/table-rotation-correction.ts \
 *          --db <flo.db> --config <plan.json> [--apply] [--days 30]
 */
import path from 'node:path';
import fs from 'node:fs';

type Db = any;

export interface CorrectionStaff {
  name: string;
  id_prefix?: string;
}

export interface CorrectionConfig {
  start_business_date: string;
  zones: { key: string; name: string; tables: string[]; backups?: string[] }[];
  members: CorrectionStaff[];
  standby: CorrectionStaff[];
}

export interface CorrectionPlanResult {
  ok: boolean;
  errors: string[];
  plan: any;
  before: any;
  unchanged: boolean;
}

function services() {
  return {
    plans: require('../main/services/table-rotation-plan'),
    rotation: require('../main/services/table-owner-rotation'),
    attendance: require('../main/services/attendance'),
  };
}

function resolveStaff(db: Db, entry: CorrectionStaff, errors: string[]): string | null {
  const rows = db
    .prepare("SELECT id FROM users WHERE name = ? AND is_active = 1 AND role = 'server'")
    .all(entry.name) as { id: string }[];
  const matches = entry.id_prefix
    ? rows.filter((row) => row.id.startsWith(entry.id_prefix!))
    : rows;
  if (matches.length !== 1) {
    errors.push(
      `staff "${entry.name}"${entry.id_prefix ? ` (${entry.id_prefix})` : ''}: ${matches.length} active matches`,
    );
    return null;
  }
  return matches[0].id;
}

export function planCorrection(db: Db, config: CorrectionConfig): CorrectionPlanResult {
  const { plans } = services();
  const errors: string[] = [];
  const tableId = (number: string) => {
    const rows = db
      .prepare('SELECT id FROM tables WHERE number = ? AND is_active = 1')
      .all(number) as { id: string }[];
    if (rows.length !== 1) {
      errors.push(`table "${number}": ${rows.length} active matches`);
      return null;
    }
    return rows[0].id;
  };
  const body = {
    enabled: true,
    start_business_date: config.start_business_date,
    zones: config.zones.map((zone) => ({
      key: zone.key,
      name: zone.name,
      table_ids: zone.tables.map(tableId).filter(Boolean),
      ...(zone.backups ? { backups: zone.backups } : {}),
    })),
    members: config.members.map((entry) => resolveStaff(db, entry, errors)).filter(Boolean),
    standby: config.standby.map((entry) => resolveStaff(db, entry, errors)).filter(Boolean),
  };
  const before = plans.readRotationPlan(db);
  if (errors.length) return { ok: false, errors, plan: null, before, unchanged: false };
  const validation = plans.validateRotationPlanInput(db, body);
  if (!validation.ok) {
    return {
      ok: false,
      errors: [`${validation.code}: ${validation.error}`],
      plan: null,
      before,
      unchanged: false,
    };
  }
  const unzoned = plans
    .rotationPlanIssues(db, validation.plan)
    .filter((issue: any) => issue.code === 'PLAN_TABLE_UNZONED');
  if (unzoned.length) {
    return {
      ok: false,
      errors: [`active tables outside every zone: ${unzoned[0].ids.join(', ')}`],
      plan: null,
      before,
      unchanged: false,
    };
  }
  return {
    ok: true,
    errors: [],
    plan: validation.plan,
    before,
    unchanged: JSON.stringify(before) === JSON.stringify(validation.plan),
  };
}

export function applyCorrection(
  db: Db,
  config: CorrectionConfig,
  options: { apply: boolean; actor: string; businessDate?: string },
): CorrectionPlanResult & { written: boolean; changes: number } {
  const { plans, attendance } = services();
  const result = planCorrection(db, config);
  if (!result.ok || result.unchanged || !options.apply)
    return { ...result, written: false, changes: 0 };
  const businessDate = options.businessDate ?? attendance.currentBusinessDate(db);
  const { changes } = plans.saveRotationPlan(db, result.plan, options.actor, businessDate);
  return { ...result, written: true, changes: changes.length };
}

function mappingRows(db: Db) {
  return db
    .prepare(
      'SELECT id, number, floor, owner_user_id, backup_user_id FROM tables WHERE is_active = 1',
    )
    .all();
}

function main(argv: string[]) {
  const arg = (name: string) => {
    const index = argv.indexOf(name);
    return index >= 0 ? argv[index + 1] : undefined;
  };
  const dbPath = arg('--db');
  const configPath = arg('--config');
  const apply = argv.includes('--apply');
  const days = Number(arg('--days') ?? 30);
  if (!dbPath || !configPath) {
    console.error('Usage: --db <flo.db> --config <plan.json> [--apply] [--days 30]');
    process.exit(2);
  }
  const qaRoot = path.resolve(process.env.FLO_QA_ROOT || 'C:\\FloCafe3-QA');
  const resolved = path.resolve(dbPath);
  if (
    !fs.existsSync(path.join(qaRoot, '.flo-qa-root')) ||
    !resolved.toLowerCase().startsWith(qaRoot.toLowerCase() + path.sep)
  ) {
    console.error(`Refusing: ${resolved} is not inside the marked QA root ${qaRoot}`);
    process.exit(3);
  }
  const Database = require('better-sqlite3');
  const db = new Database(resolved, { fileMustExist: true });
  try {
    for (const table of [
      'settings',
      'tables',
      'users',
      'table_owner_audit',
      'table_staff_shares',
      'table_staff_attendance',
    ]) {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)) {
        throw new Error(`database has no ${table} table; open it once with this build first`);
      }
    }
    const config = JSON.parse(
      fs.readFileSync(path.resolve(configPath), 'utf8'),
    ) as CorrectionConfig;
    const { plans, attendance } = services();
    const owner = db
      .prepare(
        "SELECT id FROM users WHERE role = 'owner' AND is_active = 1 ORDER BY created_at LIMIT 1",
      )
      .get() as { id: string } | undefined;
    const before = mappingRows(db);
    const result = db.transaction(() =>
      applyCorrection(db, config, { apply, actor: owner?.id ?? '' }),
    )();
    const after = mappingRows(db);
    const businessDate = attendance.currentBusinessDate(db);
    console.log(
      JSON.stringify(
        {
          mode: apply ? 'apply' : 'dry-run',
          business_date: businessDate,
          ok: result.ok,
          errors: result.errors,
          unchanged: result.unchanged,
          written: result.written,
          table_changes: result.changes,
          plan: result.plan,
          preview: result.plan ? plans.rotationPreview(result.plan, businessDate, days) : null,
          mapping_before: before,
          mapping_after: after,
        },
        null,
        1,
      ),
    );
    if (!result.ok) process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (require.main === module) {
  const Module = require('module');
  const load = Module._load;
  Module._load = function (request: string, ...rest: unknown[]) {
    if (request === 'electron') {
      return {
        app: {
          isPackaged: false,
          getPath: () => path.dirname(process.cwd()),
          getVersion: () => 'qa',
        },
      };
    }
    return load.call(this, request, ...rest);
  };
  main(process.argv.slice(2));
}

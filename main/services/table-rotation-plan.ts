import { getDatabase, now } from '../db';
import { currentBusinessDate } from './attendance';
import {
  activeTablesInOrder,
  assignableStaff,
  daysBetween,
  isTableBackupEnabled,
  readSetting,
  readTableOwnerAssignmentSettings,
  recordAudit,
  setTableStaff,
  tableHolders,
  writeSetting,
  type TableAssignmentChange,
} from './table-owner-rotation';

type Db = ReturnType<typeof getDatabase>;

export const ROTATION_PLAN_KEY = 'table_rotation_plan';
export const ROTATION_COVERAGE_KEY = 'table_rotation_coverage';
export const ROTATION_PREVIEW_MAX_DAYS = 60;
export const COVERAGE_REASON_MAX = 200;
const ZONE_KEY_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export interface RotationPlanZone {
  key: string;
  name: string;
  table_ids: string[];
  /** Zones whose staff back this zone up, nearest first; derived from zone order when omitted. */
  backups?: string[];
}

/**
 * A store's own rotation: each member serves one zone a day and moves to the next zone the next
 * business day, counted from the start date. Standby staff hold no zone and never join the cycle.
 */
export interface RotationPlan {
  version: 1;
  enabled: boolean;
  start_business_date: string | null;
  zones: RotationPlanZone[];
  members: string[];
  standby: string[];
}

export interface CoverageAssignment {
  zone_key: string;
  user_id: string;
  reason: string;
  actor_user_id: string | null;
  at: string;
}

interface CoverageRecord {
  business_date: string;
  assignments: CoverageAssignment[];
}

export type RotationIssueCode =
  | 'PLAN_NO_START_DATE'
  | 'PLAN_ZONE_MEMBER_MISMATCH'
  | 'PLAN_MEMBER_INACTIVE'
  | 'PLAN_STANDBY_INACTIVE'
  | 'PLAN_TABLE_INACTIVE'
  | 'PLAN_TABLE_UNZONED';

export interface RotationIssue {
  code: RotationIssueCode;
  blocking: boolean;
  ids: string[];
}

export interface RotationZoneDay {
  key: string;
  name: string;
  table_ids: string[];
  planned_owner: string | null;
  planned_owner_present: boolean;
  effective_owner: string | null;
  coverage: CoverageAssignment | null;
  status: 'ok' | 'covered' | 'uncovered';
  /** Backups by attendance today: absent staff are skipped and the next zone's owner steps up. */
  backup1: string | null;
  backup2: string | null;
  /** Backups the saved cycle names for today, before attendance; never rewritten by a step-up. */
  planned_backup1: string | null;
  planned_backup2: string | null;
  suggestions: string[];
}

export interface RotationDay {
  business_date: string;
  started: boolean;
  day_number: number | null;
  zones: RotationZoneDay[];
}

export interface RotationStatus {
  plan: RotationPlan;
  governs: boolean;
  issues: RotationIssue[];
  blocked: boolean;
  today: RotationDay;
  standby: { id: string; present: boolean }[];
  preview: { business_date: string; day_number: number | null; zones: PreviewZone[] }[];
}

export interface PreviewZone {
  key: string;
  owner: string | null;
  backup1: string | null;
  backup2: string | null;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isBusinessDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    DATE_PATTERN.test(value) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

function shiftDate(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

/** Reads the saved plan; a missing or unreadable value means the store uses the standard rotation. */
export function readRotationPlan(db: Db): RotationPlan | null {
  const raw = readSetting(db, ROTATION_PLAN_KEY);
  if (!raw) return null;
  try {
    const parsed = parseRotationPlan(JSON.parse(raw));
    return parsed.ok ? parsed.plan : null;
  } catch {
    return null;
  }
}

/** The plan decides table staff only while it is enabled and the store rotates daily. */
export function rotationPlanGoverns(db: Db, plan = readRotationPlan(db)): plan is RotationPlan {
  return Boolean(plan?.enabled) && readTableOwnerAssignmentSettings(db).mode === 'rotate_daily';
}

type ParseResult = { ok: true; plan: RotationPlan } | { ok: false; code: string; error: string };

function parseRotationPlan(body: unknown): ParseResult {
  const input = (body ?? {}) as Record<string, unknown>;
  const fail = (code: string, error: string): ParseResult => ({ ok: false, code, error });
  if (typeof input.enabled !== 'boolean')
    return fail('PLAN_INVALID', 'enabled must be true or false');
  const start = input.start_business_date ?? null;
  if (start !== null && !isBusinessDate(start)) {
    return fail('PLAN_START_DATE_INVALID', 'start_business_date must be a YYYY-MM-DD date');
  }
  if (!isStringList(input.members) || !isStringList(input.standby)) {
    return fail('PLAN_STAFF_INVALID', 'members and standby must be lists of staff ids');
  }
  if (!Array.isArray(input.zones) || input.zones.length === 0) {
    return fail('PLAN_ZONES_INVALID', 'zones must be a non-empty list');
  }
  const zones: RotationPlanZone[] = [];
  for (const raw of input.zones as Record<string, unknown>[]) {
    const key = raw?.key;
    const name = typeof raw?.name === 'string' ? raw.name.trim() : '';
    if (typeof key !== 'string' || !ZONE_KEY_PATTERN.test(key) || !name || name.length > 60) {
      return fail('PLAN_ZONES_INVALID', 'Each zone needs a short key and a name');
    }
    if (!isStringList(raw.table_ids) || raw.table_ids.length === 0) {
      return fail('PLAN_ZONES_INVALID', 'Each zone needs a list of table ids');
    }
    if (raw.backups !== undefined && !isStringList(raw.backups)) {
      return fail('PLAN_ZONES_INVALID', 'Zone backups must be a list of zone keys');
    }
    zones.push({
      key,
      name,
      table_ids: [...raw.table_ids],
      ...(raw.backups !== undefined ? { backups: [...(raw.backups as string[])] } : {}),
    });
  }
  return {
    ok: true,
    plan: {
      version: 1,
      enabled: input.enabled,
      start_business_date: start as string | null,
      zones,
      members: [...input.members],
      standby: [...input.standby],
    },
  };
}

export type RotationPlanValidation =
  | { ok: true; plan: RotationPlan }
  | { ok: false; code: string; error: string };

/** Checks a plan a manager saves: real active staff, tables in one zone each, one member per zone. */
export function validateRotationPlanInput(db: Db, body: unknown): RotationPlanValidation {
  const parsed = parseRotationPlan(body);
  if (!parsed.ok) return parsed;
  const plan = parsed.plan;
  const fail = (code: string, error: string): RotationPlanValidation => ({
    ok: false,
    code,
    error,
  });
  const keys = new Set<string>();
  const seenTables = new Set<string>();
  const existing = new Set(
    (db.prepare('SELECT id FROM tables').all() as { id: string }[]).map((row) => row.id),
  );
  for (const zone of plan.zones) {
    if (keys.has(zone.key)) return fail('PLAN_ZONES_INVALID', 'Zone keys must be unique');
    keys.add(zone.key);
    for (const id of zone.table_ids) {
      if (!existing.has(id)) return fail('TABLE_NOT_FOUND', `Table ${id} was not found`);
      if (seenTables.has(id)) {
        return fail('PLAN_TABLE_DUPLICATE', 'A table can belong to only one zone');
      }
      seenTables.add(id);
    }
  }
  for (const zone of plan.zones) {
    if (
      zone.backups &&
      (zone.backups.some((key) => !keys.has(key) || key === zone.key) ||
        new Set(zone.backups).size !== zone.backups.length)
    ) {
      return fail('PLAN_ZONES_INVALID', 'Zone backups must name other zones of the plan once');
    }
  }
  const everyone = [...plan.members, ...plan.standby];
  if (new Set(everyone).size !== everyone.length) {
    return fail('PLAN_STAFF_DUPLICATE', 'Each staff member can be listed only once');
  }
  if (plan.members.length !== plan.zones.length) {
    return fail(
      'PLAN_ZONE_MEMBER_MISMATCH',
      'The plan needs exactly one rotation member for each zone',
    );
  }
  const staff = new Set(assignableStaff(db).map((member) => member.id));
  if (everyone.some((id) => !staff.has(id))) {
    return fail('ROSTER_STAFF_UNKNOWN', 'Staff member was not found or is inactive');
  }
  if (plan.enabled && !plan.start_business_date) {
    return fail('PLAN_NO_START_DATE', 'An enabled plan needs a start business date');
  }
  return { ok: true, plan };
}

/** Problems the plan has with today's staff and tables; blocking ones stop automatic changes. */
export function rotationPlanIssues(db: Db, plan: RotationPlan): RotationIssue[] {
  const issues: RotationIssue[] = [];
  if (!plan.start_business_date)
    issues.push({ code: 'PLAN_NO_START_DATE', blocking: true, ids: [] });
  if (plan.members.length !== plan.zones.length) {
    issues.push({ code: 'PLAN_ZONE_MEMBER_MISMATCH', blocking: true, ids: [] });
  }
  const staff = new Set(assignableStaff(db).map((member) => member.id));
  const inactiveMembers = plan.members.filter((id) => !staff.has(id));
  if (inactiveMembers.length) {
    issues.push({ code: 'PLAN_MEMBER_INACTIVE', blocking: true, ids: inactiveMembers });
  }
  const inactiveStandby = plan.standby.filter((id) => !staff.has(id));
  if (inactiveStandby.length) {
    issues.push({ code: 'PLAN_STANDBY_INACTIVE', blocking: false, ids: inactiveStandby });
  }
  const active = new Set(activeTablesInOrder(db).map((table) => table.id));
  const zoned = new Set(plan.zones.flatMap((zone) => zone.table_ids));
  const inactiveTables = [...zoned].filter((id) => !active.has(id));
  if (inactiveTables.length) {
    issues.push({ code: 'PLAN_TABLE_INACTIVE', blocking: false, ids: inactiveTables });
  }
  const unzoned = [...active].filter((id) => !zoned.has(id));
  if (unzoned.length) issues.push({ code: 'PLAN_TABLE_UNZONED', blocking: false, ids: unzoned });
  return issues;
}

/** Backup zones nearest first: explicit ones, else the other zones by distance in plan order. */
export function zoneBackupOrder(plan: RotationPlan, zoneKey: string): string[] {
  const index = plan.zones.findIndex((zone) => zone.key === zoneKey);
  if (index < 0) return [];
  const explicit = plan.zones[index].backups;
  if (explicit) return explicit;
  return plan.zones
    .map((zone, position) => ({ key: zone.key, distance: Math.abs(position - index), position }))
    .filter((entry) => entry.position !== index)
    .sort((a, b) => a.distance - b.distance || a.position - b.position)
    .map((entry) => entry.key);
}

/** Zero-based day of the cycle for the business date, or null before the plan starts. */
export function rotationDayIndex(plan: RotationPlan, businessDate: string): number | null {
  if (!plan.start_business_date || plan.members.length === 0) return null;
  const elapsed = daysBetween(plan.start_business_date, businessDate);
  if (elapsed < 0) return null;
  return elapsed % plan.members.length;
}

/** Member k serves zone (k + day) on each day of the cycle; attendance never changes this. */
export function plannedZoneOwners(plan: RotationPlan, businessDate: string): Map<string, string> {
  const day = rotationDayIndex(plan, businessDate);
  const owners = new Map<string, string>();
  if (day === null || plan.members.length !== plan.zones.length) return owners;
  plan.members.forEach((member, k) => {
    owners.set(plan.zones[(k + day) % plan.zones.length].key, member);
  });
  return owners;
}

function absentStaff(db: Db, businessDate: string): Set<string> {
  return new Set(
    (
      db
        .prepare(
          'SELECT user_id FROM table_staff_attendance WHERE business_date = ? AND present = 0',
        )
        .all(businessDate) as { user_id: string }[]
    ).map((row) => row.user_id),
  );
}

/** Today's manager-confirmed cover; a record from an earlier business day has already expired. */
export function readCoverage(db: Db, businessDate: string): CoverageAssignment[] {
  try {
    const saved = JSON.parse(readSetting(db, ROTATION_COVERAGE_KEY) ?? '') as CoverageRecord;
    if (saved?.business_date === businessDate && Array.isArray(saved.assignments)) {
      return saved.assignments.filter(
        (entry) => typeof entry?.zone_key === 'string' && typeof entry?.user_id === 'string',
      );
    }
  } catch {
    // No cover saved for today.
  }
  return [];
}

/**
 * Planned owner comes from the cycle alone. The effective owner is the planned owner while present,
 * else the person a manager confirmed as cover, else nobody (the zone is uncovered). Backups are the
 * effective owners of the backup zones, nearest first.
 */
export function rotationDay(db: Db, plan: RotationPlan, businessDate: string): RotationDay {
  const day = rotationDayIndex(plan, businessDate);
  const planned = plannedZoneOwners(plan, businessDate);
  const absent = absentStaff(db, businessDate);
  const coverage = new Map(readCoverage(db, businessDate).map((entry) => [entry.zone_key, entry]));
  const active = new Set(activeTablesInOrder(db).map((table) => table.id));
  const staff = new Set(assignableStaff(db).map((member) => member.id));
  const base = plan.zones.map((zone) => {
    const plannedOwner = planned.get(zone.key) ?? null;
    const present = plannedOwner !== null && !absent.has(plannedOwner);
    const cover = coverage.get(zone.key) ?? null;
    const usableCover =
      !present && cover && staff.has(cover.user_id) && !absent.has(cover.user_id) ? cover : null;
    const effective = present ? plannedOwner : (usableCover?.user_id ?? null);
    return {
      zone,
      plannedOwner,
      present,
      cover: usableCover,
      effective,
      status: (present ? 'ok' : usableCover ? 'covered' : 'uncovered') as RotationZoneDay['status'],
    };
  });
  const effectiveOf = new Map(base.map((entry) => [entry.zone.key, entry.effective]));
  const busy = new Set(base.map((entry) => entry.effective).filter(Boolean) as string[]);
  const presentStaff = assignableStaff(db)
    .map((member) => member.id)
    .filter((id) => !absent.has(id));
  return {
    business_date: businessDate,
    started: day !== null,
    day_number: day === null ? null : day + 1,
    zones: base.map((entry) => {
      const backups = zoneBackupOrder(plan, entry.zone.key)
        .map((key) => effectiveOf.get(key) ?? null)
        .filter((id): id is string => Boolean(id) && id !== entry.effective);
      const unique = [...new Set(backups)];
      const plannedBackups = zoneBackupOrder(plan, entry.zone.key)
        .map((key) => planned.get(key) ?? null)
        .filter((id): id is string => Boolean(id) && id !== entry.plannedOwner);
      const suggestions =
        entry.status === 'uncovered'
          ? [
              ...plan.standby.filter((id) => presentStaff.includes(id) && !busy.has(id)),
              ...presentStaff.filter(
                (id) => !plan.standby.includes(id) && !busy.has(id) && id !== entry.plannedOwner,
              ),
              ...plan.standby.filter((id) => presentStaff.includes(id) && busy.has(id)),
              ...presentStaff.filter((id) => !plan.standby.includes(id) && busy.has(id)),
            ]
          : [];
      return {
        key: entry.zone.key,
        name: entry.zone.name,
        table_ids: entry.zone.table_ids.filter((id) => active.has(id)),
        planned_owner: entry.plannedOwner,
        planned_owner_present: entry.present,
        effective_owner: entry.effective,
        coverage: entry.cover,
        status: entry.status,
        backup1: unique[0] ?? null,
        backup2: unique[1] ?? null,
        planned_backup1: plannedBackups[0] ?? null,
        planned_backup2: plannedBackups[1] ?? null,
        suggestions,
      };
    }),
  };
}

/** The planned cycle for the coming days, without attendance or cover. */
export function rotationPreview(
  plan: RotationPlan,
  fromDate: string,
  days: number,
): RotationStatus['preview'] {
  return Array.from({ length: days }, (_, offset) => {
    const date = shiftDate(fromDate, offset);
    const owners = plannedZoneOwners(plan, date);
    const day = rotationDayIndex(plan, date);
    return {
      business_date: date,
      day_number: day === null ? null : day + 1,
      zones: plan.zones.map((zone) => {
        const owner = owners.get(zone.key) ?? null;
        const backups = zoneBackupOrder(plan, zone.key)
          .map((key) => owners.get(key) ?? null)
          .filter((id): id is string => Boolean(id) && id !== owner);
        return { key: zone.key, owner, backup1: backups[0] ?? null, backup2: backups[1] ?? null };
      }),
    };
  });
}

export function rotationStatus(
  db: Db,
  businessDate = currentBusinessDate(db),
  previewDays = 7,
): RotationStatus | null {
  const plan = readRotationPlan(db);
  if (!plan) return null;
  const issues = rotationPlanIssues(db, plan);
  const absent = absentStaff(db, businessDate);
  return {
    plan,
    governs: rotationPlanGoverns(db, plan),
    issues,
    blocked: issues.some((issue) => issue.blocking),
    today: rotationDay(db, plan, businessDate),
    standby: plan.standby.map((id) => ({ id, present: !absent.has(id) })),
    preview: rotationPreview(plan, businessDate, previewDays),
  };
}

/**
 * Writes the day's staff onto the plan's tables only: owner is the effective owner (the planned owner
 * stays on an uncovered zone), backup1 goes to the table's backup column and backup2 to a shared
 * backup. Tables outside the plan keep their staff. A blocking issue changes nothing.
 */
export function applyRotationPlan(
  db: Db,
  businessDate: string,
  audit: { action: string; actorUserId: string | null },
  plan = readRotationPlan(db),
): TableAssignmentChange[] {
  if (!plan) return [];
  if (rotationPlanIssues(db, plan).some((issue) => issue.blocking)) return [];
  const day = rotationDay(db, plan, businessDate);
  if (!day.started) return [];
  const backupEnabled = isTableBackupEnabled(db);
  const tables = new Map(activeTablesInOrder(db).map((table) => [table.id, table]));
  const holders = tableHolders(db, [...tables.values()]);
  const removeShares = db.prepare('DELETE FROM table_staff_shares WHERE table_id = ?');
  const insertShare = db.prepare(
    'INSERT INTO table_staff_shares (table_id, user_id, kind, created_at) VALUES (?, ?, ?, ?)',
  );
  const changes: TableAssignmentChange[] = [];
  for (const zone of day.zones) {
    const owner = zone.effective_owner ?? zone.planned_owner;
    const backup1 = backupEnabled ? zone.backup1 : null;
    const backup2 = backupEnabled ? zone.backup2 : null;
    for (const tableId of zone.table_ids) {
      const table = tables.get(tableId);
      if (!table) continue;
      changes.push(
        ...setTableStaff(
          db,
          table,
          { owner, backup: backup1 },
          { ...audit, businessDate, mode: 'rotation_plan' },
        ),
      );
      const before = holders.get(tableId) ?? { owners: [], backups: [] };
      const sharedBefore = [...before.owners.slice(1), ...before.backups.slice(1)];
      const sharedAfter = backup2 ? [backup2] : [];
      if (
        sharedBefore.length === sharedAfter.length &&
        before.owners.length <= 1 &&
        sharedBefore.every((id, index) => id === sharedAfter[index])
      ) {
        continue;
      }
      removeShares.run(tableId);
      if (backup2) insertShare.run(tableId, backup2, 'backup', now());
      changes.push({
        table_id: tableId,
        kind: 'backup',
        previous_user_id: before.backups[1] ?? null,
        next_user_id: backup2,
      });
      recordAudit(db, {
        action: audit.action,
        tableId,
        floor: table.floor,
        previousUserId: before.backups[1] ?? null,
        nextUserId: backup2,
        actorUserId: audit.actorUserId,
        businessDate,
        details: { kind: 'backup', tier: 2, shared: true, mode: 'rotation_plan' },
      });
    }
  }
  return changes;
}

/** Saves the plan; enabling it switches the store to daily rotation and applies today's plan. */
export function saveRotationPlan(
  db: Db,
  plan: RotationPlan,
  actorUserId: string,
  businessDate = currentBusinessDate(db),
): { changes: TableAssignmentChange[] } {
  return db.transaction(() => {
    const before = readRotationPlan(db);
    writeSetting(db, ROTATION_PLAN_KEY, JSON.stringify(plan));
    recordAudit(db, {
      action: 'rotation_plan_saved',
      actorUserId,
      businessDate,
      details: { before, after: plan },
    });
    if (!plan.enabled) return { changes: [] };
    writeSetting(db, 'table_owner_assignment_last_run', businessDate);
    if (readTableOwnerAssignmentSettings(db).mode !== 'rotate_daily') {
      const previous = readTableOwnerAssignmentSettings(db).mode;
      writeSetting(db, 'table_owner_assignment_mode', 'rotate_daily');
      recordAudit(db, {
        action: 'mode_changed',
        actorUserId,
        businessDate,
        details: { from: previous, to: 'rotate_daily', reason: 'rotation_plan' },
      });
    }
    return {
      changes: applyRotationPlan(db, businessDate, { action: 'rotation_plan', actorUserId }, plan),
    };
  })();
}

export type CoverageValidation =
  | { ok: true; zoneKey: string; userId: string | null; reason: string }
  | { ok: false; status: number; code: string; error: string };

/** A manager confirms who covers an absent member's zone today, or clears that cover. */
export function validateCoverage(
  db: Db,
  body: unknown,
  businessDate = currentBusinessDate(db),
): CoverageValidation {
  const plan = readRotationPlan(db);
  const fail = (status: number, code: string, error: string): CoverageValidation => ({
    ok: false,
    status,
    code,
    error,
  });
  if (!plan || !rotationPlanGoverns(db, plan)) {
    return fail(409, 'ROTATION_PLAN_OFF', 'The store does not use a rotation plan');
  }
  const input = (body ?? {}) as { zone_key?: unknown; user_id?: unknown; reason?: unknown };
  const zone = plan.zones.find((entry) => entry.key === input.zone_key);
  if (!zone) return fail(400, 'ZONE_NOT_FOUND', 'Zone not found in the rotation plan');
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (reason.length > COVERAGE_REASON_MAX) {
    return fail(
      400,
      'COVERAGE_REASON_INVALID',
      `reason must be up to ${COVERAGE_REASON_MAX} characters`,
    );
  }
  if (input.user_id === null) return { ok: true, zoneKey: zone.key, userId: null, reason };
  if (typeof input.user_id !== 'string') {
    return fail(400, 'ROSTER_STAFF_UNKNOWN', 'Staff member was not found or is inactive');
  }
  if (!assignableStaff(db).some((member) => member.id === input.user_id)) {
    return fail(400, 'ROSTER_STAFF_UNKNOWN', 'Staff member was not found or is inactive');
  }
  if (absentStaff(db, businessDate).has(input.user_id)) {
    return fail(409, 'COVER_STAFF_ABSENT', 'This staff member is marked absent today');
  }
  const day = rotationDay(db, plan, businessDate);
  const zoneDay = day.zones.find((entry) => entry.key === zone.key);
  if (!day.started || !zoneDay) {
    return fail(409, 'ROTATION_NOT_STARTED', 'The rotation plan has not started yet');
  }
  if (zoneDay.planned_owner_present) {
    return fail(409, 'ZONE_OWNER_PRESENT', 'The zone owner is working today');
  }
  return { ok: true, zoneKey: zone.key, userId: input.user_id, reason };
}

/** Saves today's cover for one zone and reapplies the plan; history stays in the audit log. */
export function setZoneCoverage(
  db: Db,
  input: { zoneKey: string; userId: string | null; reason: string },
  actorUserId: string,
  businessDate = currentBusinessDate(db),
): { changes: TableAssignmentChange[] } {
  return db.transaction(() => {
    const current = readCoverage(db, businessDate);
    const previous = current.find((entry) => entry.zone_key === input.zoneKey) ?? null;
    const others = current.filter((entry) => entry.zone_key !== input.zoneKey);
    const next = input.userId
      ? [
          ...others,
          {
            zone_key: input.zoneKey,
            user_id: input.userId,
            reason: input.reason,
            actor_user_id: actorUserId,
            at: now(),
          },
        ]
      : others;
    writeSetting(
      db,
      ROTATION_COVERAGE_KEY,
      JSON.stringify({ business_date: businessDate, assignments: next } satisfies CoverageRecord),
    );
    recordAudit(db, {
      action: input.userId ? 'coverage_assigned' : 'coverage_cleared',
      previousUserId: previous?.user_id ?? null,
      nextUserId: input.userId,
      actorUserId,
      businessDate,
      details: { zone_key: input.zoneKey, reason: input.reason },
    });
    return {
      changes: applyRotationPlan(db, businessDate, { action: 'coverage', actorUserId }),
    };
  })();
}

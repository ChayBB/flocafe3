import type Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import {
  CALENDAR_CATEGORIES,
  type CalendarCategory,
  type CalendarEvent,
  type CalendarMissingDate,
  type CalendarOccurrence,
} from '../../../shared/marketing';
import { storeTimezone } from '../attendance';
import { MarketingError } from './errors';
import { writeMarketingAudit } from './flags';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME_MAX = 80;
const RANGE_MAX_DAYS = 400;
/** Every bundled lunar festival, from Chinese New Year to Loy Krathong, falls inside this window. */
const LUNAR_WINDOW = ['01-21', '11-30'] as const;

function parseDate(value: string): Date {
  return new Date(`${value}T00:00:00Z`);
}

function formatDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function addDays(value: string, days: number): string {
  const date = parseDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return formatDate(date);
}

function isRealDate(value: unknown): value is string {
  return (
    typeof value === 'string' && ISO_DATE.test(value) && formatDate(parseDate(value)) === value
  );
}

/** Today's calendar date in the store timezone, as `YYYY-MM-DD`. */
export function storeToday(db: Database.Database, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: storeTimezone(db),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** The date of the `nth` given weekday (0 = Sunday) in a month, or null when the month has fewer. */
function nthWeekday(year: number, month: number, weekday: number, nth: number): string | null {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  const date = new Date(Date.UTC(year, month - 1, 1 + offset + (nth - 1) * 7));
  return date.getUTCMonth() === month - 1 ? formatDate(date) : null;
}

function fixedDate(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 ? formatDate(date) : null;
}

export function listEvents(db: Database.Database): CalendarEvent[] {
  return db
    .prepare(
      `SELECT id, festival_key, name_th, name_en, rule, month, day, weekday, nth, date,
              duration_days, category, source, active
       FROM marketing_calendar_events
       ORDER BY CASE rule WHEN 'dated' THEN 1 ELSE 0 END, COALESCE(month, 13), COALESCE(day, 0),
                COALESCE(date, ''), name_en`,
    )
    .all() as CalendarEvent[];
}

function getEvent(db: Database.Database, id: string): CalendarEvent {
  const row = listEvents(db).find((event) => event.id === id);
  if (!row) throw new MarketingError('Event not found', 'event_not_found', 404);
  return row;
}

/**
 * Festival occurrences overlapping `from`..`to` (inclusive store-local dates), plus active lunar
 * festivals that have no date entered for a year inside the range.
 */
export function calendarRange(
  db: Database.Database,
  from: string,
  to: string,
): { occurrences: CalendarOccurrence[]; missing: CalendarMissingDate[] } {
  if (!isRealDate(from) || !isRealDate(to) || to < from)
    throw new MarketingError('Pick a valid date range', 'range_invalid');
  if ((parseDate(to).getTime() - parseDate(from).getTime()) / 86_400_000 > RANGE_MAX_DAYS)
    throw new MarketingError('The range is too long', 'range_invalid');
  const events = listEvents(db).filter((event) => event.active);
  const lunar = new Map(
    events.filter((e) => e.rule === 'lunar' && e.festival_key).map((e) => [e.festival_key!, e]),
  );
  const startYear = Number(addDays(from, -31).slice(0, 4));
  const endYear = Number(to.slice(0, 4));
  const occurrences: CalendarOccurrence[] = [];
  const push = (event: CalendarEvent, start: string | null, label = event) => {
    if (!start) return;
    const end = addDays(start, event.duration_days - 1);
    if (end < from || start > to) return;
    occurrences.push({
      eventId: event.id,
      festivalKey: event.festival_key,
      nameTh: label.name_th,
      nameEn: label.name_en,
      category: label.category,
      start,
      end,
    });
  };
  for (const event of events) {
    for (let year = startYear; year <= endYear; year += 1) {
      if (event.rule === 'fixed') push(event, fixedDate(year, event.month!, event.day!));
      else if (event.rule === 'nth_weekday')
        push(event, nthWeekday(year, event.month!, event.weekday!, event.nth!));
    }
    if (event.rule === 'dated') {
      const definition = event.festival_key ? lunar.get(event.festival_key) : undefined;
      if (event.festival_key && !definition) continue;
      push(
        { ...event, duration_days: definition?.duration_days ?? event.duration_days },
        event.date,
        definition ?? event,
      );
    }
  }
  const datedYears = new Set(
    events
      .filter((e) => e.rule === 'dated' && e.festival_key && e.date)
      .map((e) => `${e.festival_key}:${e.date!.slice(0, 4)}`),
  );
  const missing: CalendarMissingDate[] = [];
  for (let year = Number(from.slice(0, 4)); year <= endYear; year += 1) {
    if (to < `${year}-${LUNAR_WINDOW[0]}` || from > `${year}-${LUNAR_WINDOW[1]}`) continue;
    for (const [key, definition] of lunar)
      if (!datedYears.has(`${key}:${year}`))
        missing.push({
          festivalKey: key,
          nameTh: definition.name_th,
          nameEn: definition.name_en,
          year,
        });
  }
  occurrences.sort((a, b) => a.start.localeCompare(b.start) || a.nameEn.localeCompare(b.nameEn));
  return { occurrences, missing };
}

function cleanName(value: unknown, field: string): string {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || [...name].length > NAME_MAX)
    throw new MarketingError(`Enter a ${field} of up to ${NAME_MAX} characters`, 'name_invalid');
  return name;
}

function cleanDuration(value: unknown): number {
  const duration = value === undefined ? 1 : Number(value);
  if (!Number.isInteger(duration) || duration < 1 || duration > 31)
    throw new MarketingError('Duration must be 1 to 31 days', 'duration_invalid');
  return duration;
}

/**
 * Saves an owner event (yearly `fixed` or one-off `dated`). A bundled festival keeps its date rule;
 * only its names, duration and active switch change.
 */
export function saveEvent(
  db: Database.Database,
  params: { id?: string; body: Record<string, unknown>; actorUserId: string | null; at: string },
): CalendarEvent {
  const { body } = params;
  const existing = params.id ? getEvent(db, params.id) : null;
  if (existing?.rule === 'dated' && existing.festival_key)
    throw new MarketingError('Change a lunar date through its festival', 'event_locked', 409);
  const nameTh = cleanName(body.name_th, 'Thai name');
  const nameEn = cleanName(body.name_en ?? body.name_th, 'English name');
  const duration = cleanDuration(body.duration_days ?? existing?.duration_days);
  const active = body.active === undefined ? (existing?.active ?? 1) : body.active ? 1 : 0;
  let id = params.id;
  if (existing?.source === 'bundled') {
    db.prepare(
      `UPDATE marketing_calendar_events SET name_th = ?, name_en = ?, duration_days = ?, active = ?,
         updated_at = ? WHERE id = ?`,
    ).run(nameTh, nameEn, duration, active, params.at, id);
  } else {
    const rule = body.rule === 'dated' ? 'dated' : body.rule === 'fixed' ? 'fixed' : null;
    if (!rule) throw new MarketingError('Pick yearly or one-off', 'rule_invalid');
    const category = CALENDAR_CATEGORIES.includes(body.category as CalendarCategory)
      ? (body.category as CalendarCategory)
      : 'custom';
    let month: number | null = null;
    let day: number | null = null;
    let date: string | null = null;
    if (rule === 'fixed') {
      month = Number(body.month);
      day = Number(body.day);
      if (!Number.isInteger(month) || !Number.isInteger(day) || !fixedDate(2024, month, day))
        throw new MarketingError('Pick a valid day and month', 'date_invalid');
    } else {
      if (!isRealDate(body.date)) throw new MarketingError('Pick a valid date', 'date_invalid');
      date = body.date;
    }
    if (existing) {
      db.prepare(
        `UPDATE marketing_calendar_events SET name_th = ?, name_en = ?, rule = ?, month = ?, day = ?,
           date = ?, duration_days = ?, category = ?, active = ?, updated_at = ? WHERE id = ?`,
      ).run(nameTh, nameEn, rule, month, day, date, duration, category, active, params.at, id);
    } else {
      id = randomUUID();
      db.prepare(
        `INSERT INTO marketing_calendar_events
           (id, festival_key, name_th, name_en, rule, month, day, date, duration_days, category,
            source, active, created_at, updated_at)
         VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, 'owner', ?, ?, ?)`,
      ).run(
        id,
        nameTh,
        nameEn,
        rule,
        month,
        day,
        date,
        duration,
        category,
        active,
        params.at,
        params.at,
      );
    }
  }
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'calendar.save',
    targetType: 'calendar_event',
    targetId: id!,
    details: { source: existing?.source ?? 'owner', active: active === 1 },
    at: params.at,
  });
  return getEvent(db, id!);
}

export function deleteEvent(
  db: Database.Database,
  id: string,
  actorUserId: string | null,
  at: string,
): void {
  const event = getEvent(db, id);
  if (event.source === 'bundled' || event.festival_key)
    throw new MarketingError(
      'A bundled festival can be switched off, not deleted',
      'event_locked',
      409,
    );
  db.prepare('DELETE FROM marketing_calendar_events WHERE id = ?').run(id);
  writeMarketingAudit(db, {
    actorUserId,
    action: 'calendar.delete',
    targetType: 'calendar_event',
    targetId: id,
    details: { name: event.name_en },
    at,
  });
}

/** Sets or clears one year's date for a lunar festival. The date must fall in that year. */
export function setLunarDate(
  db: Database.Database,
  params: {
    festivalKey: unknown;
    year: unknown;
    date: unknown;
    actorUserId: string | null;
    at: string;
  },
): CalendarEvent[] {
  const key = typeof params.festivalKey === 'string' ? params.festivalKey : '';
  const definition = listEvents(db).find((e) => e.rule === 'lunar' && e.festival_key === key);
  if (!definition) throw new MarketingError('Festival not found', 'event_not_found', 404);
  const year = Number(params.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100)
    throw new MarketingError('Pick a valid year', 'date_invalid');
  if (params.date !== null && (!isRealDate(params.date) || !params.date.startsWith(`${year}-`)))
    throw new MarketingError('The date must fall in the chosen year', 'date_invalid');
  db.prepare(
    `DELETE FROM marketing_calendar_events
     WHERE rule = 'dated' AND festival_key = ? AND substr(date, 1, 4) = ?`,
  ).run(key, String(year));
  if (params.date !== null)
    db.prepare(
      `INSERT INTO marketing_calendar_events
         (id, festival_key, name_th, name_en, rule, date, duration_days, category, source, active,
          created_at, updated_at)
       VALUES (?, ?, ?, ?, 'dated', ?, ?, ?, 'owner', 1, ?, ?)`,
    ).run(
      randomUUID(),
      key,
      definition.name_th,
      definition.name_en,
      params.date,
      definition.duration_days,
      definition.category,
      params.at,
      params.at,
    );
  writeMarketingAudit(db, {
    actorUserId: params.actorUserId,
    action: 'calendar.lunar_date',
    targetType: 'calendar_event',
    targetId: definition.id,
    details: { year, date: params.date },
    at: params.at,
  });
  return listEvents(db).filter((e) => e.rule === 'dated' && e.festival_key === key);
}

export function defaultRange(
  db: Database.Database,
  now = new Date(),
): { from: string; to: string } {
  const from = storeToday(db, now);
  return { from, to: addDays(from, 90) };
}

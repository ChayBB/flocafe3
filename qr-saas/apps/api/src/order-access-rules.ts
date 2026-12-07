/**
 * Who may place a guest order right now: one pure rule set for every entry point (the public
 * cloud order API, the local QR gateway, the connector hand-off and POS ingestion).
 *
 * qr-saas builds from its own directory, so `qr-saas/apps/api/src/order-access-rules.ts` is a
 * byte-identical copy; `tests/order-access-rules.test.ts` fails when the two drift.
 */

export type OrderAccessState = 'OPEN' | 'PAUSED' | 'CLOSING' | 'CLOSED' | 'UNKNOWN';
export type ManualOrderAccessState = 'OPEN' | 'PAUSED' | 'CLOSED';

export type OrderAccessCode =
  | 'OUTSIDE_BUSINESS_HOURS'
  | 'STORE_PAUSED'
  | 'STORE_CLOSED'
  | 'STORE_STATUS_UNKNOWN'
  | 'POS_UNAVAILABLE'
  | 'BUSINESS_SESSION_CLOSED'
  | 'TABLE_NOT_OPEN'
  | 'TABLE_SESSION_EXPIRED'
  | 'INVALID_TABLE_SESSION'
  | 'ORDERING_TOKEN_EXPIRED'
  | 'TABLE_ACCESS_NOT_AUTHORIZED'
  | 'ORDER_EXPIRED';

export const ORDER_ACCESS_CODES: readonly OrderAccessCode[] = [
  'OUTSIDE_BUSINESS_HOURS',
  'STORE_PAUSED',
  'STORE_CLOSED',
  'STORE_STATUS_UNKNOWN',
  'POS_UNAVAILABLE',
  'BUSINESS_SESSION_CLOSED',
  'TABLE_NOT_OPEN',
  'TABLE_SESSION_EXPIRED',
  'INVALID_TABLE_SESSION',
  'ORDERING_TOKEN_EXPIRED',
  'TABLE_ACCESS_NOT_AUTHORIZED',
  'ORDER_EXPIRED',
];

/** One day's opening window in store-local `HH:MM`; `closes` at or before `opens` runs past midnight. */
export interface OpeningWindow {
  opens: string;
  closes: string;
}

export interface OrderAccessConfig {
  v: 1;
  manual_state: ManualOrderAccessState;
  hours_enabled: boolean;
  timezone: string;
  /** Monday first; null is a closed day. */
  days: (OpeningWindow | null)[];
  /** Orders stop this many minutes before the window closes. */
  cutoff_minutes: number;
  /** A cloud order not yet in the POS after this long is expired. */
  max_order_age_s: number;
}

export const DEFAULT_ORDER_ACCESS_TIMEZONE = 'Asia/Bangkok';
export const DEFAULT_MAX_ORDER_AGE_S = 600;
export const MAX_CUTOFF_MINUTES = 240;
export const MIN_ORDER_AGE_S = 60;
export const MAX_ORDER_AGE_S = 3600;

export function defaultOrderAccessConfig(timezone?: string | null): OrderAccessConfig {
  return {
    v: 1,
    manual_state: 'OPEN',
    hours_enabled: false,
    timezone: timezone && validTimezone(timezone) ? timezone : DEFAULT_ORDER_ACCESS_TIMEZONE,
    days: [null, null, null, null, null, null, null],
    cutoff_minutes: 0,
    max_order_age_s: DEFAULT_MAX_ORDER_AGE_S,
  };
}

const TIME = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const MINUTES_PER_DAY = 1440;
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function validTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** Minutes after the day's opening during which orders are taken, or null when none are. */
function orderingSpan(day: OpeningWindow, cutoff: number): { open: number; length: number } | null {
  const open = minuteOf(day.opens);
  const length = (minuteOf(day.closes) - open + MINUTES_PER_DAY) % MINUTES_PER_DAY || MINUTES_PER_DAY;
  return length - cutoff > 0 ? { open, length } : null;
}

/** The config when every field is in contract, else null; callers treat null as UNKNOWN. */
export function parseOrderAccessConfig(raw: unknown): OrderAccessConfig | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const cutoff = value.cutoff_minutes;
  const maxAge = value.max_order_age_s;
  if (
    value.v !== 1 ||
    !['OPEN', 'PAUSED', 'CLOSED'].includes(value.manual_state as string) ||
    typeof value.hours_enabled !== 'boolean' ||
    typeof value.timezone !== 'string' ||
    !validTimezone(value.timezone) ||
    !Number.isInteger(cutoff) || (cutoff as number) < 0 || (cutoff as number) > MAX_CUTOFF_MINUTES ||
    !Number.isInteger(maxAge) || (maxAge as number) < MIN_ORDER_AGE_S || (maxAge as number) > MAX_ORDER_AGE_S ||
    !Array.isArray(value.days) || value.days.length !== 7
  ) {
    return null;
  }
  const days: (OpeningWindow | null)[] = [];
  for (const day of value.days) {
    if (day === null) {
      days.push(null);
      continue;
    }
    const window = day as Record<string, unknown>;
    if (
      !window || typeof window !== 'object' ||
      typeof window.opens !== 'string' || !TIME.test(window.opens) ||
      typeof window.closes !== 'string' || !TIME.test(window.closes)
    ) {
      return null;
    }
    const parsed = { opens: window.opens, closes: window.closes };
    if (!orderingSpan(parsed, cutoff as number)) return null;
    days.push(parsed);
  }
  if (value.hours_enabled === true && days.every((day) => day === null)) return null;
  return {
    v: 1,
    manual_state: value.manual_state as ManualOrderAccessState,
    hours_enabled: value.hours_enabled,
    timezone: value.timezone,
    days,
    cutoff_minutes: cutoff as number,
    max_order_age_s: maxAge as number,
  };
}

function localWeekMinute(instant: Date, timezone: string): { day: number; minute: number } | null {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value;
  const day = WEEKDAYS.indexOf(part('weekday') ?? '');
  if (day < 0) return null;
  return { day, minute: Number(part('hour')) * 60 + Number(part('minute')) };
}

/** Where `instant` falls against the weekly hours: inside the ordering span, in the cutoff, or closed. */
export function hoursPhase(config: OrderAccessConfig, instant: Date): 'open' | 'closing' | 'closed' {
  const local = localWeekMinute(instant, config.timezone);
  if (!local) return 'closed';
  let phase: 'open' | 'closing' | 'closed' = 'closed';
  // Today's window, then yesterday's window running past midnight.
  for (const [index, offset] of [[local.day, 0], [(local.day + 6) % 7, MINUTES_PER_DAY]] as const) {
    const day = config.days[index];
    const span = day && orderingSpan(day, config.cutoff_minutes);
    if (!span) continue;
    const into = local.minute + offset - span.open;
    if (into < 0 || into >= span.length) continue;
    if (into < span.length - config.cutoff_minutes) return 'open';
    phase = 'closing';
  }
  return phase;
}

export interface StoreAccessInput {
  /** Raw stored config; null means the store never configured it and orders are open. */
  config: unknown;
  now: Date;
  /** The day close for the current business date is recorded. */
  businessDayClosed: boolean;
}

export interface StoreAccessVerdict {
  state: OrderAccessState;
  code: OrderAccessCode | null;
}

export function evaluateStoreAccess({ config, now, businessDayClosed }: StoreAccessInput): StoreAccessVerdict {
  const parsed = config === null || config === undefined ? defaultOrderAccessConfig() : parseOrderAccessConfig(config);
  if (!parsed) return { state: 'UNKNOWN', code: 'STORE_STATUS_UNKNOWN' };
  if (businessDayClosed) return { state: 'CLOSED', code: 'BUSINESS_SESSION_CLOSED' };
  if (parsed.manual_state === 'CLOSED') return { state: 'CLOSED', code: 'STORE_CLOSED' };
  if (parsed.manual_state === 'PAUSED') return { state: 'PAUSED', code: 'STORE_PAUSED' };
  if (!parsed.hours_enabled) return { state: 'OPEN', code: null };
  const phase = hoursPhase(parsed, now);
  if (phase === 'open') return { state: 'OPEN', code: null };
  return { state: phase === 'closing' ? 'CLOSING' : 'CLOSED', code: 'OUTSIDE_BUSINESS_HOURS' };
}

/** The table side of an order, as each entry point sees it. */
export type TableAccess =
  | 'open'
  | 'not_open'
  | 'session_expired'
  | 'invalid_session'
  | 'token_expired'
  | 'not_authorized';

const TABLE_CODES: Record<Exclude<TableAccess, 'open'>, OrderAccessCode> = {
  not_open: 'TABLE_NOT_OPEN',
  session_expired: 'TABLE_SESSION_EXPIRED',
  invalid_session: 'INVALID_TABLE_SESSION',
  token_expired: 'ORDERING_TOKEN_EXPIRED',
  not_authorized: 'TABLE_ACCESS_NOT_AUTHORIZED',
};

export interface OrderAccessInput {
  store: StoreAccessVerdict;
  /** Cloud only: when the POS last reported in, and how long until it counts as offline. */
  pos?: { lastSeenAt: Date | null; offlineAfterS: number; now: Date };
  table: TableAccess;
  /** Ingestion only: when the guest placed the order. */
  order?: { createdAt: Date; maxAgeS: number; now: Date };
}

export type OrderAccessDecision = { ok: true } | { ok: false; code: OrderAccessCode };

/** The first rule an order breaks, in a fixed order so every entry point answers alike. */
export function validateOrderAccess(input: OrderAccessInput): OrderAccessDecision {
  if (input.pos) {
    const { lastSeenAt, offlineAfterS, now } = input.pos;
    if (!lastSeenAt || now.getTime() - lastSeenAt.getTime() > offlineAfterS * 1000) {
      return { ok: false, code: 'POS_UNAVAILABLE' };
    }
  }
  if (input.store.code) return { ok: false, code: input.store.code };
  if (input.table !== 'open') return { ok: false, code: TABLE_CODES[input.table] };
  if (input.order) {
    const { createdAt, maxAgeS, now } = input.order;
    if (!Number.isFinite(createdAt.getTime()) || now.getTime() - createdAt.getTime() > maxAgeS * 1000) {
      return { ok: false, code: 'ORDER_EXPIRED' };
    }
  }
  return { ok: true };
}

/** HTTP status for a refused order: 503 while the POS is unreachable, 410 for an expired order, else 409. */
export function orderAccessHttpStatus(code: OrderAccessCode): number {
  if (code === 'POS_UNAVAILABLE' || code === 'STORE_STATUS_UNKNOWN') return 503;
  if (code === 'ORDER_EXPIRED') return 410;
  if (code === 'TABLE_ACCESS_NOT_AUTHORIZED' || code === 'INVALID_TABLE_SESSION') return 403;
  return 409;
}

/**
 * Refusals worth a security event, without flooding: one report per key per window carrying how
 * many repeats it folded in, and at most `maxPerHour` reports per code. In-memory and per process.
 */
export function createDenialThrottle(
  options: { windowMs?: number; maxPerHour?: number; maxKeys?: number } = {},
) {
  const windowMs = options.windowMs ?? 300_000;
  const maxPerHour = options.maxPerHour ?? 60;
  const maxKeys = options.maxKeys ?? 1000;
  const keys = new Map<string, { at: number; folded: number }>();
  const hourly = new Map<string, { start: number; count: number }>();
  return (key: string, code: string, now: number): { report: boolean; repeats: number } => {
    const seen = keys.get(key);
    if (seen && now - seen.at < windowMs) {
      seen.folded += 1;
      return { report: false, repeats: 0 };
    }
    let bucket = hourly.get(code);
    if (!bucket || now - bucket.start >= 3_600_000) {
      bucket = { start: now, count: 0 };
      hourly.set(code, bucket);
    }
    keys.delete(key);
    if (bucket.count >= maxPerHour) {
      keys.set(key, { at: now, folded: (seen?.folded ?? 0) + 1 });
      return { report: false, repeats: 0 };
    }
    bucket.count += 1;
    keys.set(key, { at: now, folded: 0 });
    if (keys.size > maxKeys) keys.delete(keys.keys().next().value as string);
    return { report: true, repeats: seen?.folded ?? 0 };
  };
}

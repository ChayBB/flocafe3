import { t } from 'elysia';

const time = t.String({ pattern: '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$' });
const window = t.Object({
  opens: time,
  closes: time,
  orders_open: t.Optional(time),
  orders_close: t.Optional(time),
  cutoff_minutes: t.Optional(t.Integer({ minimum: 0, maximum: 1439 })),
});

export const orderingHoursSchema = t.Object({
  timezone: t.String({ minLength: 1, maxLength: 100 }),
  days: t.Array(t.Union([t.Null(), window]), { minItems: 7, maxItems: 7 }),
});

type Schedule = typeof orderingHoursSchema.static;
const MINUTES_PER_DAY = 1440;
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));

function orderingWindow(day: NonNullable<Schedule['days'][number]>) {
  const open = minute(day.opens);
  const offset = (time: string) => (minute(time) - open + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  const close = offset(day.closes);
  const from = day.orders_open === undefined ? 0 : offset(day.orders_open);
  const until = day.orders_close === undefined ? close : offset(day.orders_close);
  if (close === 0 || from >= close || until > close) return null;
  const end = Math.min(until, close - (day.cutoff_minutes ?? 0));
  return from < end ? { from: open + from, end: open + end } : null;
}

function formatter(timezone: string) {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

export function validOrderingHours(schedule: Schedule): boolean {
  try {
    if (typeof schedule.timezone !== 'string' || !schedule.timezone) return false;
    formatter(schedule.timezone);
    return schedule.days.length === 7 && schedule.days.every((day) => day === null || orderingWindow(day) !== null);
  } catch {
    return false;
  }
}

export function isWithinOrderingHours(schedule: Schedule, instant: Date): boolean {
  if (!validOrderingHours(schedule)) return false;
  const parts = formatter(schedule.timezone).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((entry) => entry.type === type)?.value;
  const day = weekdays.indexOf(part('weekday') ?? '');
  if (day < 0) return false;
  const now = Number(part('hour')) * 60 + Number(part('minute'));
  const contains = (index: number, value: number) => {
    const opening = schedule.days[index];
    const bounds = opening && orderingWindow(opening);
    return bounds !== null && value >= bounds.from && value < bounds.end;
  };
  return contains(day, now) || contains((day + 6) % 7, now + MINUTES_PER_DAY);
}

export function orderingHoursClosed(
  branch: { ordering_hours_enabled?: boolean; ordering_hours?: Schedule | null } | undefined,
  instant: Date,
): boolean {
  return branch?.ordering_hours_enabled === true &&
    (!branch.ordering_hours || !isWithinOrderingHours(branch.ordering_hours, instant));
}

import { describe, expect, test } from 'bun:test';
import { isWithinOrderingHours, validOrderingHours } from './ordering-hours';

const overnight = {
  timezone: 'Asia/Bangkok',
  days: [{
    opens: '16:00', closes: '04:00', orders_open: '16:30', cutoff_minutes: 30,
  }, null, null, null, null, null, null],
};

describe('branch ordering hours', () => {
  test('uses branch-local time, including after midnight and the exclusive cutoff', () => {
    const accepts = (time: string) => isWithinOrderingHours(overnight, new Date(time));
    expect(accepts('2026-12-07T09:29:59Z')).toBe(false);
    expect(accepts('2026-12-07T09:30:00Z')).toBe(true);
    expect(accepts('2026-12-07T20:29:59Z')).toBe(true);
    expect(accepts('2026-12-07T20:30:00Z')).toBe(false);
    expect(accepts('2026-12-08T09:30:00Z')).toBe(false);
  });

  test('honours an explicit earlier stop and rejects inconsistent schedules', () => {
    const earlier = { ...overnight, days: [{ ...overnight.days[0]!, orders_close: '02:00' }, ...overnight.days.slice(1)] };
    expect(isWithinOrderingHours(earlier, new Date('2026-12-07T19:00:00Z'))).toBe(false);
    expect(validOrderingHours({ ...overnight, timezone: 'not/a-zone' })).toBe(false);
    expect(validOrderingHours({ ...overnight, days: [{ opens: '16:00', closes: '04:00', orders_close: '12:00' }, ...overnight.days.slice(1)] })).toBe(false);
  });
});

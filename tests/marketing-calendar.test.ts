/**
 * Marketing festival calendar: bundled festivals resolve per year (fixed dates, Children's Day as
 * the second Saturday of January, Songkran over three days), lunar festivals ship without dates and
 * show as missing until the owner enters them, owner events can be added and removed, bundled ones
 * only switched off, and the module stays absent while its flag is off.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/marketing-calendar.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-marketing-calendar-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { marketingRoutes } = require('../main/routes/marketing');
const { storeToday } = require('../main/services/marketing/calendar');

function seedCashier(db: any): Record<string, string> {
  const jwt = require('jsonwebtoken');
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT OR IGNORE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('cashier-cal', 'Cashier', 'cashier-cal@test.local', 'x', 'cashier', 1, ?, ?)`,
  ).run(now(), now());
  const token = jwt.sign(
    { userId: 'cashier-cal', email: 'cashier-cal@test.local', role: 'cashier' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  return { Authorization: `Bearer ${token}` };
}

async function main() {
  console.log('Marketing festival calendar');
  console.log('='.repeat(60));

  const db = initTestDb();
  const { authHeader: owner } = seedOwnerUser(db);
  const { authHeader: manager } = seedManagerUser(db);
  const cashier = seedCashier(db);
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value) VALUES ('timezone', 'Asia/Bangkok')",
  ).run();
  assertEqualOrThrow(
    storeToday(db, new Date('2026-12-31T18:00:00Z')),
    '2027-01-01',
    'today follows the store timezone',
  );

  const app = createApp({ '/api/marketing': marketingRoutes });
  const { baseUrl, server } = await startServer(app);
  const call = (urlPath: string, headers: Record<string, string>, method = 'GET', body?: unknown) =>
    api(baseUrl, `/api/marketing${urlPath}`, { method, headers, body });
  try {
    let res = await call('/calendar', owner);
    assertEqualOrThrow(res.status, 404, 'the calendar is absent while flags are off');
    await call('/flags', owner, 'PUT', { center: true, calendar: true });
    res = await call('/calendar', manager);
    assertEqualOrThrow(res.status, 200, 'calendar opens with center and calendar on');
    assertOrThrow(/^\d{4}-\d{2}-\d{2}$/.test(res.data.today), 'today is a store-local date');
    res = await call('/calendar', cashier);
    assertEqualOrThrow(res.status, 403, 'a cashier cannot view the calendar by default');

    res = await call('/calendar?from=2027-01-01&to=2027-12-31', manager);
    const occurrences = res.data.occurrences;
    const find = (key: string) => occurrences.find((o: any) => o.festivalKey === key);
    assertEqualOrThrow(find('new_year')?.start, '2027-01-01', 'New Year is fixed');
    assertEqualOrThrow(
      find('childrens_day')?.start,
      '2027-01-09',
      "Children's Day is the 2nd Saturday",
    );
    assertEqualOrThrow(find('songkran')?.end, '2027-04-15', 'Songkran runs three days');
    assertEqualOrThrow(find('mothers_day')?.nameTh, 'วันแม่แห่งชาติ', 'Thai names are bundled');
    assertOrThrow(!find('makha_bucha'), 'no lunar date is guessed');
    const missingKeys = res.data.missing.map((m: any) => m.festivalKey).sort();
    assertEqualOrThrow(
      missingKeys.join(','),
      'asahna_bucha,chinese_new_year,khao_phansa,loy_krathong,makha_bucha,ok_phansa,visakha_bucha',
      'every lunar festival is reported missing for 2027',
    );

    res = await call('/calendar?from=2026-12-01&to=2027-01-15', manager);
    assertOrThrow(
      res.data.missing.every((m: any) => m.year === 2027),
      'a year whose lunar window is over is not reported',
    );
    assertOrThrow(
      res.data.occurrences.some(
        (o: any) => o.festivalKey === 'new_years_eve' && o.start === '2026-12-31',
      ),
      'a range crossing the year includes both years',
    );

    res = await call('/calendar?from=2027-01-01&to=2029-01-01', manager);
    assertEqualOrThrow(res.data.code, 'range_invalid', 'a range over 400 days is refused');
    res = await call('/calendar?from=2027-02-30&to=2027-03-01', manager);
    assertEqualOrThrow(res.data.code, 'range_invalid', 'an impossible date is refused');

    // Lunar dates are entered per year.
    res = await call('/calendar/lunar-dates', manager, 'PUT', {
      festival_key: 'makha_bucha',
      year: 2027,
      date: '2026-02-20',
    });
    assertEqualOrThrow(res.data.code, 'date_invalid', 'the date must fall in the chosen year');
    res = await call('/calendar/lunar-dates', cashier, 'PUT', {
      festival_key: 'makha_bucha',
      year: 2027,
      date: '2027-02-20',
    });
    assertEqualOrThrow(res.status, 403, 'a cashier cannot enter festival dates');
    res = await call('/calendar/lunar-dates', manager, 'PUT', {
      festival_key: 'makha_bucha',
      year: 2027,
      date: '2027-02-20',
    });
    assertEqualOrThrow(res.status, 200, 'a manager enters a lunar date');
    res = await call('/calendar/lunar-dates', manager, 'PUT', {
      festival_key: 'makha_bucha',
      year: 2027,
      date: '2027-02-21',
    });
    assertEqualOrThrow(res.data.length, 1, 'entering the year again replaces the date');
    res = await call('/calendar?from=2027-01-01&to=2027-12-31', manager);
    assertEqualOrThrow(
      res.data.occurrences.find((o: any) => o.festivalKey === 'makha_bucha')?.start,
      '2027-02-21',
      'the entered date appears',
    );
    assertOrThrow(
      !res.data.missing.some((m: any) => m.festivalKey === 'makha_bucha'),
      'the festival is no longer missing for that year',
    );

    // Bundled festivals switch off but are never deleted.
    res = await call('/calendar/events', manager);
    const halloween = res.data.find((e: any) => e.festival_key === 'halloween');
    res = await call(`/calendar/events/${halloween.id}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.code, 'event_locked', 'a bundled festival cannot be deleted');
    res = await call(`/calendar/events/${halloween.id}`, manager, 'PUT', {
      name_th: halloween.name_th,
      name_en: halloween.name_en,
      active: false,
      month: 1,
      day: 1,
    });
    assertEqualOrThrow(res.data.active, 0, 'a bundled festival can be switched off');
    assertEqualOrThrow(res.data.month, 10, 'its date rule is kept');
    res = await call('/calendar?from=2027-10-01&to=2027-11-30', manager);
    assertOrThrow(
      !res.data.occurrences.some((o: any) => o.festivalKey === 'halloween'),
      'a switched-off festival is hidden',
    );

    // Owner events.
    res = await call('/calendar/events', manager, 'POST', {
      name_th: 'วันเกิดร้าน',
      name_en: 'Shop anniversary',
      rule: 'fixed',
      month: 2,
      day: 30,
    });
    assertEqualOrThrow(res.data.code, 'date_invalid', 'an impossible yearly date is refused');
    res = await call('/calendar/events', manager, 'POST', {
      name_th: 'วันเกิดร้าน',
      name_en: 'Shop anniversary',
      rule: 'fixed',
      month: 3,
      day: 15,
      duration_days: 2,
    });
    assertEqualOrThrow(res.status, 200, 'a yearly owner event is saved');
    const anniversary = res.data.id;
    res = await call('/calendar/events', manager, 'POST', {
      name_th: 'งานดนตรี',
      rule: 'dated',
      date: '2027-06-05',
    });
    assertEqualOrThrow(res.data.name_en, 'งานดนตรี', 'the English name falls back to the Thai one');
    res = await call('/calendar?from=2027-03-01&to=2027-06-30', manager);
    const shop = res.data.occurrences.find((o: any) => o.eventId === anniversary);
    assertEqualOrThrow(shop?.end, '2027-03-16', 'the owner event spans its duration');
    assertOrThrow(
      res.data.occurrences.some((o: any) => o.nameTh === 'งานดนตรี' && o.start === '2027-06-05'),
      'a one-off event appears on its date',
    );
    res = await call(`/calendar/events/${anniversary}`, manager, 'DELETE');
    assertEqualOrThrow(res.data.ok, true, 'an owner event can be deleted');

    const actions = db
      .prepare('SELECT action FROM marketing_audit_log')
      .all()
      .map((row: any) => row.action);
    for (const action of ['calendar.save', 'calendar.delete', 'calendar.lunar_date'])
      assertOrThrow(actions.includes(action), `audit records ${action}`);
  } finally {
    server.close();
  }
  closeDatabase();
  console.log('\nAll marketing calendar checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

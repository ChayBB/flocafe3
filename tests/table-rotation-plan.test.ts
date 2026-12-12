/**
 * Custom rotation plan: zones as fixed table groups, a three-member daily cycle from a start date,
 * nearest-zone backups, standby staff outside the cycle, and manager-confirmed cover for absences.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/table-rotation-plan.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-table-rotation-plan-'));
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
  seedCategory,
  seedProduct,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { tableRoutes } = require('../main/routes/tables');
const { orderRoutes } = require('../main/routes/orders');
const rotation = require('../main/services/table-owner-rotation');
const plans = require('../main/services/table-rotation-plan');
const { currentBusinessDate } = require('../main/services/attendance');
const { planCorrection, applyCorrection } = require('../scripts/table-rotation-correction');

const AM = 'd0e7d2b2-75ab-4249-b1e2-8ecd6b987d04';
const PIPO = '5359a47c-8c4c-4f78-b46c-f13a882d680e';
const PIPO_OLD = 'e101da0a-9413-49d9-97ac-156371c286f9';
const NAM = '3cf3cf7d-0d93-41fd-b119-a67ceef79b53';
const KAE = '2a1d701b-322c-4120-a143-8c903ec7a865';
const NAMES: Record<string, string> = { [AM]: 'แอม', [PIPO]: 'ปีโป้', [NAM]: 'น้ำ', [KAE]: 'เก๋6907' };

const ZONE_A = ['1', '2', '3', '8', '9', '10', '15', '16', '17'];
const ZONE_B = ['4', '5', '6', '7', '11', '12', '13', '14', '18'];
const ZONE_C = [
  ...Array.from({ length: 12 }, (_, i) => String(19 + i)),
  ...Array.from({ length: 9 }, (_, i) => `B${i + 1}`),
];
const UNICODE_FLOOR = 'ฺB1';
const tid = (number: string) => `tbl-${number}`;

const START = '2026-12-12';
const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

// Day 1 A/B/C = แอม/ปีโป้/น้ำ, then everyone moves one zone on.
const CYCLE = [
  { A: AM, B: PIPO, C: NAM },
  { A: NAM, B: AM, C: PIPO },
  { A: PIPO, B: NAM, C: AM },
];
const BACKUP_ZONES: Record<string, [string, string]> = {
  A: ['B', 'C'],
  B: ['A', 'C'],
  C: ['B', 'A'],
};

function addUser(db: any, id: string, name: string, role = 'server', active = 1) {
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, ?, ?, ?)`,
  ).run(id, name, `${id.slice(0, 8)}@test.local`, role, active, now(), now());
}

function addTable(db: any, number: string, floor: string) {
  db.prepare(
    `INSERT INTO tables (id, number, capacity, status, is_active, floor)
     VALUES (?, ?, 4, 'available', 1, ?)`,
  ).run(tid(number), number, floor);
}

function holders(db: any): Map<string, { owner: string | null; b1: string | null; b2: string[] }> {
  const map = rotation.tableHolders(db);
  const out = new Map();
  for (const [id, entry] of map) {
    out.set(id, {
      owner: entry.owners[0] ?? null,
      b1: entry.backups[0] ?? null,
      b2: entry.backups.slice(1),
    });
  }
  return out;
}

function expectDay(db: any, date: string, label: string) {
  const day = (plans.daysBetween ?? rotation.daysBetween)(START, date);
  const cycle = CYCLE[((day % 3) + 3) % 3];
  const map = holders(db);
  for (const [zone, numbers] of [
    ['A', ZONE_A],
    ['B', ZONE_B],
    ['C', ZONE_C],
  ] as const) {
    const owner = (cycle as any)[zone];
    const [z1, z2] = BACKUP_ZONES[zone];
    for (const number of numbers) {
      const entry = map.get(tid(number));
      assertEqualOrThrow(entry?.owner, owner, `${label}: table ${number} owner is ${NAMES[owner]}`);
      assertEqualOrThrow(entry?.b1, (cycle as any)[z1], `${label}: table ${number} backup1`);
      assertEqualOrThrow(
        JSON.stringify(entry?.b2),
        JSON.stringify([(cycle as any)[z2]]),
        `${label}: table ${number} backup2`,
      );
    }
  }
}

function planBody(overrides: Record<string, unknown> = {}) {
  return {
    enabled: true,
    start_business_date: START,
    zones: [
      { key: 'A', name: 'Zone A', table_ids: ZONE_A.map(tid) },
      { key: 'B', name: 'Zone B', table_ids: ZONE_B.map(tid) },
      { key: 'C', name: 'Zone C', table_ids: ZONE_C.map(tid) },
    ],
    members: [AM, PIPO, NAM],
    standby: [KAE],
    ...overrides,
  };
}

function setAttendance(db: any, date: string, absent: string[]) {
  rotation.saveTableStaffRoster(
    db,
    {
      presentIds: new Set([AM, PIPO, NAM, KAE].filter((id) => !absent.includes(id))),
      tableCount: null,
    },
    'test-manager',
    date,
  );
}

function tokenFor(userId: string, role: string) {
  const { getJWTSecret } = require('../main/routes/auth');
  return {
    Authorization: `Bearer ${require('jsonwebtoken').sign(
      { userId, email: `${userId.slice(0, 8)}@test.local`, role },
      getJWTSecret(),
      { expiresIn: '1h' },
    )}`,
  };
}

async function main() {
  console.log('Table rotation plan');
  console.log('='.repeat(60));
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const ownerAuth = () => tokenFor(owner.userId, 'owner');
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('timezone', 'Asia/Bangkok', ?), ('business_day_start_time', '05:00', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(now(), now());
  addUser(db, AM, 'แอม');
  addUser(db, PIPO, 'ปีโป้');
  addUser(db, PIPO_OLD, 'ปีโป้', 'server', 0);
  addUser(db, NAM, 'น้ำ');
  addUser(db, KAE, 'เก๋6907');
  for (const n of ['1', '2', '3', '8', '9', '10', '15', '16', '17']) addTable(db, n, 'A');
  for (const n of ZONE_B) addTable(db, n, 'B');
  for (const n of ZONE_C.slice(0, 12)) addTable(db, n, 'C');
  for (const n of ZONE_C.slice(12)) addTable(db, n, UNICODE_FLOOR);
  seedCategory(db, 'cat', 'Menu');
  seedProduct(db, 'prod', 'cat', 'Rice soup', 60);

  const app = createApp({ '/api/tables': tableRoutes, '/api/orders': orderRoutes });
  const { baseUrl, server } = await startServer(app);
  const realFetch = globalThis.fetch;

  try {
    // ── Legacy shops: without a plan the standard algorithm runs exactly as before ──
    rotation.updateTableOwnerAssignmentSettings(
      db,
      { mode: 'rotate_daily', shuffle_days: 7 },
      owner.userId,
    );
    const legacyBefore = JSON.stringify([...holders(db)]);
    assertOrThrow(
      [...holders(db).values()].some((entry) => entry.owner === KAE),
      'legacy: the standard rotation counts every active server, standby included',
    );
    assertEqualOrThrow(plans.readRotationPlan(db), null, 'legacy: no plan is stored');
    assertEqualOrThrow(
      rotation.readTableStaffRoster(db).rotation,
      null,
      'legacy: roster has no plan',
    );
    const disabled = plans.validateRotationPlanInput(db, planBody({ enabled: false }));
    assertOrThrow(disabled.ok, 'a disabled plan validates');
    plans.saveRotationPlan(db, disabled.plan, owner.userId);
    rotation.reassignAfterRezone(db, owner.userId);
    assertEqualOrThrow(
      JSON.stringify([...holders(db)]),
      legacyBefore,
      'legacy: a saved but disabled plan leaves the standard assignment untouched',
    );
    const legacyList = await api(baseUrl, '/api/tables', { headers: ownerAuth() });
    assertEqualOrThrow(legacyList.data.rotation_plan_active, false, 'legacy: plan flag is off');

    // ── T28 / validation: mismatched staff or tables are refused ──
    const bad = [
      [
        planBody({ members: [AM, PIPO_OLD, NAM] }),
        'ROSTER_STAFF_UNKNOWN',
        'inactive duplicate ปีโป้',
      ],
      [
        planBody({ members: [AM, PIPO] }),
        'PLAN_ZONE_MEMBER_MISMATCH',
        'two members for three zones',
      ],
      [
        planBody({ members: [AM, PIPO, NAM, KAE], standby: [] }),
        'PLAN_ZONE_MEMBER_MISMATCH',
        'standby as a fourth member',
      ],
      [planBody({ standby: [AM] }), 'PLAN_STAFF_DUPLICATE', 'member listed as standby too'],
      [
        planBody({ start_business_date: null }),
        'PLAN_NO_START_DATE',
        'enabled plan without a start date',
      ],
      [
        planBody({ start_business_date: '2026-02-30' }),
        'PLAN_START_DATE_INVALID',
        'impossible start date',
      ],
    ] as const;
    for (const [body, code, label] of bad) {
      const res = await api(baseUrl, '/api/tables/rotation-plan', {
        method: 'PUT',
        headers: ownerAuth(),
        body,
      });
      assertEqualOrThrow(res.status, 400, `T28: ${label} is refused`);
      assertEqualOrThrow(res.data.code, code, `T28: ${label} reports ${code}`);
    }
    const dupTable = planBody();
    (dupTable.zones as any)[1].table_ids.push(tid('1'));
    assertEqualOrThrow(
      (
        await api(baseUrl, '/api/tables/rotation-plan', {
          method: 'PUT',
          headers: ownerAuth(),
          body: dupTable,
        })
      ).data.code,
      'PLAN_TABLE_DUPLICATE',
      'T05: a table in two zones is refused',
    );
    const ghost = planBody();
    (ghost.zones as any)[0].table_ids.push('tbl-ghost');
    assertEqualOrThrow(
      (
        await api(baseUrl, '/api/tables/rotation-plan', {
          method: 'PUT',
          headers: ownerAuth(),
          body: ghost,
        })
      ).data.code,
      'TABLE_NOT_FOUND',
      'T28: an unknown table is refused',
    );
    const cashier = tokenFor('cashier-x', 'cashier');
    addUser(db, 'cashier-x', 'Cashier', 'cashier');
    assertEqualOrThrow(
      (
        await api(baseUrl, '/api/tables/rotation-plan', {
          method: 'PUT',
          headers: cashier,
          body: planBody(),
        })
      ).status,
      403,
      'only table managers can save the plan',
    );

    // ── Enable the plan on its first business day ──
    const realNow = Date.now;
    const at = (iso: string) => {
      Date.now = () => Date.parse(iso);
    };
    at('2026-12-12T10:00:00+07:00');
    assertEqualOrThrow(currentBusinessDate(db), START, 'clock sits on the start business date');
    const saved = await api(baseUrl, '/api/tables/rotation-plan', {
      method: 'PUT',
      headers: ownerAuth(),
      body: planBody(),
    });
    assertEqualOrThrow(
      saved.status,
      200,
      `plan saves (${JSON.stringify(saved.data).slice(0, 160)})`,
    );
    assertOrThrow(saved.data.rotation?.governs, 'the plan governs once enabled');
    assertEqualOrThrow(saved.data.rotation.issues.length, 0, 'no issues with the shop data');

    const status = plans.rotationStatus(db, START, 30);
    const zone = (key: string) => status.plan.zones.find((z: any) => z.key === key);
    assertEqualOrThrow(
      zone('A').table_ids.join(','),
      ZONE_A.map(tid).join(','),
      'T01: zone A has its 9 tables',
    );
    assertEqualOrThrow(
      zone('B').table_ids.join(','),
      ZONE_B.map(tid).join(','),
      'T02: zone B has its 9 tables',
    );
    assertEqualOrThrow(zone('C').table_ids.length, 21, 'T03: zone C has 21 tables');
    assertEqualOrThrow(
      zone('C').table_ids.join(','),
      ZONE_C.map(tid).join(','),
      'T03: zone C tables match',
    );
    const all = status.plan.zones.flatMap((z: any) => z.table_ids);
    assertEqualOrThrow(all.length, 39, 'T04: 39 tables in the plan');
    assertEqualOrThrow(new Set(all).size, 39, 'T05: no table in two zones');
    const active = db
      .prepare('SELECT id FROM tables WHERE is_active = 1')
      .all()
      .map((r: any) => r.id);
    assertOrThrow(
      active.every((id: string) => all.includes(id)),
      'T06: no active table left out',
    );
    assertOrThrow(
      new Set(
        db
          .prepare('SELECT floor FROM tables WHERE id IN (?, ?)')
          .all(tid('19'), tid('B1'))
          .map((r: any) => r.floor),
      ).size === 2,
      'zone C spans two floors',
    );

    expectDay(db, START, 'T07 day 1');
    assertEqualOrThrow(status.today.day_number, 1, 'T07: the start date is day 1');

    // ── T13 / T14: restarts, sign-ins and refreshes never rotate again the same day ──
    const auditCount = () =>
      (db.prepare('SELECT COUNT(*) n FROM table_owner_audit').get() as any).n;
    const before = auditCount();
    const again = rotation.runTableOwnerAssignmentIfDue(db, { businessDate: START });
    assertEqualOrThrow(again.ran, false, 'T13: a second check on the same day does nothing');
    rotation.startTableOwnerRotation(3_600_000);
    rotation.stopTableOwnerRotation();
    await api(baseUrl, '/api/tables/staff-roster', { headers: ownerAuth() });
    await api(baseUrl, '/api/tables', { headers: tokenFor(AM, 'server') });
    assertEqualOrThrow(auditCount(), before, 'T13/T14: restart, sign-in and refresh write nothing');
    expectDay(db, START, 'T14 after refresh');

    // ── T15: after midnight the store is still on the same business day ──
    at('2026-12-13T00:30:00+07:00');
    assertEqualOrThrow(
      currentBusinessDate(db),
      START,
      'T15: 00:30 belongs to the previous business day',
    );
    assertEqualOrThrow(
      rotation.runTableOwnerAssignmentIfDue(db).ran,
      false,
      'T15: no rotation at midnight',
    );
    expectDay(db, START, 'T15 after midnight');

    // ── T16 / T08: a new business day at 05:00 moves everyone one zone on ──
    at('2026-12-13T05:01:00+07:00');
    const day2 = shift(START, 1);
    assertEqualOrThrow(currentBusinessDate(db), day2, 'T16: 05:01 starts the next business day');
    assertEqualOrThrow(
      rotation.runTableOwnerAssignmentIfDue(db).ran,
      true,
      'T16: the new day rotates once',
    );
    expectDay(db, day2, 'T08 day 2');
    assertEqualOrThrow(rotation.runTableOwnerAssignmentIfDue(db).ran, false, 'T16: and only once');

    const day3 = shift(START, 2);
    rotation.runTableOwnerAssignmentIfDue(db, { businessDate: day3 });
    expectDay(db, day3, 'T09 day 3');
    const day4 = shift(START, 3);
    rotation.runTableOwnerAssignmentIfDue(db, { businessDate: day4 });
    expectDay(db, day4, 'T10 day 4 equals day 1');
    assertEqualOrThrow(
      plans.rotationDayIndex(status.plan, day4),
      0,
      'T10: day 4 is day 1 of the cycle',
    );

    // ── Standby never stretches the cycle ──
    assertEqualOrThrow(
      plans
        .rotationPreview(status.plan, START, 12)
        .map((d: any) => d.day_number)
        .join(''),
      '123123123123',
      'standby staff keep the cycle at three days',
    );
    assertOrThrow(
      ![...holders(db).values()].some((e) => e.owner === KAE || e.b1 === KAE || e.b2.includes(KAE)),
      'standby holds no zone or backup on a normal day',
    );

    // ── T12 / T19: every staff member, standby included, sees all 39 tables and can order on any ──
    for (const id of [AM, PIPO, NAM, KAE]) {
      const list = await api(baseUrl, '/api/tables', { headers: tokenFor(id, 'server') });
      assertEqualOrThrow(list.data.tables.length, 39, `T12: ${NAMES[id]} sees 39 tables`);
      assertEqualOrThrow(list.data.rotation_plan_active, true, 'the table list flags the plan');
    }
    // Day 4 is day 1: แอม owns zone A.
    const kaeOrder = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: tokenFor(KAE, 'server'),
      body: { type: 'dine_in', table_id: tid('1'), items: [{ product_id: 'prod', quantity: 1 }] },
    });
    assertEqualOrThrow(
      kaeOrder.status,
      201,
      `T19: standby takes an order on zone A (${JSON.stringify(kaeOrder.data).slice(0, 120)})`,
    );
    const kaeOrderId = kaeOrder.data.order.id;
    const orderRow = () => db.prepare('SELECT * FROM orders WHERE id = ?').get(kaeOrderId) as any;
    assertEqualOrThrow(
      orderRow().user_id,
      KAE,
      'T19: the order is attributed to the standby who took it',
    );
    assertEqualOrThrow(
      orderRow().table_owner_user_id,
      AM,
      'T20: the zone owner stays the table owner',
    );
    assertEqualOrThrow(
      holders(db).get(tid('1'))?.owner,
      AM,
      'T20: helping does not move the table',
    );
    const orderBefore = JSON.stringify(orderRow());
    const itemsBefore = JSON.stringify(
      db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(kaeOrderId),
    );

    // ── T17: an absence keeps the plan, flags the zone, and suggests standby first ──
    setAttendance(db, day4, [AM]);
    let today = plans.rotationDay(db, plans.readRotationPlan(db), day4);
    const zoneA = today.zones.find((z: any) => z.key === 'A');
    assertEqualOrThrow(zoneA.status, 'uncovered', 'T17: the absent owner leaves zone A uncovered');
    assertEqualOrThrow(zoneA.planned_owner, AM, 'T17: planned owner is still แอม');
    assertEqualOrThrow(
      zoneA.effective_owner,
      null,
      'T17: no effective owner until a manager confirms',
    );
    assertEqualOrThrow(zoneA.suggestions[0], KAE, 'T17: present standby is suggested first');
    assertEqualOrThrow(
      today.zones.filter((z: any) => z.status === 'ok').length,
      2,
      'absence does not reassign the whole shop: zones B and C are untouched',
    );
    for (const [numbers, id] of [
      [ZONE_A, AM],
      [ZONE_B, PIPO],
      [ZONE_C, NAM],
    ] as const) {
      for (const n of numbers)
        assertEqualOrThrow(
          holders(db).get(tid(n))?.owner,
          id,
          `absence keeps planned primary on table ${n}`,
        );
    }
    assertEqualOrThrow(
      holders(db).get(tid('4'))?.b1,
      NAM,
      'an absent member is skipped as backup; the next zone steps up',
    );
    assertEqualOrThrow(holders(db).get(tid('4'))?.b2.length, 0, 'no absent backup2 is listed');
    const zoneB = today.zones.find((z: any) => z.key === 'B');
    assertEqualOrThrow(
      JSON.stringify([zoneB.planned_backup1, zoneB.planned_backup2]),
      JSON.stringify([AM, NAM]),
      'planned backup priority for zone B stays แอม then น้ำ while แอม is absent',
    );
    assertEqualOrThrow(
      JSON.stringify([zoneB.backup1, zoneB.backup2]),
      JSON.stringify([NAM, null]),
      'effective backup priority skips absent แอม: น้ำ steps up to backup 1',
    );
    const zoneCToday = today.zones.find((z: any) => z.key === 'C');
    assertEqualOrThrow(
      JSON.stringify([zoneCToday.planned_backup1, zoneCToday.backup1]),
      JSON.stringify([PIPO, PIPO]),
      'a zone whose planned backups are present keeps them unchanged',
    );
    const savedPlan = db
      .prepare("SELECT value FROM settings WHERE key = 'table_rotation_plan'")
      .get().value;
    plans.applyRotationPlan(db, day4, { action: 'rotation_plan_apply', actorUserId: null });
    assertEqualOrThrow(
      db.prepare("SELECT value FROM settings WHERE key = 'table_rotation_plan'").get().value,
      savedPlan,
      'a step-up never rewrites the saved plan',
    );
    assertEqualOrThrow(
      plans.rotationPreview(plans.readRotationPlan(db), day4, 1)[0].zones[1].backup1,
      AM,
      'the planned preview still names แอม as zone B backup 1',
    );

    // ── Cover: standby takes zone A today only ──
    const cover = (body: unknown, headers = ownerAuth()) =>
      api(baseUrl, '/api/tables/rotation-coverage', { method: 'PUT', headers, body });
    at('2026-12-15T10:00:00+07:00');
    assertEqualOrThrow(currentBusinessDate(db), day4, 'clock moves to day 4');
    assertEqualOrThrow(
      (await cover({ zone_key: 'B', user_id: KAE })).data.code,
      'ZONE_OWNER_PRESENT',
      'cover only replaces an absent owner',
    );
    assertEqualOrThrow(
      (await cover({ zone_key: 'A', user_id: AM })).data.code,
      'COVER_STAFF_ABSENT',
      'an absent person cannot cover',
    );
    assertEqualOrThrow(
      (await cover({ zone_key: 'A', user_id: PIPO_OLD })).data.code,
      'ROSTER_STAFF_UNKNOWN',
      'the inactive duplicate cannot cover',
    );
    assertEqualOrThrow(
      (await cover({ zone_key: 'A', user_id: KAE }, tokenFor(AM, 'server'))).status,
      403,
      'servers cannot confirm cover',
    );
    const covered = await cover({ zone_key: 'A', user_id: KAE, reason: 'แอม ลา' });
    assertEqualOrThrow(
      covered.status,
      200,
      `manager confirms cover (${JSON.stringify(covered.data).slice(0, 120)})`,
    );
    today = plans.rotationDay(db, plans.readRotationPlan(db), day4);
    assertEqualOrThrow(
      today.zones[0].effective_owner,
      KAE,
      'standby is the effective owner of zone A',
    );
    assertEqualOrThrow(today.zones[0].planned_owner, AM, 'planned owner stays แอม');
    for (const n of ZONE_A)
      assertEqualOrThrow(
        holders(db).get(tid(n))?.owner,
        KAE,
        `zone A table ${n} goes to the standby`,
      );
    assertEqualOrThrow(
      holders(db).get(tid('4'))?.b1,
      KAE,
      'the covering standby backs up zone B in place of แอม',
    );
    const coverAudit = db
      .prepare(
        "SELECT * FROM table_owner_audit WHERE action = 'coverage_assigned' ORDER BY id DESC",
      )
      .get() as any;
    assertEqualOrThrow(coverAudit.next_user_id, KAE, 'cover is audited');
    assertEqualOrThrow(
      coverAudit.actor_user_id,
      owner.userId,
      'cover records the confirming manager',
    );
    assertOrThrow(String(coverAudit.details_json).includes('แอม ลา'), 'cover records the reason');
    assertEqualOrThrow(
      JSON.stringify(orderRow()),
      orderBefore,
      'T21: the open order keeps its owner and totals',
    );
    assertEqualOrThrow(
      JSON.stringify(
        db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(kaeOrderId),
      ),
      itemsBefore,
      'T21/T26: order items and kitchen state are unchanged by cover',
    );

    // ── Two absences on the same day, standby busy ──
    setAttendance(db, day4, [AM, NAM]);
    today = plans.rotationDay(db, plans.readRotationPlan(db), day4);
    const zoneC = today.zones.find((z: any) => z.key === 'C');
    assertEqualOrThrow(
      today.zones[0].effective_owner,
      KAE,
      'cover for zone A survives the roster save',
    );
    assertEqualOrThrow(zoneC.status, 'uncovered', 'second absence flags zone C');
    assertEqualOrThrow(
      zoneC.suggestions.join(','),
      [KAE, PIPO].join(','),
      'with everyone busy, standby is still offered first, then the remaining member',
    );
    assertEqualOrThrow(
      (await cover({ zone_key: 'C', user_id: PIPO, reason: 'น้ำ ลา' })).status,
      200,
      'ปีโป้ covers zone C as well',
    );
    for (const n of ZONE_C)
      assertEqualOrThrow(holders(db).get(tid(n))?.owner, PIPO, `zone C table ${n} covered`);
    for (const n of ZONE_B)
      assertEqualOrThrow(holders(db).get(tid(n))?.owner, PIPO, `zone B table ${n} stays with ปีโป้`);

    // ── Standby absent: other present staff are suggested ──
    setAttendance(db, day4, [AM, KAE]);
    today = plans.rotationDay(db, plans.readRotationPlan(db), day4);
    assertEqualOrThrow(today.zones[0].status, 'uncovered', 'absent standby cannot keep the cover');
    assertOrThrow(!today.zones[0].suggestions.includes(KAE), 'absent standby is not suggested');
    assertEqualOrThrow(
      today.zones[0].suggestions.slice().sort().join(','),
      [NAM, PIPO].sort().join(','),
      'other present staff are suggested when standby is out',
    );
    assertEqualOrThrow(
      (await cover({ zone_key: 'A', user_id: NAM, reason: 'standby ลา' })).status,
      200,
      'a member can cover',
    );
    for (const n of ZONE_A)
      assertEqualOrThrow(holders(db).get(tid(n))?.owner, NAM, `zone A table ${n} with น้ำ`);

    // ── T18: cover ends with the business day; the permanent cycle continues ──
    const day5 = shift(START, 4);
    assertEqualOrThrow(
      rotation.runTableOwnerAssignmentIfDue(db, { businessDate: day5 }).ran,
      true,
      'day 5 rotates',
    );
    expectDay(db, day5, 'T18 day 5 ignores yesterday’s cover');
    assertEqualOrThrow(
      plans.readCoverage(db, day5).length,
      0,
      'T18: yesterday’s cover has expired',
    );
    assertEqualOrThrow(
      plans.readRotationPlan(db).start_business_date,
      START,
      'T18: the start date is unchanged',
    );
    assertOrThrow(
      (
        db
          .prepare("SELECT COUNT(*) n FROM table_owner_audit WHERE action = 'coverage_assigned'")
          .get() as any
      ).n >= 3,
      'T18: cover history stays in the audit log',
    );

    // ── Re-zone, floor rename, shuffle and saved layouts never overwrite the plan ──
    at('2026-12-16T10:00:00+07:00');
    assertEqualOrThrow(currentBusinessDate(db), day5, 'clock moves to day 5');
    const rezone = await api(baseUrl, '/api/tables/zones', {
      method: 'PUT',
      headers: ownerAuth(),
      body: {
        zones: [
          {
            name: '1-13',
            table_ids: ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12', '13'].map(
              tid,
            ),
          },
          {
            name: '14-26',
            table_ids: ['14', '15', '16', '17', '18', ...ZONE_C.slice(0, 8)].map(tid),
          },
          { name: '27-B9', table_ids: ZONE_C.slice(8).map(tid) },
        ],
      },
    });
    assertEqualOrThrow(rezone.status, 200, 'numeric re-zone succeeds');
    expectDay(db, day5, 'numeric re-zone keeps the plan');
    db.prepare("UPDATE tables SET floor = 'B1' WHERE floor = '27-B9'").run();
    rotation.reassignAfterRezone(db, owner.userId, day5);
    expectDay(db, day5, 'Unicode or renamed floor names do not affect the plan');
    const shuffled = await api(baseUrl, '/api/tables/owner-assignment/shuffle', {
      method: 'POST',
      headers: ownerAuth(),
    });
    assertEqualOrThrow(shuffled.status, 200, 'shuffle answers');
    expectDay(db, day5, 'shuffle reapplies the plan instead of randomising');
    const layout = await api(baseUrl, '/api/tables/staff-plans', {
      method: 'POST',
      headers: ownerAuth(),
      body: {
        name: 'Layout',
        staff_min: null,
        staff_max: null,
        condition_note: null,
        auto_assign: true,
        assignment_mode: null,
      },
    });
    if (layout.status === 201) {
      const applied = await api(baseUrl, `/api/tables/staff-plans/${layout.data.plan_id}/apply`, {
        method: 'POST',
        headers: ownerAuth(),
      });
      assertEqualOrThrow(applied.status, 409, 'saved layouts cannot overwrite an active plan');
    }
    expectDay(db, day5, 'plan intact after the layout attempt');

    // ── T24: concurrent requests leave one owner, one backup and one shared backup per table ──
    setAttendance(db, day5, [PIPO]);
    assertEqualOrThrow(currentBusinessDate(db), day5, 'clock on day 5');
    const results = await Promise.all([
      cover({ zone_key: 'C', user_id: KAE }),
      cover({ zone_key: 'C', user_id: KAE }),
      api(baseUrl, '/api/tables/owner-assignment/shuffle', {
        method: 'POST',
        headers: ownerAuth(),
      }),
      api(baseUrl, '/api/tables/staff-roster', {
        method: 'PUT',
        headers: ownerAuth(),
        body: { present_user_ids: [AM, NAM, KAE] },
      }),
    ]);
    assertOrThrow(
      results.every((r: any) => r.status === 200),
      `T24: concurrent requests succeed (${results.map((r: any) => r.status)})`,
    );
    const shares = db
      .prepare('SELECT table_id, COUNT(*) n FROM table_staff_shares GROUP BY table_id HAVING n > 1')
      .all();
    assertEqualOrThrow(shares.length, 0, 'T24: no table gets duplicate shared staff');
    assertEqualOrThrow(
      plans.readCoverage(db, day5).length,
      1,
      'T24: one cover record for the zone',
    );

    // ── T25: works with the network unavailable ──
    (globalThis as any).fetch = () => {
      throw new Error('network is off');
    };
    const day6 = shift(START, 5);
    assertEqualOrThrow(
      rotation.runTableOwnerAssignmentIfDue(db, { businessDate: day6 }).ran,
      true,
      'T25: rotates offline',
    );
    expectDay(db, day6, 'T25 day 6 offline');
    (globalThis as any).fetch = realFetch;

    // ── T27: thirty business days in a row ──
    for (let offset = 6; offset < 36; offset += 1) {
      const date = shift(START, offset);
      assertEqualOrThrow(
        rotation.runTableOwnerAssignmentIfDue(db, { businessDate: date }).ran,
        true,
        `T27: ${date} rotates`,
      );
      expectDay(db, date, `T27 ${date}`);
      const counts = new Map<string, number>();
      for (const entry of holders(db).values())
        counts.set(entry.owner as string, (counts.get(entry.owner as string) ?? 0) + 1);
      assertEqualOrThrow(counts.size, 3, `T27 ${date}: exactly three primaries`);
    }

    // ── New or removed tables are reported, never regrouped ──
    db.prepare(
      "INSERT INTO tables (id, number, capacity, status, is_active, floor) VALUES ('tbl-40', '40', 4, 'available', 1, 'C')",
    ).run();
    db.prepare("UPDATE tables SET is_active = 0 WHERE id = 'tbl-B9'").run();
    const issues = plans.rotationPlanIssues(db, plans.readRotationPlan(db));
    assertEqualOrThrow(
      issues
        .map((i: any) => `${i.code}:${i.ids.join('|')}`)
        .sort()
        .join(','),
      'PLAN_TABLE_INACTIVE:tbl-B9,PLAN_TABLE_UNZONED:tbl-40',
      'added and closed tables are reported to the manager',
    );
    rotation.runTableOwnerAssignmentIfDue(db, { businessDate: shift(START, 36) });
    assertEqualOrThrow(
      holders(db).get('tbl-40')?.owner,
      null,
      'a new table is not assigned automatically',
    );
    assertOrThrow(
      !plans.readRotationPlan(db).zones[2].table_ids.includes('tbl-40'),
      'a new table is not added to a zone',
    );

    // ── T28: a member leaving blocks automatic changes and is reported ──
    db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(NAM);
    const snapshot = JSON.stringify([...holders(db)]);
    rotation.runTableOwnerAssignmentIfDue(db, { businessDate: shift(START, 37) });
    assertEqualOrThrow(
      JSON.stringify([...holders(db)]),
      snapshot,
      'T28: no automatic change with an inactive member',
    );
    assertOrThrow(
      plans
        .rotationStatus(db, shift(START, 37))
        .issues.some((i: any) => i.code === 'PLAN_MEMBER_INACTIVE' && i.blocking),
      'T28: the inactive member is reported as blocking',
    );
    db.prepare('UPDATE users SET is_active = 1 WHERE id = ?').run(NAM);
    db.prepare("UPDATE tables SET is_active = 1 WHERE id = 'tbl-B9'").run();
    db.prepare("DELETE FROM tables WHERE id = 'tbl-40'").run();

    // ── T22: the data correction resolves names to active ids, refuses mismatches, and is idempotent ──
    const config = {
      start_business_date: START,
      zones: [
        { key: 'A', name: 'Zone A', tables: ZONE_A },
        { key: 'B', name: 'Zone B', tables: ZONE_B },
        { key: 'C', name: 'Zone C', tables: ZONE_C },
      ],
      members: [{ name: 'แอม' }, { name: 'ปีโป้', id_prefix: '5359a47c' }, { name: 'น้ำ' }],
      standby: [{ name: 'เก๋6907' }],
    };
    const dry = planCorrection(db, config);
    assertOrThrow(dry.ok, `T22: correction plan resolves (${JSON.stringify(dry.errors)})`);
    assertEqualOrThrow(
      dry.plan.members.join(','),
      [AM, PIPO, NAM].join(','),
      'T22: ปีโป้ resolves to the active record',
    );
    assertEqualOrThrow(
      dry.unchanged,
      true,
      'T22: the plan already saved matches, nothing to change',
    );
    const wrongPrefix = planCorrection(db, {
      ...config,
      members: [{ name: 'แอม' }, { name: 'ปีโป้', id_prefix: 'e101da0a' }, { name: 'น้ำ' }],
    });
    assertEqualOrThrow(wrongPrefix.ok, false, 'T22/T28: the inactive ปีโป้ is never chosen');
    const unknownName = planCorrection(db, { ...config, standby: [{ name: 'ไม่มีคนนี้' }] });
    assertEqualOrThrow(unknownName.ok, false, 'T28: unknown staff names stop the correction');
    const unknownTable = planCorrection(db, {
      ...config,
      zones: [{ key: 'A', name: 'A', tables: ['99'] }, ...config.zones.slice(1)],
    });
    assertEqualOrThrow(unknownTable.ok, false, 'T28: unknown table numbers stop the correction');
    const usersBefore = JSON.stringify(db.prepare('SELECT * FROM users ORDER BY id').all());
    const first = applyCorrection(db, config, {
      apply: true,
      actor: owner.userId,
      businessDate: shift(START, 38),
    });
    const second = applyCorrection(db, config, {
      apply: true,
      actor: owner.userId,
      businessDate: shift(START, 38),
    });
    assertEqualOrThrow(first.written, false, 'T22: applying an identical plan writes nothing');
    assertEqualOrThrow(second.written, false, 'T22: and again');
    assertEqualOrThrow(
      JSON.stringify(db.prepare('SELECT * FROM users ORDER BY id').all()),
      usersBefore,
      'T22: staff rows are untouched',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT COUNT(*) n FROM users WHERE id = ?').get(PIPO_OLD) as any).n,
      1,
      'inactive record e101da0a is kept',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT is_active FROM users WHERE id = ?').get(KAE) as any).is_active,
      1,
      'เก๋ stays active',
    );

    Date.now = realNow;
    console.log('\n✅ All table rotation plan tests passed');
  } finally {
    (globalThis as any).fetch = realFetch;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

main()
  .then(() => {
    closeDatabase();
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
  })
  .catch((error) => {
    try {
      closeDatabase();
    } catch {}
    Module._load = originalLoad;
    fs.rmSync(testDir, { recursive: true, force: true });
    console.error(error);
    process.exit(1);
  });

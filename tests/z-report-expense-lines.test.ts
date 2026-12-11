/**
 * Z report expense details: every payment of the period with time, category, payee, note,
 * method and recorder; reversals as negative lines; unpaid expenses of the day; totals by
 * category and method; no double listing with drawer pay-outs; closures read as they stood.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/z-report-expense-lines.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-z-expense-lines-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  seedOwnerUser,
  assertEqualOrThrow,
  assertOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const expenses = require('../main/services/expenses');
const {
  buildZReportDocument,
  summarizeZReportExpenses,
  zReportExpenseItems,
  zReportPayOutItems,
} = require('../shared/print/z-report');

const TZ = 'Asia/Bangkok';
const short = (description: string) =>
  description.startsWith('ซื้ออาหารทะเล') ? 'ซื้ออาหารทะเล…' : description;
const day = '2026-12-11';

function main() {
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  db.prepare("UPDATE settings SET value = ? WHERE key = 'timezone'").run(TZ);
  db.prepare("UPDATE users SET name = 'เจ้าของร้าน' WHERE id = ?").run(owner.userId);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('cashier-1', 'แคชเชียร์ นก', 'cashier1@test.local', 'x', 'cashier', 1, ?, ?)`,
  ).run(now(), now());
  const at = '2026-12-11 01:00:00';
  db.prepare(
    `INSERT INTO expense_categories (id, name, name_key, created_by, updated_by, created_at, updated_at)
     VALUES ('cat-raw', 'ค่าวัตถุดิบ', 'ค่าวัตถุดิบ', ?, ?, ?, ?), ('cat-staff', 'ค่าแรงพนักงาน', 'ค่าแรงพนักงาน', ?, ?, ?, ?)`,
  ).run(owner.userId, owner.userId, at, at, owner.userId, owner.userId, at, at);
  const addExpense = (
    id: string,
    category: string,
    description: string,
    minor: number,
    options: {
      day?: string;
      createdAt?: string;
      voidedAt?: string | null;
      payee?: string | null;
      notes?: string | null;
      by?: string;
    } = {},
  ) =>
    db
      .prepare(
        `INSERT INTO expenses (id, category_id, category_name, description, payee, notes, amount_minor, currency_code, incurred_on, created_by, created_at, voided_at, voided_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'THB', ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        category === 'ค่าวัตถุดิบ' ? 'cat-raw' : 'cat-staff',
        category,
        description,
        options.payee ?? null,
        options.notes ?? null,
        minor,
        options.day ?? day,
        options.by ?? owner.userId,
        options.createdAt ?? at,
        options.voidedAt ?? null,
        options.voidedAt ? owner.userId : null,
      );
  const pay = (
    id: string,
    expense: string,
    minor: number,
    method: string,
    createdAt: string,
    options: { reversalOf?: string; day?: string; by?: string } = {},
  ) =>
    db
      .prepare(
        `INSERT INTO expense_payments (id, expense_id, amount_minor, method, business_date, reversal_of, reason, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        expense,
        minor,
        method,
        options.day ?? day,
        options.reversalOf ?? null,
        options.reversalOf ? 'wrong amount' : null,
        options.by ?? owner.userId,
        createdAt,
      );

  // Store-local Bangkok times are UTC + 7.
  addExpense('e-ice', 'ค่าวัตถุดิบ', 'ค่าน้ำแข็ง', 20000, { payee: 'ร้านน้ำแข็งเจ๊ใหญ่' });
  addExpense('e-sea', 'ค่าวัตถุดิบ', 'ซื้ออาหารทะเลสดจากตลาดเช้าสะพานปลาสำหรับเมนูพิเศษ', 150000, {
    notes: 'จ่ายครึ่งหนึ่งก่อน',
  });
  addExpense('e-wage', 'ค่าแรงพนักงาน', 'ค่าแรงรายวัน', 50000, { by: 'cashier-1' });
  addExpense('e-gas', 'ค่าวัตถุดิบ', 'ซื้อแก๊ส', 9900, { voidedAt: '2026-12-11 02:00:00' });
  addExpense('e-old', 'ค่าวัตถุดิบ', 'ของเมื่อวาน', 7000, { day: '2026-12-10' });
  addExpense('e-late', 'ค่าวัตถุดิบ', 'ผักดึก', 30000, { createdAt: '2026-12-11 16:00:00' });
  addExpense('e-later-void', 'ค่าวัตถุดิบ', 'มะนาว', 4000, { voidedAt: '2026-12-11 15:00:00' });
  pay('p1', 'e-ice', 20000, 'cash', '2026-12-11 03:00:00', { by: 'cashier-1' });
  pay('p2', 'e-sea', 100000, 'bank_transfer', '2026-12-11 04:00:00');
  pay('p3', 'e-wage', 50000, 'card', '2026-12-11 09:00:00');
  pay('p4', 'e-wage', 50000, 'card', '2026-12-11 10:00:00', { reversalOf: 'p3' });
  pay('p5', 'e-old', 7000, 'cash', '2026-12-10 05:00:00', { day: '2026-12-10' });
  // 01:30 on 12 December in Bangkok, still the business day of 11 December.
  pay('p6', 'e-late', 30000, 'other', '2026-12-11 18:30:00');

  const lines = expenses.zReportExpenseLines(
    db,
    { scope: 'day', businessDate: day },
    { withRecorder: true, timezone: TZ },
  );
  assertEqualOrThrow(
    JSON.stringify(
      lines.map((l: any) => [l.at, short(l.description), l.method, l.status, l.cents]),
    ),
    JSON.stringify([
      ['2026-12-11 10:00:00', 'ค่าน้ำแข็ง', 'cash', 'paid', 20000],
      ['2026-12-11 11:00:00', 'ซื้ออาหารทะเล…', 'bank_transfer', 'paid', 100000],
      ['2026-12-11 16:00:00', 'ค่าแรงรายวัน', 'card', 'paid', 50000],
      ['2026-12-11 17:00:00', 'ค่าแรงรายวัน', 'card', 'reversed', -50000],
      ['2026-12-12 01:30:00', 'ผักดึก', 'other', 'paid', 30000],
      ['2026-12-11 08:00:00', 'ซื้ออาหารทะเล…', null, 'unpaid', 50000],
      ['2026-12-11 08:00:00', 'ค่าแรงรายวัน', null, 'unpaid', 50000],
    ]),
    'day close: cash, transfer, card, reversal, after-midnight payment, then what is still unpaid',
  );
  assertOrThrow(!lines.some((l: any) => l.description === 'ซื้อแก๊ส'), 'a voided expense is left out');
  assertOrThrow(
    !lines.some((l: any) => l.description === 'มะนาว'),
    'an expense voided before the close is left out',
  );
  assertOrThrow(!lines.some((l: any) => l.description === 'ของเมื่อวาน'), 'other days are left out');
  assertEqualOrThrow(lines[0].payee, 'ร้านน้ำแข็งเจ๊ใหญ่', 'the payee comes from the expense');
  assertEqualOrThrow(lines[1].payee, null, 'a missing payee stays empty, not invented');
  assertEqualOrThrow(lines[1].notes, 'จ่ายครึ่งหนึ่งก่อน', 'the note comes from the expense');
  assertEqualOrThrow(
    lines[0].recorded_by,
    'แคชเชียร์ นก',
    'a paid line names who recorded the payment',
  );
  assertEqualOrThrow(
    lines[6].recorded_by,
    'แคชเชียร์ นก',
    'an unpaid line names who recorded the expense',
  );
  const hidden = expenses.zReportExpenseLines(
    db,
    { scope: 'day', businessDate: day },
    { timezone: TZ },
  );
  assertOrThrow(
    hidden.every((l: any) => !('recorded_by' in l)),
    'without expense permission the recorder is not sent at all',
  );

  const summary = summarizeZReportExpenses(zReportExpenseItems(JSON.parse(JSON.stringify(lines))));
  assertEqualOrThrow(
    summary.paid,
    150000,
    'paid total nets the reversal: 200 + 1,000 + 500 − 500 + 300',
  );
  assertEqualOrThrow(summary.unpaid, 100000, 'unpaid total is what is still due');
  assertEqualOrThrow(summary.total, 250000, 'total = paid + unpaid');
  assertEqualOrThrow(
    JSON.stringify(summary.byCategory),
    JSON.stringify([
      ['ค่าวัตถุดิบ', 200000],
      ['ค่าแรงพนักงาน', 50000],
    ]),
    'by category nets payments, reversals and unpaid',
  );
  assertEqualOrThrow(
    JSON.stringify(summary.byMethod),
    JSON.stringify([
      ['cash', 20000],
      ['bank_transfer', 100000],
      ['card', 0],
      ['other', 30000],
    ]),
    'by method shows only money paid, a reversed card payment nets to zero',
  );
  assertEqualOrThrow(
    summary.byCategory.reduce((sum: number, [, cents]: [string, number]) => sum + cents, 0),
    summary.total,
    'categories add up to the total',
  );
  assertEqualOrThrow(
    summary.byMethod.reduce((sum: number, [, cents]: [string, number]) => sum + cents, 0),
    summary.paid,
    'methods add up to the paid total',
  );

  // Historical Z: a close taken at 05:00 UTC reads the ledger as it stood then.
  const early = expenses.zReportExpenseLines(
    db,
    { scope: 'day', businessDate: day, asOf: '2026-12-11 05:00:00' },
    { timezone: TZ },
  );
  assertEqualOrThrow(
    JSON.stringify(early.map((l: any) => [short(l.description), l.status, l.cents])),
    JSON.stringify([
      ['ค่าน้ำแข็ง', 'paid', 20000],
      ['ซื้ออาหารทะเล…', 'paid', 100000],
      ['มะนาว', 'unpaid', 4000],
      ['ซื้ออาหารทะเล…', 'unpaid', 50000],
      ['ค่าแรงรายวัน', 'unpaid', 50000],
    ]),
    'a closed day keeps its expenses: later payments, reversals and voids do not change it',
  );

  // Multiple shifts: each payment lands in exactly one shift, a boundary second included.
  pay('p7', 'e-sea', 10000, 'cash', '2026-12-11 06:00:00');
  const shiftA = expenses.zReportExpenseLines(
    db,
    {
      scope: 'session',
      businessDate: day,
      periodStart: '2026-12-11 02:00:00',
      periodEnd: '2026-12-11 06:00:00',
    },
    { timezone: TZ },
  );
  const shiftB = expenses.zReportExpenseLines(
    db,
    {
      scope: 'session',
      businessDate: day,
      periodStart: '2026-12-11 06:00:00',
      periodEnd: '2026-12-11 23:00:00',
    },
    { timezone: TZ },
  );
  assertEqualOrThrow(
    JSON.stringify(shiftA.map((l: any) => l.cents)),
    JSON.stringify([20000, 100000]),
    'shift A lists its own payments and no unpaid lines',
  );
  assertEqualOrThrow(
    JSON.stringify(shiftB.map((l: any) => l.cents)),
    JSON.stringify([10000, 50000, -50000, 30000]),
    'shift B starts with the payment made at the hand-over second',
  );
  const dayPaid = expenses
    .zReportExpenseLines(db, { scope: 'day', businessDate: day }, { timezone: TZ })
    .filter((l: any) => l.status !== 'unpaid')
    .reduce((sum: number, l: any) => sum + l.cents, 0);
  assertEqualOrThrow(
    [...shiftA, ...shiftB].reduce((sum: number, l: any) => sum + l.cents, 0),
    dayPaid,
    'the shifts of a day add up to the day close, nothing counted twice',
  );

  // Replacement: the voided source never shows, the replacement is listed once.
  const category = { category_id: 'cat-raw' };
  const created = expenses.createExpense(db, {
    ...category,
    description: 'ถ่าน',
    amount_minor: 5000,
    incurred_on: day,
    actorUserId: owner.userId,
    idempotencyKey: 'z-replace-source',
  }).body.expense;
  expenses.replaceExpense(db, created.id, {
    ...category,
    description: 'ถ่าน (แก้ราคา)',
    amount_minor: 6000,
    incurred_on: day,
    reason: 'wrong price',
    actorUserId: owner.userId,
    idempotencyKey: 'z-replace',
  });
  const afterReplace = expenses
    .zReportExpenseLines(db, { scope: 'day', businessDate: day }, { timezone: TZ })
    .filter((l: any) => l.description.startsWith('ถ่าน'));
  assertEqualOrThrow(
    JSON.stringify(afterReplace.map((l: any) => [l.description, l.status, l.cents])),
    JSON.stringify([['ถ่าน (แก้ราคา)', 'unpaid', 6000]]),
    'a replaced expense is listed once, as its replacement',
  );

  // Closures from before the feature keep printing as they did.
  db.prepare("DELETE FROM settings WHERE key = 'z_report.expense_details_since'").run();
  expenses.markZExpenseDetailsSince(db, '2026-12-11 12:00:00');
  expenses.markZExpenseDetailsSince(db, '2026-12-11 20:00:00');
  const closure = (createdAt: string) => ({
    scope: 'day',
    business_date: day,
    created_at: createdAt,
  });
  assertEqualOrThrow(
    expenses.zClosureExpenseLines(db, closure('2026-12-11 11:00:00'), false),
    undefined,
    'a Z closed before the first detailed close has no expense lines',
  );
  assertOrThrow(
    Array.isArray(expenses.zClosureExpenseLines(db, closure('2026-12-11 12:00:00'), false)),
    'a Z closed from then on lists its expenses; the first mark wins',
  );

  // Drawer pay-outs made by expense payments are listed once, under expenses.
  const movements = [
    { movement_type: 'pay_out', amount_cents: 20000, reason: 'Expense payment: ค่าน้ำแข็ง' },
    { movement_type: 'pay_out', amount_cents: 5000, reason: 'ทอนเงินลูกค้า' },
    { movement_type: 'pay_in', amount_cents: 1000, reason: 'Expense payment reversal: x' },
  ];
  assertEqualOrThrow(
    JSON.stringify(zReportPayOutItems(movements, { withoutExpenses: true })),
    JSON.stringify([{ reason: 'ทอนเงินลูกค้า', cents: 5000 }]),
    'drawer pay-outs made by expense payments are not listed twice',
  );
  assertEqualOrThrow(
    zReportPayOutItems(movements).length,
    2,
    'without the option every pay-out stays',
  );

  const thLabels: Record<string, string> = {
    'print.zReport.expenses': 'ค่าใช้จ่าย',
    'print.zReport.expensesTotal': 'รวมค่าใช้จ่ายทั้งหมด',
    'print.zReport.expensesPaidTotal': 'รวมค่าใช้จ่ายที่จ่ายแล้ว',
    'print.zReport.expensesUnpaidTotal': 'รวมค่าใช้จ่ายค้างจ่าย',
    'print.zReport.expensesByCategory': 'แยกตามหมวด',
    'print.zReport.expensesByMethod': 'แยกตามช่องทางชำระ',
    'print.zReport.expenseUnpaid': 'ค้างจ่าย',
    'print.zReport.expenseReversed': 'ยกเลิกการจ่าย',
    'print.zReport.expensePayee': 'ผู้รับเงิน',
    'print.zReport.expenseNote': 'หมายเหตุ',
    'print.zReport.expenseRecordedBy': 'บันทึกโดย',
    'print.zReport.notSpecified': 'ไม่ระบุ',
    'print.zReport.methodBankTransfer': 'โอนเงิน',
    'print.zReport.methodOther': 'อื่น ๆ',
    'pos.methodCash': 'เงินสด',
    'pos.methodCard': 'บัตร',
  };
  const zData = (items: unknown) => ({
    zNumber: 1,
    businessDate: day,
    periodStart: '',
    periodEnd: '',
    openingFloatCents: 0,
    payInCents: 0,
    payOutCents: 25000,
    expenseItems: zReportExpenseItems(items),
    safeDropCents: 0,
    paymentMethods: [],
    refundCount: 0,
    refundedCents: 0,
    taxComponents: [],
    staffSales: [],
    expectedCashCents: 0,
    countedCashCents: 0,
    varianceCents: 0,
    closedByName: '',
    businessName: '',
    businessAddress: '',
    taxRegistrationNumber: '',
    isReprint: false,
  });
  const document = buildZReportDocument(zData(JSON.parse(JSON.stringify(lines))), {
    languages: ['th'],
    baseDirection: 'ltr',
    resolveLabel: (id: string) => thLabels[id] ?? id,
  });
  assertEqualOrThrow(document.expenses.heading.primary, 'ค่าใช้จ่าย', 'the Z has an expenses section');
  assertEqualOrThrow(
    JSON.stringify(
      document.expenses.rows.slice(0, 5).map((row: any) => [row.label.primary, row.amount]),
    ),
    JSON.stringify([
      ['10:00 ค่าวัตถุดิบ: ค่าน้ำแข็ง (เงินสด)', 20000],
      ['11:00 ค่าวัตถุดิบ: ซื้ออาหารทะเลสดจากตลาดเช้าสะพานปลาสำหรับเมนูพิเศษ (โอนเงิน)', 100000],
      ['16:00 ค่าแรงพนักงาน: ค่าแรงรายวัน (บัตร)', 50000],
      ['17:00 ค่าแรงพนักงาน: ค่าแรงรายวัน (บัตร, ยกเลิกการจ่าย)', -50000],
      ['12-12 01:30 ค่าวัตถุดิบ: ผักดึก (อื่น ๆ)', 30000],
    ]),
    'each printed line has its time (with the date after midnight), category, description and method',
  );
  assertEqualOrThrow(
    JSON.stringify(document.expenses.rows[0].details.map((d: any) => d.primary)),
    JSON.stringify(['ผู้รับเงิน: ร้านน้ำแข็งเจ๊ใหญ่', 'บันทึกโดย: แคชเชียร์ นก']),
    'details show the payee and the recorder',
  );
  assertEqualOrThrow(
    JSON.stringify(document.expenses.rows[1].details.map((d: any) => d.primary)),
    JSON.stringify(['ผู้รับเงิน: ไม่ระบุ', 'หมายเหตุ: จ่ายครึ่งหนึ่งก่อน', 'บันทึกโดย: เจ้าของร้าน']),
    'a missing payee reads ไม่ระบุ and the note is shown',
  );
  assertEqualOrThrow(
    JSON.stringify([
      document.expenses.total.cents,
      document.expenses.paidTotal.cents,
      document.expenses.unpaidTotal.cents,
    ]),
    JSON.stringify([250000, 150000, 100000]),
    'printed totals match the shared summary',
  );
  assertEqualOrThrow(
    JSON.stringify(document.expenses.byMethod.rows.map((r: any) => [r.label.primary, r.amount])),
    JSON.stringify([
      ['เงินสด', 20000],
      ['โอนเงิน', 100000],
      ['บัตร', 0],
      ['อื่น ๆ', 30000],
      ['ค้างจ่าย', 100000],
    ]),
    'by method lists paid methods, then what is unpaid',
  );
  const noRecorder = buildZReportDocument(zData(JSON.parse(JSON.stringify(hidden))), {
    languages: ['th'],
    baseDirection: 'ltr',
    resolveLabel: (id: string) => thLabels[id] ?? id,
  });
  assertOrThrow(
    noRecorder.expenses.rows.every((row: any) =>
      row.details.every((d: any) => !d.primary.startsWith('บันทึกโดย')),
    ),
    'without permission the printed Z has no recorder line',
  );
  assertEqualOrThrow(
    zReportExpenseItems(undefined).length,
    0,
    'older Z data without lines prints no section',
  );

  const { buildZReportBody, escPosToText } = require('../main/printers/thermal');
  const z = {
    z_number: 7,
    business_date: day,
    period_start: '2026-12-11 00:00:00',
    period_end: '2026-12-11 12:00:00',
    opening_float_cents: 0,
    pay_out_cents: 25000,
    cash_movements: [
      { movement_type: 'pay_out', amount_cents: 20000, reason: 'Expense payment: Ice' },
      { movement_type: 'pay_out', amount_cents: 5000, reason: 'Change for guest' },
    ],
    expense_lines: [
      {
        at: '2026-12-11 10:00:00',
        category: 'Supplies',
        description: 'Ice',
        payee: 'Ice shop',
        method: 'cash',
        status: 'paid',
        cents: 20000,
      },
      {
        at: '2026-12-11 11:00:00',
        category: 'Supplies',
        description: 'Seafood from the early morning fish market for the weekend special menu',
        notes: 'half now',
        method: 'bank_transfer',
        status: 'paid',
        cents: 100000,
      },
      {
        at: '2026-12-11 08:00:00',
        category: 'Supplies',
        description: 'Seafood',
        method: null,
        status: 'unpaid',
        cents: 50000,
      },
    ],
    payment_methods: [],
    staff_sales: [],
    tax_components: [],
    expected_cash_cents: 0,
    counted_cash_cents: 0,
    variance_cents: 0,
  };
  for (const columns of [32, 42, 48]) {
    const printed = escPosToText(buildZReportBody(z, 'en', { columns }));
    const rows = printed.split('\n');
    for (const text of [
      'Expenses',
      '10:00 Supplies: Ice (Cash)',
      'Payee: Ice shop',
      'Payee: not specified',
      'Note: half now',
      'Expenses total',
      'Expenses paid',
      'Expenses unpaid',
      'By category',
      'By payment method',
      '1,700.00',
      '1,200.00',
      '500.00',
    ]) {
      assertOrThrow(
        printed.replace(/\s+/g, ' ').includes(text),
        `${columns} columns: printed Z shows "${text}"`,
      );
    }
    assertOrThrow(
      rows.every((row: string) => row.length <= columns),
      `${columns} columns: long expense names wrap inside the paper width`,
    );
    assertOrThrow(
      !printed.includes('- Ice'),
      `${columns} columns: the cash expense is not repeated under pay-outs`,
    );
    assertOrThrow(
      printed.includes('Change for guest'),
      `${columns} columns: other pay-outs keep their line`,
    );
  }
  const legacy = escPosToText(
    buildZReportBody({ ...z, expense_lines: undefined }, 'en', { columns: 48 }),
  );
  assertOrThrow(!legacy.includes('Expenses paid'), 'a Z without expense lines prints as before');
  assertOrThrow(legacy.includes('- Ice'), 'and keeps the expense under pay-outs as before');

  // WhatsApp Z export carries the same totals as the printed Z.
  const whatsapp = require('../main/services/whatsapp');
  db.prepare("DELETE FROM settings WHERE key = 'z_report.expense_details_since'").run();
  expenses.markZExpenseDetailsSince(db, '2026-12-11 00:00:00');
  const storedClosure = {
    id: 1,
    scope: 'day',
    business_date: day,
    period_start: '2026-12-10 17:00:00',
    period_end: '2026-12-11 05:00:00',
    created_at: '2026-12-11 05:00:00',
    z_number: 1,
    closed_by: owner.userId,
    notes: null,
    gross_collected_cents: 0,
    refunded_cents: 0,
    net_collected_cents: 0,
    bill_count: 0,
    opening_float_cents: 0,
    expected_cash_cents: 0,
    counted_cash_cents: 0,
    variance_cents: 0,
    payment_methods_json: '[]',
  };
  const message = whatsapp.formatStoredZReportWhatsAppMessage(storedClosure, {
    language: 'en',
    locale: 'en-US',
    currency: 'THB',
    timezone: TZ,
    businessName: 'QA',
  });
  const exportSummary = summarizeZReportExpenses(
    zReportExpenseItems(expenses.zClosureExpenseLines(db, storedClosure, false)),
  );
  assertOrThrow(exportSummary.total > 0, 'the stored closure has expenses to export');
  for (const cents of [exportSummary.total, exportSummary.paid, exportSummary.unpaid]) {
    const shown = (cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2 });
    assertOrThrow(message.includes(shown), `WhatsApp Z shows ${shown}, the same as the printed Z`);
  }
  assertOrThrow(message.includes('Expenses total'), 'WhatsApp Z has the expense summary');
  assertOrThrow(!message.includes('แคชเชียร์ นก'), 'WhatsApp Z sends no recorder names');

  console.log('Z report expense line checks passed');
}

try {
  main();
} finally {
  try {
    closeDatabase();
  } catch {}
  Module._load = originalLoad;
  fs.rmSync(testDir, { recursive: true, force: true });
}

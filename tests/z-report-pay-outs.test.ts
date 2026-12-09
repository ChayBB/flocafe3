import { assertEqualOrThrow } from './helpers/test-setup';
import { buildZReportDocument, zReportPayOutItems } from '../shared/print/z-report';

const movements = [
  { movement_type: 'pay_in', amount_cents: 50000, reason: 'Change float' },
  { movement_type: 'pay_out', amount_cents: 20000, reason: 'Expense payment: ค่าน้ำแข็ง' },
  { movement_type: 'pay_out', amount_cents: 50000, reason: 'ค่าผัก' },
  {
    movement_type: 'pay_out',
    amount_cents: 9900,
    reason: 'ซื้อแก๊ส',
    voided_at: '2026-12-09 10:00:00',
  },
  { movement_type: 'pay_out', amount_cents: 1000, reason: null },
  { movement_type: 'safe_drop', amount_cents: 100000, reason: 'Bank' },
];

assertEqualOrThrow(
  JSON.stringify(zReportPayOutItems(movements)),
  JSON.stringify([
    { reason: 'ค่าน้ำแข็ง', cents: 20000 },
    { reason: 'ค่าผัก', cents: 50000 },
    { reason: '-', cents: 1000 },
  ]),
  'every live pay-out is listed by what it paid for; voided ones and other movements are left out',
);
assertEqualOrThrow(zReportPayOutItems(undefined).length, 0, 'a Z without movements lists nothing');

const document = buildZReportDocument(
  {
    zNumber: 1,
    businessDate: '2026-12-09',
    periodStart: '',
    periodEnd: '',
    openingFloatCents: 0,
    payInCents: 0,
    payOutCents: 71000,
    payOutItems: zReportPayOutItems(movements),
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
  },
  { languages: ['th'], baseDirection: 'ltr', resolveLabel: (id) => id },
);
assertEqualOrThrow(
  JSON.stringify(document.cashMovements.payOut.items.map((row) => [row.label.primary, row.amount])),
  JSON.stringify([
    ['ค่าน้ำแข็ง', 20000],
    ['ค่าผัก', 50000],
    ['-', 1000],
  ]),
  'the Z document carries each pay-out under the pay-out total',
);

console.log('Z report pay-out checks passed');

/**
 * Grouped bills carry exactly the money of the rounds behind them: base and add-on prices,
 * quantities, line totals, subtotal, discount, tax, rounding, grand total and payments, on the
 * standard (classic) and compact layouts and in browser print.
 *
 * Usage: npm run test:bill-financial-invariants
 */
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import { buildBillPrintData } from '../main/printers/document-classic';
import { formatReceipt, escPosToText } from '../main/printers/thermal';
import { buildBillPrintData as buildBrowserBillPrintData } from '../frontend/src/lib/printer/print-document';
import { mergeRepeatedBillLines } from '../frontend/src/lib/merge-bill-lines';

const round = (
  id: number,
  name: string,
  productId: string,
  unitPrice: number,
  quantity: number,
  addons: { id: string; name: string; price: number; quantity?: number }[] = [],
  extra: Record<string, unknown> = {},
) => {
  const addonPerDish = addons.reduce((sum, addon) => sum + addon.price * (addon.quantity ?? 1), 0);
  const total = (unitPrice + addonPerDish) * quantity;
  return {
    id,
    product_id: productId,
    product_name: name,
    unit_price: unitPrice,
    quantity,
    subtotal: total,
    total,
    tax_amount: 0,
    status: 'served',
    addons,
    special_instructions: null,
    ...extra,
  };
};

const egg = { id: 'egg', name: 'Fried egg', price: 10 };
const items = [
  round(1, 'Shrimp fried rice', 'p-rice', 85, 1, [egg]),
  round(2, 'Morning glory', 'p-kale', 60, 1),
  round(3, 'Shrimp fried rice', 'p-rice', 85, 1, [egg]),
  round(4, 'Morning glory', 'p-kale', 60, 2),
  round(5, 'Morning glory', 'p-kale', 60, 1),
  round(6, 'Iced tea', 'p-tea', 12.5, 3),
  round(7, 'Iced tea', 'p-tea', 12.5, 1, [], { special_instructions: 'less ice' }),
  round(8, 'Shrimp fried rice', 'p-rice', 85, 1),
];
const itemsTotal = items.reduce((sum, item) => sum + item.total, 0);
const discount = 25;
const tax = Math.round((itemsTotal - discount) * 0.07 * 100) / 100;
const roundOff = -0.05;
const grand = Math.round((itemsTotal - discount + tax + roundOff) * 100) / 100;
const order = {
  order_number: 'ORD-INV-1',
  created_at: '2026-12-11 03:00:00',
  type: 'dine_in',
  items,
};
const bill = {
  bill_number: 'INV-INV-1',
  subtotal: itemsTotal,
  discount_amount: discount,
  tax_amount: tax,
  round_off: roundOff,
  total: grand,
  paid_amount: grand,
  payment_details: [
    { method: 'cash', amount: 300, timestamp: '2026-12-11 04:00:00' },
    { method: 'card', amount: grand - 300, timestamp: '2026-12-11 04:00:00' },
  ],
  order,
};
const business = {
  name: 'Invariant Cafe',
  country: 'TH',
  currency_symbol: '฿',
  trim_decimals: false,
  taxRegistrationNumber: '',
};

const backend = buildBillPrintData(order, bill, business, false);
const browser = buildBrowserBillPrintData(bill as never);
const sum = (values: number[]) => Math.round(values.reduce((a, b) => a + b, 0) * 100) / 100;

for (const [surface, lines] of [
  ['backend', backend.order.items],
  ['browser', browser.order.items],
] as const) {
  assertEqualOrThrow(
    JSON.stringify(lines.map((line) => [line.productName, line.quantity, line.total])),
    JSON.stringify([
      ['Shrimp fried rice', 2, 190],
      ['Morning glory', 4, 240],
      ['Iced tea', 3, 37.5],
      ['Iced tea', 1, 12.5],
      ['Shrimp fried rice', 1, 85],
    ]),
    `${surface}: grouped quantity and line totals (base + add-on × quantity)`,
  );
  assertEqualOrThrow(
    sum(lines.map((line) => line.quantity)),
    sum(items.map((item) => item.quantity)),
    `${surface}: grouped quantity equals the sum of rounds`,
  );
  assertEqualOrThrow(
    sum(lines.map((line) => line.total)),
    itemsTotal,
    `${surface}: grouped line totals equal the ungrouped rounds and the bill subtotal`,
  );
  for (const line of lines) {
    assertEqualOrThrow(
      Math.round(line.unitPrice * line.quantity * 100) / 100,
      line.total,
      `${surface}: ${line.productName} ×${line.quantity} rate × quantity equals its line total`,
    );
    for (const addon of line.addons ?? []) {
      assertEqualOrThrow(addon.price, 0, `${surface}: folded add-on ${addon.name} shows no price`);
    }
  }
  const rice = lines[0];
  assertEqualOrThrow(rice.unitPrice, 95, `${surface}: base 85 + add-on 10 = rate 95 per dish`);
  assertEqualOrThrow(rice.addons?.[0]?.name, 'Fried egg', `${surface}: the add-on keeps its name`);
}

for (const [field, expected] of [
  ['subtotal', itemsTotal],
  ['discountAmount', discount],
  ['taxAmount', tax],
  ['total', grand],
] as const) {
  assertEqualOrThrow(
    (backend.bill as Record<string, unknown>)[field],
    expected,
    `bill ${field} passes through grouping unchanged`,
  );
}
assertEqualOrThrow(
  sum(backend.bill.payments.map((payment: { amount: number }) => payment.amount)),
  bill.paid_amount,
  'paid amount: printed payments add up to what was paid',
);

const screen = mergeRepeatedBillLines(items);
assertEqualOrThrow(
  sum(screen.map((line) => line.total)),
  itemsTotal,
  'checkout screen lines add up to the rounds',
);
assertEqualOrThrow(
  JSON.stringify(screen.map((line) => [line.quantity, line.total])),
  JSON.stringify(backend.order.items.map((line) => [line.quantity, line.total])),
  'checkout screen and printed bill group the same rounds with the same money',
);

// The same dishes entered as single rounds print the same money as the grouped bill.
const ungroupedOrder = {
  ...order,
  items: [
    round(11, 'Shrimp fried rice', 'p-rice', 85, 2, [egg]),
    round(12, 'Morning glory', 'p-kale', 60, 4),
    round(13, 'Iced tea', 'p-tea', 12.5, 3),
    round(14, 'Iced tea', 'p-tea', 12.5, 1, [], { special_instructions: 'less ice' }),
    round(15, 'Shrimp fried rice', 'p-rice', 85, 1),
  ],
};
const ungrouped = buildBillPrintData(
  ungroupedOrder,
  { ...bill, order: ungroupedOrder },
  business,
  false,
);
assertEqualOrThrow(
  JSON.stringify(
    ungrouped.order.items.map((line) => [line.productName, line.quantity, line.total]),
  ),
  JSON.stringify(backend.order.items.map((line) => [line.productName, line.quantity, line.total])),
  'a grouped bill and the same dishes ordered in one round print the same lines and money',
);

const digits = (value: number) => value.toFixed(2).replace(/\D/g, '');
for (const template of ['classic', 'compact']) {
  for (const columns of [32, 42, 48]) {
    const text = escPosToText(
      formatReceipt(
        order,
        bill,
        business,
        template,
        columns,
        false,
        false,
        'full',
        [],
        false,
        'en',
      ),
    );
    const flat = text.replace(/[^\d\n]/g, '');
    for (const [label, amount] of [
      ['grouped rice line', 190],
      ['grouped morning glory line', 240],
      ['subtotal', itemsTotal],
      ['discount', discount],
      ['tax', tax],
      ['grand total', grand],
    ] as const) {
      assertOrThrow(
        flat.includes(digits(amount)),
        `${template}/${columns}: ${label} ${amount.toFixed(2)} is printed`,
      );
    }
    const eggRow = text.split('\n').find((row) => row.includes('Fried egg')) ?? '';
    assertOrThrow(
      /^\s{2}\+ Fried egg\s*$/.test(eggRow),
      `${template}/${columns}: add-on row is "  + name" without a price`,
    );
    assertOrThrow(!/0\.00/.test(eggRow), `${template}/${columns}: no 0.00 on the add-on row`);
  }
}

console.log('Bill financial invariant checks passed');

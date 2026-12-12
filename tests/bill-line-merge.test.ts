import { assertEqualOrThrow } from './helpers/test-setup';
import { buildBillPrintData } from '../main/printers/document-classic';
import { mergeRepeatedBillLines } from '../frontend/src/lib/merge-bill-lines';
import { buildBillPrintData as buildBrowserBillPrintData } from '../frontend/src/lib/printer/print-document';
import { mergeRepeatedBillLines as mergeSharedBillLines } from '../shared/print/merge-bill-lines';

const rice = (id: number, quantity: number, extra: Record<string, unknown> = {}) => ({
  id,
  product_name: 'ข้าวสวย',
  quantity,
  unit_price: 10,
  total: 10 * quantity,
  status: 'served',
  addons: [],
  ...extra,
});

const order = {
  order_number: 'ORD-1',
  items: [
    rice(1, 1),
    {
      id: 2,
      product_name: 'ต้มยำ',
      quantity: 1,
      unit_price: 120,
      total: 120,
      status: 'served',
      addons: [],
    },
    rice(3, 2),
    rice(4, 1, { special_instructions: 'ไม่ใส่ผัก' }),
    rice(5, 1),
    rice(6, 1, { status: 'cancelled' }),
    rice(7, 1, { unit_price: 15, total: 15 }),
  ],
};

const printed = buildBillPrintData(order, { total: 0 }, {}, false).order.items.map((line) => [
  line.productName,
  line.quantity,
  line.total,
]);
assertEqualOrThrow(
  JSON.stringify(printed),
  JSON.stringify([
    ['ข้าวสวย', 4, 40],
    ['ต้มยำ', 1, 120],
    ['ข้าวสวย', 1, 10],
    ['ข้าวสวย', 1, 15],
  ]),
  'printed bill merges repeated rounds and keeps different notes or prices apart',
);
const noted = buildBillPrintData(order, { total: 0 }, {}, false).order.items[2];
assertEqualOrThrow(noted.specialInstructions, 'ไม่ใส่ผัก', 'the noted round keeps its note');

const priced = buildBillPrintData(
  {
    items: [
      rice(1, 1, { addons: [{ name: 'ไข่ดาว', price: 10, quantity: 1 }], total: 20 }),
      rice(2, 2, { addons: [{ name: 'ไข่ดาว', price: 10, quantity: 1 }], total: 40 }),
    ],
  },
  { total: 0 },
  {},
  false,
).order.items;
assertEqualOrThrow(priced.length, 1, 'rounds with the same priced add-on merge');
assertEqualOrThrow(priced[0].quantity, 3, 'merged quantity');
assertEqualOrThrow(
  priced[0].total,
  60,
  'the dish line carries the add-on amount for every merged dish',
);
assertEqualOrThrow(priced[0].unitPrice, 20, 'the rate includes the add-on');
assertEqualOrThrow(
  priced[0].addons?.[0]?.price,
  0,
  'the add-on row keeps its name without a price',
);
assertEqualOrThrow(priced[0].addons?.[0]?.name, 'ไข่ดาว', 'the add-on row still names the choice');

// A size with a priced option prints one price, on the dish.
const sized = {
  items: [
    {
      id: 1,
      product_name: 'ข้าวผัด',
      quantity: 2,
      unit_price: 60,
      total: 140,
      status: 'served',
      variant_selection: JSON.stringify({ id: 'big', name: 'จานใหญ่', price: 60 }),
      addons: [{ name: 'ไข่ดาว', price: 10, quantity: 1 }],
    },
  ],
};
for (const [surface, lines] of [
  ['printer', buildBillPrintData(sized, { total: 140 }, {}, false).order.items],
  ['browser', buildBrowserBillPrintData({ order: sized, total: 140 } as never).order.items],
] as const) {
  assertEqualOrThrow(
    JSON.stringify(
      lines.map((line) => [
        line.quantity,
        line.unitPrice,
        line.total,
        line.addons.map((a) => a.price),
      ]),
    ),
    JSON.stringify([[2, 70, 140, [0]]]),
    `${surface} bill prices a sized dish with options only on its main line`,
  );
}

const screen = mergeRepeatedBillLines([
  rice(1, 1),
  rice(3, 2),
  rice(5, 1, { weight_pending: 1 }),
  rice(4, 1),
]);
assertEqualOrThrow(
  JSON.stringify(
    screen.map((line) => [line.items.map((item) => item.id), line.quantity, line.total]),
  ),
  JSON.stringify([
    [[1, 3, 4], 4, 40],
    [[5], 1, 10],
  ]),
  'POS checkout list merges repeated rounds and never merges a dish awaiting its weight',
);

// The order behind the shop's report: ice ordered in several rounds, two sizes, and plain rice soup.
const ice = (id: number, size: 'ใหญ่' | 'เล็ก') => ({
  id,
  product_name: 'น้ำแข็ง',
  quantity: 1,
  unit_price: size === 'ใหญ่' ? 25 : 10,
  total: size === 'ใหญ่' ? 25 : 10,
  status: 'pending',
  variant_selection: JSON.stringify({ id: size, name: size, price: size === 'ใหญ่' ? 25 : 10 }),
  special_instructions: size,
  addons: [],
});
const soup = (id: number) => ({
  id,
  product_name: 'ข้าวต้ม',
  quantity: 1,
  unit_price: 5,
  total: 5,
  status: 'pending',
  addons: [],
});
const shopOrder = {
  order_number: 'ORD-20261204-0006',
  items: [
    soup(1622),
    ice(1633, 'ใหญ่'),
    ice(1634, 'ใหญ่'),
    soup(1632),
    ice(1635, 'ใหญ่'),
    ice(1636, 'เล็ก'),
    ice(1637, 'เล็ก'),
    soup(1638),
    soup(1639),
  ],
};
const expectedShopLines = JSON.stringify([
  ['ข้าวต้ม', 4, 20],
  ['น้ำแข็ง (ใหญ่)', 3, 75],
  ['น้ำแข็ง (เล็ก)', 2, 20],
]);
const rows = (items: { productName: string; quantity: number; total: number }[]) =>
  JSON.stringify(items.map((line) => [line.productName, line.quantity, line.total]));
assertEqualOrThrow(
  rows(buildBillPrintData(shopOrder, { total: 115 }, {}, false).order.items),
  expectedShopLines,
  'printer bill merges each size of a repeated variant into one line',
);
assertEqualOrThrow(
  rows(buildBrowserBillPrintData({ order: shopOrder, total: 115 } as never).order.items),
  expectedShopLines,
  'browser print and preview merge the same way as the printer',
);

// One identity for screen and paper: menu item, add-ons, note and money decide, never the sender.
const variants = [
  rice(10, 1, { product_id: 'p-rice' }),
  rice(11, 2, { product_id: 'p-rice', user_id: 'other-staff' }),
  rice(12, 1, { product_id: 'p-rice-2' }),
  rice(13, 1, {
    product_id: 'p-rice',
    addons: [{ id: 'egg', name: 'ไข่ดาว', price: 10 }],
    total: 20,
  }),
  rice(14, 1, {
    product_id: 'p-rice',
    addons: [{ id: 'egg2', name: 'ไข่เจียว', price: 10 }],
    total: 20,
  }),
  rice(15, 1, { product_id: 'p-rice', price_overridden: 1 }),
  rice(16, 1, { product_id: 'p-rice', total: 9 }),
  rice(17, 1, { product_id: 'p-rice', tax_amount: 0.7 }),
  rice(18, 1, { product_id: 'p-rice', weight: 0.5 }),
  rice(19, 1, { product_id: 'p-rice', pending_price_mode: 'kitchen_price' }),
  rice(20, 1, { product_id: 'p-rice', special_instructions: 'ไม่ใส่ผัก' }),
];
const screenGroups = mergeRepeatedBillLines(variants).map((line) =>
  line.items.map((item) => item.id),
);
assertEqualOrThrow(
  JSON.stringify(screenGroups),
  JSON.stringify([[10, 11], [12], [13], [14], [15], [16], [17], [18], [19], [20]]),
  'only rounds with the same menu item, add-ons, note, price, discount and tax merge; staff do not split',
);
const printedGroups = buildBillPrintData({ items: variants }, { total: 0 }, {}, false).order.items;
assertEqualOrThrow(
  printedGroups.length,
  screenGroups.length,
  'the printed bill groups exactly like the screen',
);
assertEqualOrThrow(
  JSON.stringify(
    buildBrowserBillPrintData({ order: { items: variants }, total: 0 } as never).order.items.map(
      (line) => line.quantity,
    ),
  ),
  JSON.stringify(printedGroups.map((line) => line.quantity)),
  'browser print groups exactly like the backend printer',
);
assertEqualOrThrow(
  JSON.stringify(variants.map((item) => item.id)),
  JSON.stringify([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20]),
  'grouping never changes or drops the original order items',
);

// The same add-ons picked in another order are the same dish on screen and on paper.
const egg = { id: 'egg', name: 'ไข่ดาว', price: 10, quantity: 1 };
const extra = { id: 'extra', name: 'พิเศษ', price: 5, quantity: 1 };
const reordered = [
  rice(30, 1, { product_id: 'p-rice', addons: [egg, extra], total: 25 }),
  rice(31, 2, { product_id: 'p-rice', addons: [extra, egg], total: 50 }),
];
assertEqualOrThrow(
  JSON.stringify(mergeRepeatedBillLines(reordered).map((line) => line.items.map((item) => item.id))),
  JSON.stringify([[30, 31]]),
  'screen merges rounds whose add-ons were picked in a different order',
);
const reorderedPrinted = buildBillPrintData({ items: reordered }, { total: 75 }, {}, false).order.items;
assertEqualOrThrow(
  JSON.stringify(reorderedPrinted.map((line) => [line.quantity, line.total])),
  JSON.stringify([[3, 75]]),
  'printer merges rounds whose add-ons were picked in a different order',
);
assertEqualOrThrow(
  JSON.stringify(
    buildBrowserBillPrintData({ order: { items: reordered }, total: 75 } as never).order.items.map(
      (line) => [line.quantity, line.total],
    ),
  ),
  JSON.stringify([[3, 75]]),
  'browser print merges rounds whose add-ons were picked in a different order',
);

// Shown add-on prices add up per add-on, not per position.
const pricedLine = (addons: { name: string; price: number; quantity: number }[], quantity: number) => ({
  productName: 'ข้าวสวย',
  quantity,
  unitPrice: 10,
  total: 10 * quantity,
  addons,
});
const summed = mergeSharedBillLines([
  pricedLine([{ name: 'ไข่ดาว', price: 10, quantity: 1 }, { name: 'พิเศษ', price: 5, quantity: 1 }], 1),
  pricedLine([{ name: 'พิเศษ', price: 5, quantity: 1 }, { name: 'ไข่ดาว', price: 10, quantity: 1 }], 1),
]);
assertEqualOrThrow(
  JSON.stringify(summed.map((line) => [line.quantity, line.addons.map((a) => [a.name, a.price])])),
  JSON.stringify([[2, [['ไข่ดาว', 20], ['พิเศษ', 10]]]]),
  'each add-on keeps its own summed price when rounds list them in another order',
);
const differentChoice = mergeSharedBillLines([
  pricedLine([{ name: 'ไข่ดาว', price: 10, quantity: 1 }], 1),
  pricedLine([{ name: 'ไข่ดาว', price: 10, quantity: 2 }], 1),
]);
assertEqualOrThrow(differentChoice.length, 2, 'a different add-on quantity stays its own line');

console.log('Bill line merge checks passed');

/**
 * Bill header layout: settings parsing and validation, the fit warning, the HTML header, the
 * ESC/POS classic header groups, and the raster header painter's geometry.
 */
import { assertEqualOrThrow, assertIncludesOrThrow, assertOrThrow } from './helpers/test-setup';
import {
  DEFAULT_RECEIPT_HEADER_LAYOUT,
  headerGroupFit,
  isRasterHeaderSpec,
  normalizeReceiptHeaderLayout,
  parseReceiptHeaderLayout,
  receiptHeaderLayoutError,
} from '../shared/print/receipt-header';
import { isRasterRenderRequest, type RasterRenderRequest } from '../shared/print/raster';
import { paintHeaderRaster, type HeaderCanvas } from '../shared/print/raster-header-canvas';
import { capabilitiesForPrinter, resolvePrinterProfile } from '../main/printers/profiles';
import { renderClassicReceiptViaDocument } from '../main/printers/document-classic';
import {
  receiptHeaderCss,
  receiptHeaderGroupHtml,
} from '../frontend/src/lib/printer/receipt-header-html';

function section(name: string, run: () => void): void {
  run();
  console.log(`  ✓ ${name}`);
}

console.log('receipt header layout');

section('an absent or broken setting keeps the built-in header', () => {
  assertEqualOrThrow(parseReceiptHeaderLayout(''), null, 'empty string is legacy');
  assertEqualOrThrow(parseReceiptHeaderLayout(undefined), null, 'missing is legacy');
  assertEqualOrThrow(parseReceiptHeaderLayout('{not json'), null, 'bad JSON is legacy');
  const parsed = parseReceiptHeaderLayout(JSON.stringify({ tableNumberPt: 30, ordBold: false }));
  assertEqualOrThrow(parsed?.tableNumberPt, 30, 'saved value survives');
  assertEqualOrThrow(parsed?.ordBold, false, 'saved boolean survives');
  assertEqualOrThrow(parsed?.shopNamePt, 12, 'missing field takes the default');
});

section('defaults match the requested design', () => {
  const d = DEFAULT_RECEIPT_HEADER_LAYOUT;
  assertEqualOrThrow(
    JSON.stringify([
      d.shopNamePt,
      d.shopNameBold,
      d.tableNumberPt,
      d.tableLabelPt,
      d.tableWidthMm,
      d.tableHeightMm,
    ]),
    JSON.stringify([12, true, 22, 9, 14, 22]),
    'shop name and table defaults',
  );
  assertEqualOrThrow(
    JSON.stringify([
      d.tableBorderMm,
      d.tableRadiusMm,
      d.ordPt,
      d.ordBold,
      d.invPt,
      d.datePt,
      d.gapMm,
      d.groupOffsetMm,
      d.shopNameAlign,
      d.shopNameOffsetMm,
      d.shopNameSpacingMm,
    ]),
    JSON.stringify([0.3, 2, 9, true, 8, 8, 2, 0, 'center', 0, 0]),
    'border and info defaults',
  );
});

section('validation rejects out-of-range and off-step values; normalize clamps', () => {
  assertEqualOrThrow(receiptHeaderLayoutError(null), null, 'null clears the layout');
  assertEqualOrThrow(
    receiptHeaderLayoutError({ ...DEFAULT_RECEIPT_HEADER_LAYOUT }),
    null,
    'defaults are valid',
  );
  assertIncludesOrThrow(
    String(receiptHeaderLayoutError({ tableWidthMm: 99 })),
    'tableWidthMm',
    'too wide',
  );
  assertIncludesOrThrow(String(receiptHeaderLayoutError({ ordPt: 9.3 })), 'ordPt', 'off step');
  assertIncludesOrThrow(
    String(receiptHeaderLayoutError({ groupAlign: 'middle' })),
    'groupAlign',
    'bad align',
  );
  assertIncludesOrThrow(String(receiptHeaderLayoutError([])), 'object', 'array rejected');
  const clamped = normalizeReceiptHeaderLayout({ tableWidthMm: 99, tableBorderMm: 0.33 });
  assertEqualOrThrow(clamped.tableWidthMm, 40, 'clamped to max');
  assertEqualOrThrow(clamped.tableBorderMm, 0.3, 'snapped to step');
});

section('header width = box + gap + widest info line, checked against the content width', () => {
  const texts = {
    orderNumber: 'ORD-20261125-0002',
    invoiceNumber: 'INV-20261127-0004',
    dateText: '27 พ.ย. 2569 14:03',
    tableLabel: 'โต๊ะ',
    tableName: '04',
  };
  const fits = headerGroupFit(DEFAULT_RECEIPT_HEADER_LAYOUT, texts, 66);
  assertEqualOrThrow(fits.overflowMm, 0, 'default design fits 66 mm');
  assertOrThrow(fits.requiredMm > 14 + 2, 'required width counts the info column');
  const tight = headerGroupFit(
    { ...DEFAULT_RECEIPT_HEADER_LAYOUT, tableWidthMm: 30, ordPt: 16, groupOffsetMm: 8 },
    texts,
    48,
  );
  assertOrThrow(tight.overflowMm > 0, 'a large header on 48 mm reports overflow');
  const wideTable = headerGroupFit(
    { ...DEFAULT_RECEIPT_HEADER_LAYOUT },
    { ...texts, tableName: 'VIP-12' },
    66,
  );
  assertOrThrow(wideTable.tableOverflowMm > 0, 'a long table name is flagged for the box');
});

section('HTML header uses physical units and never truncates identifiers', () => {
  const css = receiptHeaderCss({ ...DEFAULT_RECEIPT_HEADER_LAYOUT, groupOffsetMm: -1.5 });
  assertIncludesOrThrow(css, 'flex: 0 0 14mm', 'box width in mm');
  assertIncludesOrThrow(css, 'border: 0.3mm solid #000', 'border in mm');
  assertIncludesOrThrow(css, 'border-radius: 2mm', 'radius in mm');
  assertIncludesOrThrow(
    css,
    'padding-right: 1.5mm',
    'negative offset pads the right, not a negative margin',
  );
  assertIncludesOrThrow(css, '.hdr-ord { font-size: 9pt; font-weight: 700; }', 'ORD style');
  assertOrThrow(!/ellipsis|overflow:\s*hidden/.test(css), 'no clipping or ellipsis');
  const html = receiptHeaderGroupHtml({
    tableLabel: 'โต๊ะ',
    tableName: '4',
    orderNumber: 'ORD-20261125-0002',
    invoiceHtml: 'INV-20261127-0004',
    dateHtml: '27 พ.ย. 2569 14:03',
  });
  assertIncludesOrThrow(html, '>04<', 'single digit table pads to 04');
  assertIncludesOrThrow(html, 'ORD-20261125-0002', 'full order number');
});

const profile = resolvePrinterProfile({ profile_id: 'bixolon-srp-f310ii' });
const rasterCaps = capabilitiesForPrinter(profile, 'cols-42', false);
const order = {
  order_number: 'ORD-20261125-0002',
  created_at: '2026-11-27T07:03:00.000Z',
  table: { name: '4' },
  items: [
    { product_name: 'Tea', quantity: 1, unit_price: 50, total: 50, addons: [], status: 'served' },
  ],
};
const bill = {
  bill_number: 'INV-20261127-0004',
  subtotal: 50,
  discount_amount: 0,
  tax_amount: 0,
  service_charge: 0,
  total: 50,
  payment_details: [],
  order,
};
const business = {
  name: 'ร้านทดสอบ สาขาหนึ่ง',
  currency: 'THB',
  currency_symbol: '฿',
  country: 'TH',
  show_name: true,
  show_table_number: true,
  show_large_order_number: true,
};
const render = (biz: Record<string, unknown>, caps = rasterCaps) =>
  renderClassicReceiptViaDocument(order, bill, biz, {
    columns: 42,
    language: 'th',
    isReprint: false,
    useUnicode: false,
    arabicShaping: false,
    cutMode: 'partial',
    capabilities: caps,
  });

section('without a saved layout the ESC/POS bill is byte-for-byte unchanged', () => {
  const legacy = render(business);
  const blank = render({ ...business, header_layout: '' });
  assertEqualOrThrow(Buffer.compare(legacy.data, blank.data), 0, 'native bytes identical');
  assertEqualOrThrow(legacy.lines.join('\n'), blank.lines.join('\n'), 'raster lines identical');
  assertOrThrow(!legacy.rasterGroups.some((group) => group.header), 'no header groups');
});

section('a saved layout adds shop-name and table/ORD/INV header groups on raster printers', () => {
  const layout = JSON.stringify({ ...DEFAULT_RECEIPT_HEADER_LAYOUT, tableNumberPt: 24 });
  const result = render({ ...business, header_layout: layout });
  const headers = result.rasterGroups.filter((group) => group.header);
  assertEqualOrThrow(
    headers.map((group) => group.header!.kind).join(','),
    'shop-name,group',
    'two header groups',
  );
  const group = headers[1].header!;
  assertEqualOrThrow(group.orderNumber, 'ORD-20261125-0002', 'order number passed whole');
  assertEqualOrThrow(group.invoiceNumber, 'INV-20261127-0004', 'invoice number passed whole');
  assertEqualOrThrow(group.tableName, '04', 'table number');
  assertEqualOrThrow(group.layout.tableNumberPt, 24, 'saved size travels to the painter');
  assertOrThrow(Math.abs(group.dotsPerMm - 180 / 25.4) < 1e-9, 'uses the printer head density');
  const fallback = result.lines
    .slice(headers[1].lineIndex, headers[1].lineIndex + headers[1].lineCount)
    .join('\n');
  assertIncludesOrThrow(fallback, 'ORD-20261125-0002', 'fallback text keeps the order number');
  const covered = new Set<number>();
  for (const g of result.rasterGroups) {
    for (let i = g.lineIndex; i < g.lineIndex + g.lineCount; i++) {
      assertOrThrow(!covered.has(i), `line ${i} is in one raster group only`);
      covered.add(i);
    }
  }
  const native = render(
    { ...business, header_layout: layout },
    {
      ...rasterCaps,
      raster: { ...rasterCaps.raster, enabled: false },
    },
  );
  assertOrThrow(
    !native.rasterGroups.some((g) => g.header),
    'text-only printers keep the text header',
  );
  const request: RasterRenderRequest = {
    version: 1,
    requestId: 'h-1',
    text: 'fallback',
    widthDots: 512,
    maxBandHeight: 200,
    direction: 'ltr',
    style: 'normal',
    financial: false,
    maxLines: 256,
    header: group,
  };
  assertOrThrow(isRasterHeaderSpec(group), 'spec passes its guard');
  assertOrThrow(isRasterRenderRequest(request), 'header request passes IPC validation');
  assertOrThrow(
    !isRasterRenderRequest({ ...request, header: { ...group, dotsPerMm: 100 } }),
    'a malformed header spec is rejected',
  );
});

type Call = { op: string; args: number[]; text?: string; font?: string; align?: string };
function fakeCanvas(calls: Call[]): HeaderCanvas {
  let font = '';
  let align = 'left';
  const canvas: HeaderCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      get font() {
        return font;
      },
      set font(value: string) {
        font = value;
      },
      textBaseline: 'top',
      get textAlign() {
        return align;
      },
      set textAlign(value: string) {
        align = value;
      },
      fillStyle: '#000',
      strokeStyle: '#000',
      lineWidth: 1,
      measureText: (text: string) => ({
        width: [...text].length * Number(/(\d+)px/.exec(font)?.[1] ?? 10) * 0.6,
      }),
      fillRect: () => {},
      fillText: (text: string, x: number, y: number) =>
        calls.push({ op: 'text', args: [x, y], text, font, align }),
      beginPath: () => calls.push({ op: 'begin', args: [] }),
      moveTo: (x: number, y: number) => calls.push({ op: 'move', args: [x, y] }),
      arcTo: (...args: number[]) => calls.push({ op: 'arc', args }),
      closePath: () => {},
      stroke: () => calls.push({ op: 'stroke', args: [] }),
      getImageData: (_x: number, _y: number, w: number, h: number) => ({
        data: new Uint8ClampedArray(w * h * 4).fill(255),
      }),
    }),
  };
  return canvas;
}

section(
  'the raster painter keeps the group inside the head width and wraps long identifiers',
  () => {
    const dpm = 180 / 25.4;
    const paint = (
      layoutPatch: Partial<typeof DEFAULT_RECEIPT_HEADER_LAYOUT>,
      orderNumber: string,
    ) => {
      const calls: Call[] = [];
      const result = paintHeaderRaster(
        {
          version: 1,
          requestId: 'h',
          text: 'x',
          widthDots: 470,
          maxBandHeight: 200,
          direction: 'ltr',
          style: 'normal',
          financial: false,
          maxLines: 256,
          header: {
            kind: 'group',
            layout: { ...DEFAULT_RECEIPT_HEADER_LAYOUT, ...layoutPatch },
            dotsPerMm: dpm,
            tableLabel: 'โต๊ะ',
            tableName: '04',
            orderNumber,
            invoiceNumber: 'INV-20261127-0004',
            dateText: '27 พ.ย. 2569 14:03',
          },
        },
        () => fakeCanvas(calls),
      );
      return { calls, result };
    };
    const { calls, result } = paint({}, 'ORD-20261125-0002');
    assertOrThrow(result.ok, 'paints');
    assertOrThrow(
      calls.some((c) => c.op === 'stroke'),
      'draws the table frame',
    );
    assertOrThrow(
      calls.some((c) => c.op === 'arc' && c.args[4] > 0),
      'rounded corners',
    );
    const texts = calls.filter((c) => c.op === 'text');
    assertEqualOrThrow(
      texts
        .map((c) => c.text)
        .join('|')
        .includes('ORD-20261125-0002'),
      true,
      'order number whole',
    );
    const noFrame = paint({ tableBorder: false }, 'ORD-1');
    assertOrThrow(!noFrame.calls.some((c) => c.op === 'stroke'), 'hidden border draws no frame');
    const long = paint({ ordPt: 16 }, 'ORD-20261125-0002-EXTRA-LONG-IDENTIFIER');
    const longTexts = long.calls.filter((c) => c.op === 'text' && c.align === 'left');
    assertOrThrow(longTexts.length > 3, 'a long order number wraps onto more lines');
    assertEqualOrThrow(
      longTexts
        .map((c) => c.text)
        .join('')
        .replace(/\s/g, '')
        .includes('ORD-20261125-0002-EXTRA-LONG-IDENTIFIER'),
      true,
      'every character of the long order number is printed',
    );
    for (const c of longTexts) {
      const px = Number(/(\d+)px/.exec(c.font ?? '')?.[1]);
      const w = [...(c.text ?? '')].length * px * 0.6;
      assertOrThrow(c.args[0] + w <= 470 + 0.5, `"${c.text}" ends inside the head width`);
    }
    const right = paint({ groupAlign: 'right', groupOffsetMm: 10 }, 'ORD-1');
    const frameStart = right.calls.find((c) => c.op === 'move')!.args[0];
    assertOrThrow(
      frameStart >= 0 && frameStart < 470,
      'a right shift past the edge is clamped inside',
    );
  },
);

console.log('receipt header layout: all checks passed');

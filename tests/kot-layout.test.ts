/**
 * Kitchen ticket layouts: presets, normalisation, size mapping, width warnings, and the ticket the
 * renderer builds from a layout. A printer without a layout keeps the built-in ticket.
 */
import assert from 'node:assert/strict';
import {
  applyKotLayoutPreset,
  detectKotLayoutPreset,
  kotElementSize,
  kotLayoutError,
  kotLayoutPreset,
  kotLayoutWarnings,
  normalizeKotLayout,
  parsePrinterKotLayoutMap,
} from '../shared/print/kot-layout';
import { kotLayoutSample, KOT_LAYOUT_SAMPLES } from '../shared/print/kot-layout-samples';
import { isRasterRenderRequest } from '../shared/print/raster';
import { renderKotViaDocument } from '../main/printers/document-kot';
import { buildEscPos } from '../main/printers/formatting-helpers';
import { GENERIC_THERMAL_CAPABILITIES } from '../shared/print/thermal-capabilities';

const capabilities = {
  ...GENERIC_THERMAL_CAPABILITIES,
  raster: {
    ...GENERIC_THERMAL_CAPABILITIES.raster,
    enabled: true,
    widthDots: 512,
    dotsPerMm: 180 / 25.4,
  },
};
const baseOptions = {
  columns: 42,
  language: 'en',
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
  capabilities,
};
const createdAt = '2026-12-05 10:30:00';

// Presets carry the sizes the kitchen asked for.
const a = kotLayoutPreset('A');
assert.deepEqual(
  [
    a.typography.table.fontSize,
    a.typography.item.fontSize,
    a.typography.quantity.fontSize,
    a.typography.note.fontSize,
    a.typography.metadata.fontSize,
    a.layout.itemSpacing,
  ],
  [24, 18, 20, 14, 11, 4],
  'preset A sizes',
);
const b = kotLayoutPreset('B');
assert.deepEqual(
  [b.typography.table.fontSize, b.typography.item.fontSize, b.typography.quantity.fontSize],
  [28, 22, 26],
  'preset B sizes',
);
const c = kotLayoutPreset('C');
assert.deepEqual(
  [c.typography.table.fontSize, c.typography.item.fontSize, c.layout.itemSpacing],
  [36, 28, 12],
  'preset C sizes',
);
assert.equal(c.typography.quantity.bold, true, 'preset C prints the quantity bold');
assert.equal(a.typography.item.bold && b.typography.item.bold, true, 'item names are bold');
for (const preset of ['A', 'B', 'C'] as const) {
  assert.equal(detectKotLayoutPreset(kotLayoutPreset(preset)), preset, `${preset} is detected`);
}

// Editing a preset value turns it into a custom layout; a preset keeps the chosen details.
const edited = normalizeKotLayout({
  ...b,
  typography: { ...b.typography, item: { ...b.typography.item, fontSize: 25 } },
});
assert.equal(edited.preset, 'custom', 'a changed size is a custom layout');
const withDetails = {
  ...b,
  visibility: { ...b.visibility, staff: true, station: false },
  footer: { ...b.footer, totalQuantity: true },
};
const switched = applyKotLayoutPreset(withDetails, 'C');
assert.equal(switched.typography.table.fontSize, 36, 'the preset sets the sizes');
assert.equal(switched.visibility.staff, true, 'the preset keeps the visible details');
assert.equal(switched.visibility.station, false);
assert.equal(switched.footer.totalQuantity, true, 'the preset keeps the footer');

// Stored layouts are completed and clamped, and unknown fields survive.
const odd = normalizeKotLayout({
  typography: { table: { fontSize: 99, extra: 'x' }, item: { fontSize: 2 } },
  layout: { separator: 'wavy', itemSpacing: -5 },
  futureField: { keep: true },
});
assert.equal(odd.typography.table.fontSize, 40, 'too large a table size is clamped');
assert.equal(odd.typography.item.fontSize, 14, 'too small an item size is clamped');
assert.equal(odd.layout.separator, 'none', 'an unknown separator falls back');
assert.equal(odd.layout.itemSpacing, 0, 'spacing is never negative');
assert.deepEqual(odd.futureField, { keep: true }, 'unknown fields are kept');
assert.equal((odd.typography.table as Record<string, unknown>).extra, 'x');
assert.equal(normalizeKotLayout(normalizeKotLayout(odd)).typography.table.fontSize, 40);
assert.deepEqual(
  JSON.parse(JSON.stringify(normalizeKotLayout(odd))),
  JSON.parse(JSON.stringify(odd)),
  'normalising twice changes nothing',
);
assert.equal(kotLayoutError({ schemaVersion: 1 }), 'schemaVersion must be 2');
assert.equal(kotLayoutError([]), 'layout must be an object');
assert.deepEqual(parsePrinterKotLayoutMap('not json'), {}, 'a broken setting means no layouts');
assert.equal(
  parsePrinterKotLayoutMap(JSON.stringify({ p1: b, p2: 'junk' })).p1.preset,
  'B',
  'stored printers keep their layout; junk entries are skipped',
);

// Sizes map to the printer: 96 logical px per inch, double height in text mode from 1.5x.
const dotsPerMm = 180 / 25.4;
assert.equal(kotElementSize(24, dotsPerMm).targetDots, 45, '24 px is 45 dots at 180 DPI');
assert.equal(kotElementSize(24, dotsPerMm).doubleHeight, true);
assert.equal(kotElementSize(11, dotsPerMm).doubleHeight, false);
assert.equal(kotElementSize(40, 8).textScale <= 4, true, 'raster scale stays in range');
assert.equal(kotElementSize(10, 8).textScale >= 0.5, true);

// Width checks warn rather than cut text.
const huge = normalizeKotLayout({
  ...c,
  typography: { ...c.typography, item: { ...c.typography.item, fontSize: 32 } },
});
const warnings = kotLayoutWarnings(
  huge,
  { widthDots: 384, dotsPerMm: 8, raster: false },
  { tableName: 'Table Garden Terrace 12' },
);
assert.ok(
  warnings.some((w) => w.code === 'item-too-large'),
  'big text on 58 mm warns',
);
assert.ok(
  warnings.some((w) => w.code === 'table-wraps'),
  'a long table name warns',
);
assert.ok(
  warnings.some((w) => w.code === 'text-mode-approximate'),
  'text mode approximates',
);
assert.deepEqual(
  kotLayoutWarnings(b, { widthDots: 512, dotsPerMm, raster: true }, { tableName: '12' }),
  [],
  'the standard preset fits an 80 mm head',
);

// Without a layout the renderer output is unchanged.
const sample = kotLayoutSample('modifiers', 'en', createdAt);
const builtIn = renderKotViaDocument(sample.order, sample.items, 'Kitchen', baseOptions);
const builtInAgain = renderKotViaDocument(sample.order, sample.items, 'Kitchen', {
  ...baseOptions,
  layout: null,
});
assert.deepEqual(builtInAgain.lines, builtIn.lines, 'no layout prints the built-in ticket');
assert.ok(builtIn.rasterGroups.every((group) => !group.forceRaster));

// A layout drives sizes, raster grouping, spacing, and the footer.
const layout = normalizeKotLayout({
  ...b,
  layout: { ...b.layout, separator: 'dashed', lineSpacing: 2 },
  footer: { itemCount: true, totalQuantity: true, repeatTable: true, endLine: true },
  typography: { ...b.typography, note: { ...b.typography.note, style: 'inverse' } },
});
const multi = kotLayoutSample('multi', 'en', createdAt);
const ticket = renderKotViaDocument(multi.order, multi.items, 'Kitchen', {
  ...baseOptions,
  layout,
});
const text = ticket.lines.join('\n');
assert.ok(ticket.rasterGroups.length >= multi.items.length + 2, 'header, rows, and footer groups');
assert.ok(
  ticket.rasterGroups.every((group) => group.forceRaster && group.exactSize),
  'layout rows always print as raster at their exact size',
);
assert.ok(ticket.rasterGroups.every((group) => (group.lineSpacingDots ?? 0) > 0));
const firstRow = ticket.rasterGroups.find((group) => group.groupId === 'kot-items-row-0')!;
const itemLayout = firstRow.sourceLayouts?.[0];
assert.equal(itemLayout?.kind, 'kot-item', 'the item row pairs quantity and name');
assert.equal(itemLayout?.columns[0].text, '2x');
assert.equal(
  itemLayout?.columns[0].textScale,
  kotElementSize(26, dotsPerMm).textScale,
  'the quantity has its own size',
);
assert.equal(itemLayout?.columns[1].textScale, kotElementSize(22, dotsPerMm).textScale);
assert.ok(text.includes('{FEED_DOTS:'), 'item spacing feeds by dots');
assert.ok(text.includes('- - -'), 'dashed separators between items');
assert.ok(text.includes('Items: 4') && text.includes('Total qty: 8'), 'the footer counts');
assert.equal(
  ticket.lines.filter((line) => line.includes('Table') && line.includes('12')).length,
  2,
  'the table repeats at the bottom',
);
for (const group of ticket.rasterGroups) {
  assert.equal(group.sourceLines?.length, group.sourceControlLines?.length);
}

// Hidden details stay off the ticket, but the kitchen can still match it.
const hidden = renderKotViaDocument(multi.order, multi.items, 'Kitchen', {
  ...baseOptions,
  layout: normalizeKotLayout({
    ...b,
    visibility: { ...b.visibility, table: false, station: false, orderTime: false },
  }),
});
const hiddenText = hidden.lines.join('\n');
assert.ok(!hiddenText.includes('Station'), 'the station can be hidden');
assert.ok(hiddenText.includes('A-1024'), 'a hidden table leaves the order number as the title');
assert.ok(hiddenText.includes('Pad Thai'), 'item names always print');

// Notes and options always print, with the chosen note style.
const notes = kotLayoutSample('notes', 'en', createdAt);
const noted = renderKotViaDocument(notes.order, notes.items, 'Kitchen', {
  ...baseOptions,
  layout: normalizeKotLayout({ ...b, visibility: { ...b.visibility, customer: false } }),
});
assert.ok(noted.lines.join('\n').includes('Not spicy'), 'item notes print');
assert.ok(noted.lines.join('\n').includes('allergic to peanuts'), 'order notes print');
const inverse = ticket.rasterGroups.length > 0;
assert.ok(inverse);
const notedInverse = renderKotViaDocument(notes.order, notes.items, 'Kitchen', {
  ...baseOptions,
  layout,
});
assert.ok(
  notedInverse.rasterGroups.some((group) =>
    group.sourceStyles?.some((styles) => styles?.includes('inverse')),
  ),
  'an inverse note style reaches the raster row',
);

// Quantity on the right keeps the name first.
const right = renderKotViaDocument(multi.order, multi.items, 'Kitchen', {
  ...baseOptions,
  layout: normalizeKotLayout({
    ...b,
    typography: { ...b.typography, quantity: { ...b.typography.quantity, position: 'right' } },
  }),
});
const rightRow = right.rasterGroups.find((group) => group.groupId === 'kot-items-row-0')!;
assert.equal(rightRow.sourceLayouts?.[0]?.columns[0].align, 'right');
assert.ok(right.lines.some((line) => /Pad Thai with Prawns +2x/.test(line)));

// Every sample renders with and without a layout.
for (const kind of KOT_LAYOUT_SAMPLES) {
  for (const language of ['en', 'th']) {
    const data = kotLayoutSample(kind, language, createdAt);
    assert.ok(
      renderKotViaDocument(data.order, data.items, 'Kitchen', { ...baseOptions, layout: c }).lines
        .length > 4,
      `${kind} ${language} renders`,
    );
  }
}
const cancel = kotLayoutSample('cancel', 'en', createdAt);
assert.ok(
  renderKotViaDocument(cancel.order, cancel.items, 'Kitchen', { ...baseOptions, layout: b })
    .lines.join('\n')
    .includes('ITEMS CANCELLED'),
  'change tickets keep their banner with a layout',
);

// The printer feeds spacing lines by dots, and the raster contract accepts the new rows.
assert.equal(
  buildEscPos(['{FEED_DOTS:12}'], false, { columns: 42 }).toString('hex'),
  '1b4a0c',
  'a dot feed is ESC J',
);
const request = {
  version: 1,
  requestId: 'kot-1',
  text: '2x  Pad Thai',
  widthDots: 512,
  maxBandHeight: 200,
  direction: 'ltr',
  align: 'right',
  style: 'normal',
  styles: ['bold', 'inverse'],
  textScale: 3.5,
  lineSpacingDots: 4,
  financial: false,
  maxLines: 256,
  layout: {
    kind: 'kot-item',
    columns: [
      { text: '2x', align: 'left', textScale: 2, bold: true },
      { text: 'Pad Thai', align: 'left', textScale: 1.5 },
    ],
  },
};
assert.equal(isRasterRenderRequest(request), true, 'a kot-item raster row is valid');
assert.equal(isRasterRenderRequest({ ...request, textScale: 5 }), false, 'scale is bounded');
assert.equal(
  isRasterRenderRequest({ ...request, textScale: 0.4 }),
  false,
  'scale has a lower bound',
);
assert.equal(isRasterRenderRequest({ ...request, wrap: 'word' }), true, 'word wrap is valid');
assert.equal(isRasterRenderRequest({ ...request, wrap: 'line' }), false, 'wrap is a closed set');

console.log('KOT layout: all checks passed.');

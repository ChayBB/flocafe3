/** PrintDocument v1 kitchen order ticket renderer; maps KotDocument onto ESC/POS token-line layout. */

import { parseDbTimestamp } from '../db';
import { WEIGHT_PENDING_NOTE } from '../lib/weight-pending';
import { printLabel } from '../print/print-labels.generated';
import type { PrintConceptId } from '../../shared/print/concepts';
import type { PrinterCutMode } from './profiles';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import type { RasterSemanticLineGroup } from '../../shared/print/raster';
import type { KotTicketKind } from '../../shared/print/document';
import type { RasterStyle, RasterTextLayout } from '../../shared/print/raster';
import {
  formatKotQuantity,
  kotElementSize,
  kotPxToDots,
  type KotAlignment,
  type KotElementSize,
  type KotItemOptions,
  type KotLayoutConfig,
} from '../../shared/print/kot-layout';
import { ticketItemLine } from '../../shared/item-line';
import {
  buildEscPos,
  parseVariantSelection,
  pushWrapped,
  pushWrappedShapedLine,
  truncate,
  truncateShapedLine,
  type PrintWarning,
} from './formatting-helpers';
import {
  GENERIC_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  mergeThermalCapabilities,
  thermalTextFallback,
} from '../../shared/print/thermal-capabilities';
import { detectPrintLanguageDirection } from './document-classic';
import { displayCellWidth } from '../../shared/print/width';
import {
  buildKotDocument,
  isKotItemPending,
  kotTicketTime,
  type DirectionalText,
  type KotDocument,
  type KotDocumentBlock,
  type KotHeaderBlock,
  type KotItemsBlock,
  type KotPrintData,
  type PrintContext,
  type SemanticLabel,
} from '../../shared/print';

// Normalization (caller-side, main-process layer).

/** An order item row as loaded from the database or a sample. */
type KotSourceRow = Record<string, unknown>;

function kotTicketKindOf(order: { kot_ticket_kind?: unknown } | null | undefined) {
  const kind = order?.kot_ticket_kind;
  return kind === 'cancel' || kind === 'takeaway' ? (kind as KotTicketKind) : null;
}

/** The rows a ticket prints: every given item on a change ticket, otherwise the pending ones. */
export function buildKotTicketItems<T extends KotSourceRow>(
  order: { kot_ticket_kind?: unknown } | null | undefined,
  items: readonly T[],
): T[] {
  if (!Array.isArray(items)) return [];
  return kotTicketKindOf(order)
    ? [...items]
    : items.filter((item) => isKotItemPending(item?.status));
}

/** Normalize raw order/items/station rows into an authoritative KOT snapshot. */
export function buildKotPrintData(order: any, items: any[], stationName: string): KotPrintData {
  const ticketKind = kotTicketKindOf(order);
  const ticketItems = buildKotTicketItems(order, items);
  return {
    stationName: String(stationName ?? ''),
    ...(ticketKind ? { ticketKind } : {}),
    ...(typeof order?.show_large_order_number === 'boolean'
      ? { showLargeOrderNumber: order.show_large_order_number }
      : {}),
    order: {
      orderNumber: String(order?.order_number ?? ''),
      createdAt: kotTicketTime(order?.created_at, ticketItems),
      tableName: String(order?.table?.name ?? ''),
      orderType: String(order?.type ?? '').trim(),
      customerName: String(order?.customer?.name ?? order?.customer_name ?? '').trim(),
      orderNotes:
        [order?.special_instructions, order?.order_notes, order?.orderNotes, order?.notes]
          .find((val: unknown) => typeof val === 'string' && val.trim().length > 0)
          ?.trim() ?? '',
    },
    items: ticketItems.map((item: any) => {
      const addons = parseKotAddons(item?.addons).map((addon) => ({
        name: String(addon?.name ?? ''),
        ...(typeof addon?.quantity === 'number' &&
        Number.isFinite(addon.quantity) &&
        addon.quantity > 0
          ? { quantity: addon.quantity }
          : {}),
      }));
      const line = ticketItemLine(
        String(item?.product_name ?? ''),
        parseVariantSelection(item?.variant_selection),
        addons,
        String(item?.special_instructions ?? ''),
      );
      return {
        productName: line.name,
        quantity: Number(item?.quantity) || 0,
        addons: line.joinsOptions ? [] : addons,
        specialInstructions: line.instructions,
      };
    }),
  };
}

function parseKotAddons(value: unknown): Array<{ name: string; quantity?: number }> {
  let candidates = value;
  if (typeof value === 'string') {
    try {
      candidates = JSON.parse(value);
    } catch {
      candidates = null;
    }
  }
  if (!Array.isArray(candidates)) return [];
  return candidates.filter(
    (addon): addon is { name: string; quantity?: number } =>
      Boolean(addon) &&
      typeof addon === 'object' &&
      typeof (addon as { name?: unknown }).name === 'string',
  );
}

/** Build PrintContext for a kitchen ticket using pre-resolved language policy. */
export function buildKotPrintContext(opts: {
  columns: number;
  /** KOT label language (already resolved from the kitchen policy). */
  language: string;
  /** Store timezone for business-local ticket time formatting. */
  timezone?: string;
}): PrintContext {
  return {
    columns: opts.columns,
    languages: [opts.language],
    baseDirection: detectPrintLanguageDirection(opts.language),
    locale: 'en-US',
    currency: '',
    currencySymbol: '',
    trimDecimals: false,
    ...(opts.timezone !== undefined ? { timezone: opts.timezone } : {}),
    resolveLabel: (conceptId, language) => printLabel(language, conceptId as PrintConceptId),
  };
}

// Document to KOT ESC/POS token lines.

/** Renderer options: physical/locale presentation only, no business data. */
export interface KotDocumentRenderOptions {
  readonly columns: number;
  readonly language: string;
  readonly locale?: string;
  readonly timezone?: string;
  readonly useUnicode: boolean;
  readonly arabicShaping: boolean;
  readonly cutMode: PrinterCutMode;
  readonly capabilities?: ThermalPrinterCapabilities;
  readonly rasterGroups?: RasterSemanticLineGroup[];
  /** The printer's saved layout; without one the built-in ticket prints. */
  readonly layout?: KotLayoutConfig | null;
  readonly staffName?: string;
  readonly printedAt?: Date;
  /** 1 or more for items ordered after the first round; shown as "add-on order #N". */
  readonly addOnRound?: number;
  /** The same items already printed on this station. */
  readonly reprint?: boolean;
  /** A heading per item row, when the layout sorts by category; null keeps the previous group. */
  readonly categoryHeadings?: readonly (string | null)[];
}

/** Typed accessor for one block kind within a KOT document. */
function kotBlock<K extends KotDocumentBlock['kind']>(
  document: KotDocument,
  kind: K,
): Extract<KotDocumentBlock, { kind: K }> | undefined {
  return document.blocks.find(
    (block): block is Extract<KotDocumentBlock, { kind: K }> => block.kind === kind,
  );
}

function labelOf(label: SemanticLabel): string {
  return label.primary;
}

/** Interpolate the ICU {name} placeholder of pos.tableLabel inline (#440). */
function formatTableLabel(label: SemanticLabel, tableName: string): string {
  return labelOf(label)
    .replace(/[:：](?=\s*\{name\})/, '')
    .replace('{name}', () => tableName);
}

// Use localized header metadata if supported; fallback to ASCII labels.
const UNSUPPORTED_METADATA_PLACEHOLDER = '[UNSUPPORTED]';
function thermalSafeText(
  value: string,
  fallback: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const merged = mergeThermalCapabilities(
    capabilities ?? GENERIC_THERMAL_CAPABILITIES,
    arabicShaping,
  );
  if (merged.raster.enabled === true && !isThermalTextRepresentable(value, merged)) return value;
  return thermalTextFallback(value, fallback, merged);
}

function thermalSafeMetadataValue(
  value: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  return thermalSafeText(
    value,
    UNSUPPORTED_METADATA_PLACEHOLDER,
    language,
    arabicShaping,
    capabilities,
  );
}

function formatOrderNumberLabel(
  label: SemanticLabel,
  orderNumber: string,
  language: string,
  arabicShaping: boolean,
  capabilities?: ThermalPrinterCapabilities,
): string {
  const localized = labelOf(label).replace('{number}', orderNumber);
  const fallbackOrderNumber = thermalSafeMetadataValue(
    orderNumber,
    language,
    arabicShaping,
    capabilities,
  );
  return thermalSafeText(
    localized,
    `Order #${fallbackOrderNumber}`,
    language,
    arabicShaping,
    capabilities,
  );
}

function kotHeaderLines(
  header: KotHeaderBlock,
  options: KotDocumentRenderOptions,
  sourceLines?: string[],
  sourceControlLines?: string[],
): string[] {
  const cols = options.columns;
  const lines: string[] = [];
  const tzOptions = {
    hourCycle: 'h23' as const,
    ...(options.timezone ? { timeZone: options.timezone } : {}),
  };
  const station = thermalSafeText(
    `${labelOf(header.stationLabel)}: ${header.stationName.text}`,
    `Station: ${thermalSafeMetadataValue(header.stationName.text, options.language, options.arabicShaping, options.capabilities)}`,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  const table = header.table
    ? thermalSafeText(
        formatTableLabel(header.table.label, header.table.name.text),
        `Table ${thermalSafeMetadataValue(header.table.name.text, options.language, options.arabicShaping, options.capabilities)}`,
        options.language,
        options.arabicShaping,
        options.capabilities,
      )
    : null;
  const time = parseDbTimestamp(header.timestamp.text).toLocaleTimeString(
    (options.locale ?? 'en-US') + '-u-nu-latn',
    tzOptions,
  );
  const timeLine = thermalSafeText(
    `${labelOf(header.timeLabel)}: ${time}`,
    `Time: ${parseDbTimestamp(header.timestamp.text).toLocaleTimeString('en-US-u-nu-latn', tzOptions)}`,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );

  const orderNumber = formatOrderNumberLabel(
    header.orderNumberLabel,
    header.orderNumber.text,
    options.language,
    options.arabicShaping,
    options.capabilities,
  );
  // Without a table the order number is the only way the kitchen can match the ticket.
  const title = table && header.table ? table : orderNumber;
  if (header.ticketBanner) {
    const notice = thermalSafeText(
      labelOf(header.ticketBanner),
      header.ticketBanner.conceptId
        ? printLabel('en', header.ticketBanner.conceptId as PrintConceptId)
        : 'NOTICE',
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    lines.push(
      '{CENTER}{DOUBLE_HEIGHT}{BOLD}' +
        truncateShapedLine(
          `*** ${notice} ***`,
          cols,
          options.arabicShaping,
          options.language,
          options.capabilities,
        ) +
        '{/BOLD}{/DOUBLE_HEIGHT}{/CENTER}',
    );
    sourceLines?.push(`*** ${labelOf(header.ticketBanner)} ***`);
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  lines.push(
    '{CENTER}{DOUBLE_HEIGHT}{BOLD}' +
      truncateShapedLine(
        title,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ) +
      '{/BOLD}{/DOUBLE_HEIGHT}{/CENTER}',
  );
  sourceLines?.push(
    table && header.table
      ? formatTableLabel(header.table.label, header.table.name.text)
      : labelOf(header.orderNumberLabel).replace('{number}', header.orderNumber.text),
  );
  sourceControlLines?.push(lines.at(-1) ?? '');
  lines.push(
    truncateShapedLine(
      `${station} | ${timeLine}`,
      cols,
      options.arabicShaping,
      options.language,
      options.capabilities,
    ),
  );
  sourceLines?.push(
    `${labelOf(header.stationLabel)}: ${header.stationName.text} | ${labelOf(header.timeLabel)}: ${time}`,
  );
  sourceControlLines?.push(lines.at(-1) ?? '');
  if (header.customer) {
    const customer = thermalSafeText(
      `${labelOf(header.customer.label)}: ${header.customer.name.text}`,
      `Customer: ${thermalSafeMetadataValue(header.customer.name.text, options.language, options.arabicShaping, options.capabilities)}`,
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    lines.push(
      truncateShapedLine(
        customer,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
      ),
    );
    sourceLines?.push(`${labelOf(header.customer.label)}: ${header.customer.name.text}`);
    sourceControlLines?.push(lines.at(-1) ?? '');
  }
  if (header.orderNotes) {
    const noteLabel = thermalSafeText(
      labelOf(header.orderNotes.label),
      'Note',
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    const noteText = `${noteLabel}: ${header.orderNotes.text.text}`;
    const wrapped: string[] = [];
    pushWrapped(wrapped, noteText, Math.max(1, cols - 6), options.language, options.capabilities);
    wrapped.forEach((text, index) => {
      lines.push(
        '{DOUBLE_HEIGHT}{BOLD}' + (index === 0 ? '!! ' : '   ') + text + '{/BOLD}{/DOUBLE_HEIGHT}',
      );
      sourceLines?.push((index === 0 ? '!! ' : '   ') + text);
      sourceControlLines?.push(lines.at(-1) ?? '');
    });
  }
  return lines;
}

/** The kitchen's "waiting for weight" marker prints 30% larger on raster tickets. */
const WEIGHT_PENDING_TEXT_SCALE = 1.3;

function kotItemLines(
  row: KotItemsBlock['rows'][number],
  cols: number,
  arabicShaping: boolean,
  language: string,
  capabilities?: ThermalPrinterCapabilities,
  sourceLines?: string[],
  sourceControlLines?: string[],
  sourceTextScales?: (number | undefined)[],
): string[] {
  const lines: string[] = [];
  const itemPrefix = row.quantity + 'x  ';
  const itemIndent = ' '.repeat(displayCellWidth(itemPrefix));
  const nameStart = lines.length;
  pushWrappedShapedLine(
    lines,
    row.name.text,
    Math.max(1, cols - displayCellWidth(itemPrefix)),
    arabicShaping,
    language,
    capabilities,
    (segment, index) =>
      '{DOUBLE_HEIGHT}{BOLD}' +
      (index === 0 ? itemPrefix : itemIndent) +
      segment +
      '{/BOLD}{/DOUBLE_HEIGHT}',
  );
  sourceLines?.push(`${row.quantity}x  ${row.name.text}`);
  sourceControlLines?.push(lines[nameStart] ?? '');
  for (const addon of row.addons) {
    const quantity = addon.quantity ?? 1;
    const quantitySuffix = quantity > 1 ? ` x${quantity}` : '';
    const name = truncate(
      addonName(addon),
      Math.max(1, cols - 4 - displayCellWidth(quantitySuffix)),
      language,
      capabilities,
    );
    const addonLine = '  + ' + name + quantitySuffix;
    lines.push(addonLine);
    sourceLines?.push(`  + ${addon.text}${quantitySuffix}`);
    sourceControlLines?.push(addonLine);
  }
  if (row.specialInstructions) {
    const noteParts = row.specialInstructions.text.split(' | ');
    const awaitingWeight = noteParts.some((part) => part.trim() === WEIGHT_PENDING_NOTE);
    const note = awaitingWeight
      ? noteParts
          .filter((part) => part.trim() !== WEIGHT_PENDING_NOTE)
          .join(' | ')
          .trim()
      : row.specialInstructions.text;
    if (awaitingWeight) {
      lines.push('  >> ' + WEIGHT_PENDING_NOTE);
      sourceLines?.push('  >> ' + WEIGHT_PENDING_NOTE);
      sourceControlLines?.push(lines.at(-1) ?? '');
      if (sourceTextScales) sourceTextScales[sourceLines!.length - 1] = WEIGHT_PENDING_TEXT_SCALE;
    }
    if (note) {
      const commentStart = lines.length;
      pushWrappedShapedLine(
        lines,
        note,
        Math.max(1, cols - 5),
        arabicShaping,
        language,
        capabilities,
        (segment, index) => (index === 0 ? '  >> ' : '     ') + segment,
      );
      sourceLines?.push('  >> ' + note);
      sourceControlLines?.push(lines[commentStart] ?? '');
    }
  }
  return lines;
}

function addonName(addon: DirectionalText): string {
  return addon.text;
}

/** Map a KotDocument onto the legacy KOT token-line layout. */
export function renderKotDocumentToLines(
  document: KotDocument,
  options: KotDocumentRenderOptions,
): string[] {
  if (options.layout) return renderKotDocumentWithLayout(document, options, options.layout);
  const lines: string[] = [];

  const header = kotBlock(document, 'kot-header');
  const items = kotBlock(document, 'kot-items');
  const cols = options.columns;
  const bar = '='.repeat(cols);

  lines.push('{INIT}');
  if (header) {
    const headerStart = lines.length;
    const headerSourceLines: string[] = [];
    const headerSourceControlLines: string[] = [];
    lines.push(...kotHeaderLines(header, options, headerSourceLines, headerSourceControlLines));
    options.rasterGroups?.push({
      groupId: 'kot-header',
      lineIndex: headerStart,
      lineCount: lines.length - headerStart,
      sourceLines: headerSourceLines,
      sourceControlLines: headerSourceControlLines,
    });
  }
  lines.push(bar);

  if (items) {
    for (const [rowIndex, row] of items.rows.entries()) {
      const rowStart = lines.length;
      const sourceLines: string[] = [];
      const sourceControlLines: string[] = [];
      const sourceTextScales: (number | undefined)[] = [];
      const rowLines = kotItemLines(
        row,
        cols,
        options.arabicShaping,
        options.language,
        options.capabilities,
        sourceLines,
        sourceControlLines,
        sourceTextScales,
      );
      lines.push(...rowLines);
      if (options.rasterGroups) {
        const group = {
          groupId: `kot-items-row-${rowIndex}`,
          lineIndex: rowStart,
          lineCount: lines.length - rowStart,
        };
        options.rasterGroups.push({
          ...group,
          sourceLines,
          sourceControlLines,
          ...(sourceTextScales.length > 0
            ? { sourceTextScales: Array.from(sourceTextScales) }
            : {}),
        });
      }
    }
  }

  lines.push(bar);
  lines.push('{CUT}');

  return lines;
}

// Configured layout: per-element sizes, spacing, and visible details.

interface KotLayoutRow {
  readonly lines: string[];
  readonly source: string[];
  readonly control: string[];
  readonly scales: (number | undefined)[];
  readonly aligns: (KotAlignment | undefined)[];
  readonly styles: (RasterStyle[] | undefined)[];
  readonly layouts: (RasterTextLayout | undefined)[];
}

interface KotLayoutText {
  readonly size: KotElementSize;
  readonly bold: boolean;
  readonly alignment?: KotAlignment;
  readonly styles?: RasterStyle[];
  readonly prefix?: string;
}

const newLayoutRow = (): KotLayoutRow => ({
  lines: [],
  source: [],
  control: [],
  scales: [],
  aligns: [],
  styles: [],
  layouts: [],
});

/** Text-mode tokens for one line, with right alignment done by padding. */
function layoutLine(segment: string, text: KotLayoutText, cols: number): string {
  const open =
    (text.alignment === 'center' ? '{CENTER}' : '') +
    (text.size.doubleHeight ? '{DOUBLE_HEIGHT}' : '') +
    (text.bold ? '{BOLD}' : '');
  const close =
    (text.bold ? '{/BOLD}' : '') +
    (text.size.doubleHeight ? '{/DOUBLE_HEIGHT}' : '') +
    (text.alignment === 'center' ? '{/CENTER}' : '');
  const padded =
    text.alignment === 'right'
      ? ' '.repeat(Math.max(0, cols - displayCellWidth(segment))) + segment
      : segment;
  return open + padded + close;
}

function pushLayoutText(
  row: KotLayoutRow,
  value: string,
  text: KotLayoutText,
  options: KotDocumentRenderOptions,
  layout?: RasterTextLayout,
): void {
  const prefix = text.prefix ?? '';
  const indent = ' '.repeat(displayCellWidth(prefix));
  const start = row.lines.length;
  pushWrappedShapedLine(
    row.lines,
    value,
    Math.max(1, options.columns - displayCellWidth(prefix)),
    options.arabicShaping,
    options.language,
    options.capabilities,
    (segment, index) =>
      layoutLine((index === 0 ? prefix : indent) + segment, text, options.columns),
  );
  row.source.push(prefix + value);
  row.control.push(row.lines[start] ?? '');
  row.scales.push(text.size.textScale);
  row.aligns.push(text.alignment);
  row.styles.push(text.styles && text.styles.length > 0 ? text.styles : undefined);
  row.layouts.push(layout);
}

function commitLayoutRow(
  lines: string[],
  row: KotLayoutRow,
  groupId: string,
  options: KotDocumentRenderOptions,
  lineSpacingDots: number,
): void {
  if (row.lines.length === 0) return;
  const lineIndex = lines.length;
  lines.push(...row.lines);
  options.rasterGroups?.push({
    groupId,
    lineIndex,
    lineCount: row.lines.length,
    sourceLines: row.source,
    sourceControlLines: row.control,
    sourceTextScales: row.scales,
    sourceAligns: row.aligns,
    sourceStyles: row.styles,
    sourceLayouts: row.layouts,
    forceRaster: true,
    exactSize: true,
    ...(lineSpacingDots > 0 ? { lineSpacingDots } : {}),
  });
}

function pushFeed(lines: string[], px: number, dotsPerMm: number): void {
  if (px > 0) lines.push(`{FEED_DOTS:${kotPxToDots(px, dotsPerMm)}}`);
}

function separatorLine(kind: KotLayoutConfig['layout']['separator'], cols: number): string | null {
  if (kind === 'dashed') return '- '.repeat(Math.ceil(cols / 2)).slice(0, cols);
  if (kind === 'solid') return '-'.repeat(cols);
  return null;
}

/** The ticket printed with a printer's saved layout. */
function renderKotDocumentWithLayout(
  document: KotDocument,
  options: KotDocumentRenderOptions,
  config: KotLayoutConfig,
): string[] {
  const lines: string[] = ['{INIT}'];
  const header = kotBlock(document, 'kot-header');
  const items = kotBlock(document, 'kot-items');
  const cols = options.columns;
  const dotsPerMm = options.capabilities?.raster?.dotsPerMm ?? 8;
  const t = config.typography;
  const size = (px: number) => kotElementSize(px, dotsPerMm);
  const lineSpacing = kotPxToDots(config.layout.lineSpacing, dotsPerMm);
  const lineGap = config.layout.lineSpacing > 0 ? lineSpacing : 0;
  const tableText: KotLayoutText = {
    size: size(t.table.fontSize),
    bold: t.table.bold,
    alignment: t.table.alignment,
  };
  const metaText: KotLayoutText = { size: size(t.metadata.fontSize), bold: t.metadata.bold };
  const noteStyles: RasterStyle[] =
    t.note.style === 'inverse' ? ['inverse'] : t.note.style === 'border' ? ['boxed'] : [];
  const noteText = (prefix: string): KotLayoutText => ({
    size: size(t.note.fontSize),
    bold: t.note.bold || t.note.style !== 'normal',
    styles: noteStyles,
    prefix,
  });
  const safe = (value: string, fallback: string) =>
    thermalSafeText(value, fallback, options.language, options.arabicShaping, options.capabilities);
  const tzOptions = {
    hourCycle: 'h23' as const,
    ...(options.timezone ? { timeZone: options.timezone } : {}),
  };
  const clock = (date: Date) =>
    date.toLocaleTimeString((options.locale ?? 'en-US') + '-u-nu-latn', tzOptions);
  let titleText = '';

  if (header) {
    const row = newLayoutRow();
    if (options.reprint && config.visibility.reprint) {
      const notice = safe(
        printLabel(options.language, 'print.kot.reprintBanner'),
        printLabel('en', 'print.kot.reprintBanner'),
      );
      pushLayoutText(
        row,
        `*** ${notice} ***`,
        { ...tableText, alignment: 'center', bold: true, styles: ['inverse'] },
        options,
      );
    }
    if (header.ticketBanner) {
      const notice = safe(
        labelOf(header.ticketBanner),
        header.ticketBanner.conceptId
          ? printLabel('en', header.ticketBanner.conceptId as PrintConceptId)
          : 'NOTICE',
      );
      pushLayoutText(
        row,
        `*** ${notice} ***`,
        { ...tableText, alignment: 'center', bold: true },
        options,
      );
    }
    const orderNumber = formatOrderNumberLabel(
      header.orderNumberLabel,
      header.orderNumber.text,
      options.language,
      options.arabicShaping,
      options.capabilities,
    );
    const table =
      header.table && config.visibility.table
        ? safe(
            formatTableLabel(header.table.label, header.table.name.text),
            `Table ${header.table.name.text}`,
          )
        : null;
    // The kitchen must always be able to match the ticket, so the order number replaces a hidden table.
    titleText = table ?? orderNumber;
    pushLayoutText(row, titleText, tableText, options);
    if (options.addOnRound && options.addOnRound > 0 && config.visibility.round) {
      const label = safe(
        printLabel(options.language, 'print.kot.addOnBanner'),
        printLabel('en', 'print.kot.addOnBanner'),
      );
      pushLayoutText(
        row,
        `${label} #${options.addOnRound}`,
        {
          size: size(t.item.fontSize),
          bold: true,
          alignment: tableText.alignment,
          styles: ['boxed'],
        },
        options,
      );
    }
    const details: string[] = [];
    if (table && config.visibility.orderNumber) details.push(orderNumber);
    if (config.visibility.station && header.stationName.text) {
      details.push(`${labelOf(header.stationLabel)}: ${header.stationName.text}`);
    }
    if (config.visibility.orderTime) {
      details.push(
        `${labelOf(header.timeLabel)}: ${clock(parseDbTimestamp(header.timestamp.text))}`,
      );
    }
    if (config.visibility.printTime) {
      details.push(
        `${printLabel(options.language, 'print.kot.printedAt')}: ${clock(options.printedAt ?? new Date())}`,
      );
    }
    if (config.visibility.staff && options.staffName) {
      details.push(`${printLabel(options.language, 'print.kot.staff')}: ${options.staffName}`);
    }
    if (config.visibility.orderType && header.orderType) {
      details.push(`${labelOf(header.orderType.label)}: ${header.orderType.value.text}`);
    }
    if (details.length > 0)
      pushLayoutText(row, safe(details.join(' | '), details.join(' | ')), metaText, options);
    if (config.visibility.customer && header.customer) {
      pushLayoutText(
        row,
        safe(
          `${labelOf(header.customer.label)}: ${header.customer.name.text}`,
          `Customer: ${header.customer.name.text}`,
        ),
        metaText,
        options,
      );
    }
    if (header.orderNotes) {
      const label = safe(labelOf(header.orderNotes.label), 'Note');
      pushLayoutText(row, `${label}: ${header.orderNotes.text.text}`, noteText('!! '), options);
    }
    commitLayoutRow(lines, row, 'kot-header', options, lineGap);
  }
  lines.push('='.repeat(cols));
  pushFeed(lines, config.layout.headerSpacing, dotsPerMm);

  const rows = items?.rows ?? [];
  const separator = separatorLine(config.layout.separator, cols);
  rows.forEach((item, rowIndex) => {
    if (rowIndex > 0) {
      pushFeed(lines, config.layout.itemSpacing, dotsPerMm);
      if (separator) {
        lines.push(separator);
        pushFeed(lines, config.layout.itemSpacing, dotsPerMm);
      }
    }
    const heading = options.categoryHeadings?.[rowIndex];
    if (heading) {
      const headingRow = newLayoutRow();
      pushLayoutText(
        headingRow,
        `[ ${safe(heading, heading)} ]`,
        { size: size(t.note.fontSize), bold: true, styles: ['inverse'] },
        options,
      );
      commitLayoutRow(lines, headingRow, `kot-items-heading-${rowIndex}`, options, lineGap);
      pushFeed(lines, config.layout.itemSpacing, dotsPerMm);
    }
    const row = newLayoutRow();
    const quantity = formatKotQuantity(item.quantity, t.quantity.format);
    const quantitySize = size(t.quantity.fontSize);
    const itemSize = size(t.item.fontSize);
    const nameText: KotLayoutText = { size: itemSize, bold: t.item.bold };
    const right = t.quantity.position === 'right';
    const asciiQuantity = quantity.replace('×', 'x');
    const itemLayout: RasterTextLayout = {
      kind: 'kot-item',
      columns: [
        {
          text: quantity,
          align: right ? 'right' : 'left',
          textScale: quantitySize.textScale,
          bold: t.quantity.bold,
        },
        { text: item.name.text, align: 'left', textScale: itemSize.textScale, bold: t.item.bold },
      ],
    };
    if (right) {
      const start = row.lines.length;
      const nameCols = Math.max(1, cols - displayCellWidth(asciiQuantity) - 1);
      pushWrappedShapedLine(
        row.lines,
        item.name.text,
        nameCols,
        options.arabicShaping,
        options.language,
        options.capabilities,
        (segment, index) =>
          layoutLine(
            index === 0
              ? segment +
                  ' '.repeat(
                    Math.max(1, cols - displayCellWidth(segment) - displayCellWidth(asciiQuantity)),
                  ) +
                  asciiQuantity
              : segment,
            nameText,
            cols,
          ),
      );
      row.source.push(`${item.name.text}  ${quantity}`);
      row.control.push(row.lines[start] ?? '');
      row.scales.push(itemSize.textScale);
      row.aligns.push(undefined);
      row.styles.push(undefined);
      row.layouts.push(itemLayout);
    } else {
      pushLayoutText(
        row,
        item.name.text,
        { ...nameText, prefix: `${asciiQuantity}  ` },
        options,
        itemLayout,
      );
      row.source[row.source.length - 1] = `${quantity}  ${item.name.text}`;
    }
    const indent = ' '.repeat(t.note.indent);
    for (const addon of item.addons) {
      const count = addon.quantity ?? 1;
      pushLayoutText(
        row,
        `${addon.text}${count > 1 ? ` x${count}` : ''}`,
        { size: size(t.note.fontSize), bold: t.note.bold, prefix: `${indent}+ ` },
        options,
      );
    }
    if (item.specialInstructions) {
      const parts = item.specialInstructions.text.split(' | ');
      const awaitingWeight = parts.some((part) => part.trim() === WEIGHT_PENDING_NOTE);
      const note = awaitingWeight
        ? parts
            .filter((part) => part.trim() !== WEIGHT_PENDING_NOTE)
            .join(' | ')
            .trim()
        : item.specialInstructions.text;
      if (awaitingWeight) {
        pushLayoutText(row, WEIGHT_PENDING_NOTE, noteText(`${indent}>> `), options);
      }
      if (note) pushLayoutText(row, note, noteText(`${indent}>> `), options);
    }
    commitLayoutRow(lines, row, `kot-items-row-${rowIndex}`, options, lineGap);
  });

  const footer = config.footer;
  const counts: string[] = [];
  if (footer.itemCount) {
    counts.push(`${printLabel(options.language, 'print.kot.itemCount')}: ${rows.length}`);
  }
  if (footer.totalQuantity) {
    const total = rows.reduce((sum, item) => sum + item.quantity, 0);
    counts.push(`${printLabel(options.language, 'print.kot.totalQuantity')}: ${total}`);
  }
  if (counts.length > 0 || (footer.repeatTable && titleText)) {
    pushFeed(lines, config.layout.footerSpacing, dotsPerMm);
    const row = newLayoutRow();
    if (counts.length > 0)
      pushLayoutText(row, safe(counts.join(' | '), counts.join(' | ')), metaText, options);
    if (footer.repeatTable && titleText) pushLayoutText(row, titleText, tableText, options);
    commitLayoutRow(lines, row, 'kot-footer', options, lineGap);
  }
  if (footer.endLine) lines.push('='.repeat(cols));
  lines.push('{CUT}');
  return lines;
}

// Entry: data -> document -> lines -> bytes.

export interface KotDocumentRenderResult {
  readonly document: KotDocument;
  readonly lines: string[];
  readonly data: Buffer;
  readonly warnings: PrintWarning[];
  readonly rasterGroups: readonly RasterSemanticLineGroup[];
}

export interface KotItemCategory {
  readonly name: string;
  readonly order: number;
}

function printedItemKey(item: KotSourceRow): string {
  const addons = parseKotAddons(item?.addons).map((addon) => [addon.name, addon.quantity ?? 1]);
  return JSON.stringify([
    String(item?.product_name ?? ''),
    JSON.stringify(parseVariantSelection(item?.variant_selection) ?? null),
    addons,
    String(item?.special_instructions ?? '').trim(),
    item?.weight ?? null,
    item?.weight_pending ? 1 : 0,
    String(item?.status ?? ''),
  ]);
}

/**
 * Applies a layout's item options to the ticket rows: identical lines merge into one with the summed
 * quantity, and rows sort by category (stable within a category, uncategorized last).
 */
export function prepareKotLayoutItems<T extends KotSourceRow>(
  items: readonly T[],
  options: KotItemOptions,
  language: string,
  categories: Readonly<Record<string, KotItemCategory>> = {},
): { items: T[]; headings: (string | null)[] } {
  let rows = Array.isArray(items) ? [...items] : [];
  if (options.merge) {
    const merged = new Map<string, T>();
    for (const item of rows) {
      const key = printedItemKey(item);
      const existing = merged.get(key);
      if (existing) {
        (existing as KotSourceRow).quantity =
          (Number(existing.quantity) || 0) + (Number(item?.quantity) || 0);
      } else {
        merged.set(key, { ...item });
      }
    }
    rows = [...merged.values()];
  }
  if (!options.sortByCategory) return { items: rows, headings: rows.map(() => null) };
  const categoryOf = (item: T): KotItemCategory | null => {
    if (typeof item?.kot_category_name === 'string' && item.kot_category_name) {
      return { name: item.kot_category_name, order: Number(item.kot_category_order) || 0 };
    }
    return categories[String(item?.product_id ?? '')] ?? null;
  };
  const keyed = rows.map((item, index) => ({ item, index, category: categoryOf(item) }));
  keyed.sort((a, b) => {
    if (!a.category || !b.category) {
      return (a.category ? 0 : 1) - (b.category ? 0 : 1) || a.index - b.index;
    }
    return (
      a.category.order - b.category.order ||
      a.category.name.localeCompare(b.category.name) ||
      a.index - b.index
    );
  });
  const other = printLabel(language, 'print.kot.otherItems');
  const anyCategory = keyed.some((entry) => entry.category);
  let previous: string | undefined;
  const headings = keyed.map((entry) => {
    if (!options.categoryHeaders || !anyCategory) return null;
    const name = entry.category?.name ?? other;
    if (name === previous) return null;
    previous = name;
    return name;
  });
  return { items: keyed.map((entry) => entry.item), headings };
}

/** Full document-driven KOT pipeline: data -> document -> lines -> bytes. */
export function renderKotViaDocument(
  order: any,
  items: any[],
  stationName: string,
  opts: {
    columns: number;
    /** KOT label language, resolved from `kot_language_policy` by the caller. */
    language: string;
    locale?: string;
    timezone?: string;
    useUnicode: boolean;
    arabicShaping: boolean;
    cutMode: PrinterCutMode;
    capabilities?: import('../../shared/print/thermal-capabilities').ThermalPrinterCapabilities;
    layout?: KotLayoutConfig | null;
    staffName?: string;
    printedAt?: Date;
    addOnRound?: number;
    reprint?: boolean;
    categories?: Readonly<Record<string, KotItemCategory>>;
  },
): KotDocumentRenderResult {
  const prepared = opts.layout
    ? prepareKotLayoutItems(
        buildKotTicketItems(order, items),
        opts.layout.items,
        opts.language,
        opts.categories,
      )
    : null;
  const printData = buildKotPrintData(order, prepared?.items ?? items, stationName);
  const printContext = buildKotPrintContext({
    columns: opts.columns,
    language: opts.language,
    ...(opts.timezone !== undefined ? { timezone: opts.timezone } : {}),
  });
  const document = buildKotDocument(printData, printContext);
  const warnings: PrintWarning[] = [];
  const rasterGroups: RasterSemanticLineGroup[] = [];
  const lines = renderKotDocumentToLines(document, {
    columns: opts.columns,
    language: opts.language,
    ...(opts.locale !== undefined ? { locale: opts.locale } : {}),
    ...(printContext.timezone !== undefined ? { timezone: printContext.timezone } : {}),
    useUnicode: opts.useUnicode,
    arabicShaping: opts.arabicShaping,
    cutMode: opts.cutMode,
    capabilities: opts.capabilities,
    rasterGroups,
    ...(opts.layout ? { layout: opts.layout } : {}),
    ...(opts.staffName ? { staffName: opts.staffName } : {}),
    ...(opts.printedAt ? { printedAt: opts.printedAt } : {}),
    ...(opts.addOnRound ? { addOnRound: opts.addOnRound } : {}),
    ...(opts.reprint ? { reprint: true } : {}),
    ...(prepared ? { categoryHeadings: prepared.headings } : {}),
  });
  const data = buildEscPos(
    lines,
    opts.useUnicode,
    {
      cutMode: opts.cutMode,
      arabicShaping: opts.arabicShaping,
      columns: opts.columns,
      language: opts.language,
      capabilities: opts.capabilities,
    },
    warnings,
  );
  return { document, lines, data, warnings, rasterGroups };
}

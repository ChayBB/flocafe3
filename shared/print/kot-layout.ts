/**
 * Per-printer kitchen ticket layout: presets, typography, spacing, and which details print.
 * A printer with no saved layout keeps the built-in ticket exactly as before.
 */

export const PRINTER_KOT_LAYOUT_SETTING = 'printer_kot_layout';
export const KOT_LAYOUT_SCHEMA_VERSION = 2 as const;

export type KotLayoutPreset = 'A' | 'B' | 'C' | 'custom';
export type KotAlignment = 'left' | 'center' | 'right';
export type KotQuantityPosition = 'left' | 'right';
export type KotQuantityFormat = 'prefix' | 'suffix' | 'times';
export type KotNoteStyle = 'normal' | 'bold' | 'border' | 'inverse';
export type KotSeparator = 'none' | 'dashed' | 'solid';

export interface KotTypography {
  table: { fontSize: number; bold: boolean; alignment: KotAlignment };
  item: { fontSize: number; bold: boolean };
  quantity: {
    fontSize: number;
    bold: boolean;
    position: KotQuantityPosition;
    format: KotQuantityFormat;
  };
  note: { fontSize: number; bold: boolean; style: KotNoteStyle; indent: number };
  metadata: { fontSize: number; bold: boolean };
}

export interface KotLayoutSpacing {
  lineSpacing: number;
  itemSpacing: number;
  headerSpacing: number;
  footerSpacing: number;
  separator: KotSeparator;
}

export interface KotFooter {
  itemCount: boolean;
  totalQuantity: boolean;
  repeatTable: boolean;
  endLine: boolean;
}

/** Details staff may hide. Item names, quantities, options, and notes always print. */
export interface KotVisibility {
  table: boolean;
  station: boolean;
  orderTime: boolean;
  printTime: boolean;
  staff: boolean;
  orderNumber: boolean;
  orderType: boolean;
  customer: boolean;
  /** An "add-on order #N" banner on tickets for items ordered after the first round. */
  round: boolean;
  /** A "reprint" banner when the same items already printed on this station. */
  reprint: boolean;
}

export interface KotItemOptions {
  /** Combine lines with the same item, options, and notes into one line. */
  merge: boolean;
  sortByCategory: boolean;
  /** Category headings between groups, when sorted by category. */
  categoryHeaders: boolean;
}

export interface KotLayoutConfig {
  schemaVersion: typeof KOT_LAYOUT_SCHEMA_VERSION;
  /** False keeps the layout saved while the printer uses the built-in ticket (general mode). */
  active: boolean;
  preset: KotLayoutPreset;
  typography: KotTypography;
  layout: KotLayoutSpacing;
  footer: KotFooter;
  visibility: KotVisibility;
  items: KotItemOptions;
}

export type PrinterKotLayoutMap = Record<string, KotLayoutConfig & Record<string, unknown>>;

/** Allowed ranges, in logical CSS pixels at 96 per inch. */
export const KOT_FONT_RANGES = {
  table: { min: 16, max: 40 },
  item: { min: 14, max: 32 },
  quantity: { min: 14, max: 36 },
  note: { min: 12, max: 26 },
  metadata: { min: 10, max: 20 },
} as const satisfies Record<keyof KotTypography, { min: number; max: number }>;

export const KOT_SPACING_RANGE = { min: 0, max: 24 } as const;
export const KOT_NOTE_INDENT_RANGE = { min: 0, max: 8 } as const;

const DEFAULT_VISIBILITY: KotVisibility = {
  table: true,
  station: true,
  orderTime: true,
  printTime: false,
  staff: false,
  orderNumber: true,
  orderType: false,
  customer: true,
  round: true,
  reprint: true,
};

const DEFAULT_ITEMS: KotItemOptions = {
  merge: false,
  sortByCategory: false,
  categoryHeaders: true,
};

const DEFAULT_FOOTER: KotFooter = {
  itemCount: false,
  totalQuantity: false,
  repeatTable: false,
  endLine: true,
};

interface PresetSizes {
  table: number;
  item: number;
  quantity: number;
  note: number;
  metadata: number;
  itemSpacing: number;
  quantityBold: boolean;
}

const PRESET_SIZES: Record<Exclude<KotLayoutPreset, 'custom'>, PresetSizes> = {
  A: {
    table: 24,
    item: 18,
    quantity: 20,
    note: 14,
    metadata: 11,
    itemSpacing: 4,
    quantityBold: false,
  },
  B: {
    table: 28,
    item: 22,
    quantity: 26,
    note: 16,
    metadata: 12,
    itemSpacing: 8,
    quantityBold: false,
  },
  C: {
    table: 36,
    item: 28,
    quantity: 32,
    note: 20,
    metadata: 14,
    itemSpacing: 12,
    quantityBold: true,
  },
};

export const KOT_LAYOUT_PRESETS = ['A', 'B', 'C'] as const;

/** A full layout for one preset, with standard spacing and details. */
export function kotLayoutPreset(preset: Exclude<KotLayoutPreset, 'custom'>): KotLayoutConfig {
  const sizes = PRESET_SIZES[preset];
  return {
    schemaVersion: KOT_LAYOUT_SCHEMA_VERSION,
    active: true,
    preset,
    typography: {
      table: { fontSize: sizes.table, bold: true, alignment: 'center' },
      item: { fontSize: sizes.item, bold: true },
      quantity: {
        fontSize: sizes.quantity,
        bold: sizes.quantityBold,
        position: 'left',
        format: 'prefix',
      },
      note: { fontSize: sizes.note, bold: true, style: 'bold', indent: 2 },
      metadata: { fontSize: sizes.metadata, bold: false },
    },
    layout: {
      lineSpacing: 0,
      itemSpacing: sizes.itemSpacing,
      headerSpacing: 4,
      footerSpacing: 4,
      separator: 'none',
    },
    footer: { ...DEFAULT_FOOTER },
    visibility: { ...DEFAULT_VISIBILITY },
    items: { ...DEFAULT_ITEMS },
  };
}

/**
 * Applies a preset's typography and spacing to a layout, keeping its footer, visible details, and
 * item options.
 * Paper, cutter, and buzzer settings live elsewhere and are never touched.
 */
export function applyKotLayoutPreset(
  current: KotLayoutConfig | null,
  preset: Exclude<KotLayoutPreset, 'custom'>,
): KotLayoutConfig {
  const next = kotLayoutPreset(preset);
  if (!current) return next;
  return {
    ...next,
    active: current.active,
    layout: { ...next.layout, separator: current.layout.separator },
    footer: { ...current.footer },
    visibility: { ...current.visibility },
    items: { ...current.items },
  };
}

/** Which preset the typography and spacing still match, or `custom` once they differ. */
export function detectKotLayoutPreset(config: KotLayoutConfig): KotLayoutPreset {
  for (const preset of KOT_LAYOUT_PRESETS) {
    const reference = kotLayoutPreset(preset);
    const same =
      JSON.stringify(reference.typography) === JSON.stringify(config.typography) &&
      reference.layout.lineSpacing === config.layout.lineSpacing &&
      reference.layout.itemSpacing === config.layout.itemSpacing &&
      reference.layout.headerSpacing === config.layout.headerSpacing &&
      reference.layout.footerSpacing === config.layout.footerSpacing;
    if (same) return preset;
  }
  return 'custom';
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function clampInt(value: unknown, range: { min: number; max: number }, fallback: number): number {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(range.max, Math.max(range.min, Math.round(number)));
}

const bool = (value: unknown, fallback: boolean): boolean =>
  typeof value === 'boolean' ? value : fallback;

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/**
 * Fills a stored or submitted layout into a complete one: missing fields take the standard preset,
 * out-of-range sizes are clamped, and fields this version does not know are kept.
 */
export function normalizeKotLayout(raw: unknown): KotLayoutConfig & Record<string, unknown> {
  const input = isRecord(raw) ? raw : {};
  const base = kotLayoutPreset('B');
  const typography = isRecord(input.typography) ? input.typography : {};
  const element = (key: keyof KotTypography) =>
    isRecord(typography[key]) ? (typography[key] as Record<string, unknown>) : {};
  const table = element('table');
  const item = element('item');
  const quantity = element('quantity');
  const note = element('note');
  const metadata = element('metadata');
  const layout = isRecord(input.layout) ? input.layout : {};
  const footer = isRecord(input.footer) ? input.footer : {};
  const visibility = isRecord(input.visibility) ? input.visibility : {};
  const items = isRecord(input.items) ? input.items : {};
  const keep = (source: Record<string, unknown>, normalized: object) => ({
    ...source,
    ...normalized,
  });
  const config = {
    ...input,
    schemaVersion: KOT_LAYOUT_SCHEMA_VERSION,
    active: bool(input.active, true),
    preset: 'custom' as KotLayoutPreset,
    typography: keep(typography, {
      table: keep(table, {
        fontSize: clampInt(table.fontSize, KOT_FONT_RANGES.table, base.typography.table.fontSize),
        bold: bool(table.bold, base.typography.table.bold),
        alignment: oneOf(
          table.alignment,
          ['left', 'center', 'right'] as const,
          base.typography.table.alignment,
        ),
      }),
      item: keep(item, {
        fontSize: clampInt(item.fontSize, KOT_FONT_RANGES.item, base.typography.item.fontSize),
        bold: bool(item.bold, base.typography.item.bold),
      }),
      quantity: keep(quantity, {
        fontSize: clampInt(
          quantity.fontSize,
          KOT_FONT_RANGES.quantity,
          base.typography.quantity.fontSize,
        ),
        bold: bool(quantity.bold, base.typography.quantity.bold),
        position: oneOf(
          quantity.position,
          ['left', 'right'] as const,
          base.typography.quantity.position,
        ),
        format: oneOf(
          quantity.format,
          ['prefix', 'suffix', 'times'] as const,
          base.typography.quantity.format,
        ),
      }),
      note: keep(note, {
        fontSize: clampInt(note.fontSize, KOT_FONT_RANGES.note, base.typography.note.fontSize),
        bold: bool(note.bold, base.typography.note.bold),
        style: oneOf(
          note.style,
          ['normal', 'bold', 'border', 'inverse'] as const,
          base.typography.note.style,
        ),
        indent: clampInt(note.indent, KOT_NOTE_INDENT_RANGE, base.typography.note.indent),
      }),
      metadata: keep(metadata, {
        fontSize: clampInt(
          metadata.fontSize,
          KOT_FONT_RANGES.metadata,
          base.typography.metadata.fontSize,
        ),
        bold: bool(metadata.bold, base.typography.metadata.bold),
      }),
    }) as unknown as KotTypography,
    layout: keep(layout, {
      lineSpacing: clampInt(layout.lineSpacing, KOT_SPACING_RANGE, base.layout.lineSpacing),
      itemSpacing: clampInt(layout.itemSpacing, KOT_SPACING_RANGE, base.layout.itemSpacing),
      headerSpacing: clampInt(layout.headerSpacing, KOT_SPACING_RANGE, base.layout.headerSpacing),
      footerSpacing: clampInt(layout.footerSpacing, KOT_SPACING_RANGE, base.layout.footerSpacing),
      separator: oneOf(
        layout.separator,
        ['none', 'dashed', 'solid'] as const,
        base.layout.separator,
      ),
    }) as unknown as KotLayoutSpacing,
    footer: keep(footer, {
      itemCount: bool(footer.itemCount, DEFAULT_FOOTER.itemCount),
      totalQuantity: bool(footer.totalQuantity, DEFAULT_FOOTER.totalQuantity),
      repeatTable: bool(footer.repeatTable, DEFAULT_FOOTER.repeatTable),
      endLine: bool(footer.endLine, DEFAULT_FOOTER.endLine),
    }) as unknown as KotFooter,
    visibility: keep(visibility, {
      table: bool(visibility.table, DEFAULT_VISIBILITY.table),
      station: bool(visibility.station, DEFAULT_VISIBILITY.station),
      orderTime: bool(visibility.orderTime, DEFAULT_VISIBILITY.orderTime),
      printTime: bool(visibility.printTime, DEFAULT_VISIBILITY.printTime),
      staff: bool(visibility.staff, DEFAULT_VISIBILITY.staff),
      orderNumber: bool(visibility.orderNumber, DEFAULT_VISIBILITY.orderNumber),
      orderType: bool(visibility.orderType, DEFAULT_VISIBILITY.orderType),
      customer: bool(visibility.customer, DEFAULT_VISIBILITY.customer),
      round: bool(visibility.round, DEFAULT_VISIBILITY.round),
      reprint: bool(visibility.reprint, DEFAULT_VISIBILITY.reprint),
    }) as unknown as KotVisibility,
    items: keep(items, {
      merge: bool(items.merge, DEFAULT_ITEMS.merge),
      sortByCategory: bool(items.sortByCategory, DEFAULT_ITEMS.sortByCategory),
      categoryHeaders: bool(items.categoryHeaders, DEFAULT_ITEMS.categoryHeaders),
    }) as unknown as KotItemOptions,
  };
  config.preset = detectKotLayoutPreset(config);
  return config;
}

/** The layout a printer prints with: none in general mode (no layout, or one switched off). */
export function activeKotLayout<T extends KotLayoutConfig>(layout: T | null | undefined): T | null {
  return layout && layout.active !== false ? layout : null;
}

/** Why a submitted layout cannot be saved, or null when it can. */
export function kotLayoutError(raw: unknown): string | null {
  if (!isRecord(raw)) return 'layout must be an object';
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== KOT_LAYOUT_SCHEMA_VERSION) {
    return `schemaVersion must be ${KOT_LAYOUT_SCHEMA_VERSION}`;
  }
  return null;
}

export const KOT_LAYOUT_EXPORT_FORMAT = 'flocafe-kot-layout';

/** A layout as a file another printer or shop can import. */
export function kotLayoutExport(layout: KotLayoutConfig): Record<string, unknown> {
  return { format: KOT_LAYOUT_EXPORT_FORMAT, schemaVersion: KOT_LAYOUT_SCHEMA_VERSION, layout };
}

/** Reads an exported file (or a bare layout object); returns the layout or why it was refused. */
export function parseKotLayoutImport(raw: unknown): KotLayoutConfig | string {
  let parsed = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return 'not-json';
    }
  }
  if (!isRecord(parsed)) return 'not-a-layout';
  const wrapped = parsed.format === KOT_LAYOUT_EXPORT_FORMAT;
  const layout = wrapped ? parsed.layout : parsed;
  if (!isRecord(layout) || !isRecord(layout.typography)) return 'not-a-layout';
  if (kotLayoutError(layout)) return 'unsupported-version';
  return normalizeKotLayout(layout);
}

/**
 * Which ordering round a ticket belongs to, from the creation times of all the order's items:
 * items created within a few seconds of each other were sent together. Returns 0 for the first
 * round, 1 for the first add-on, and so on.
 */
export function kotAddOnRound(
  itemCreatedAts: readonly string[],
  ticketCreatedAt: string,
  gapMs = 5000,
): number {
  const toMs = (value: string) =>
    Date.parse(value.includes('T') ? value : `${value.replace(' ', 'T')}Z`);
  const ticketMs = toMs(ticketCreatedAt);
  if (!Number.isFinite(ticketMs)) return 0;
  const times = [...new Set(itemCreatedAts.map(toMs).filter(Number.isFinite))].sort(
    (a, b) => a - b,
  );
  let round = 0;
  let previous: number | null = null;
  for (const time of times) {
    if (time > ticketMs) break;
    if (previous !== null && time - previous > gapMs) round += 1;
    previous = time;
  }
  return round;
}

/** Parses the stored per-printer map; a malformed value means no printer has a layout. */
export function parsePrinterKotLayoutMap(raw: unknown): PrinterKotLayoutMap {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!isRecord(parsed)) return {};
  const result: PrinterKotLayoutMap = {};
  for (const [printerId, entry] of Object.entries(parsed)) {
    if (!printerId || !isRecord(entry)) continue;
    result[printerId] = normalizeKotLayout(entry);
  }
  return result;
}

/** Logical pixels to printer dots, at 96 logical pixels per inch. */
export function kotPxToDots(px: number, dotsPerMm: number): number {
  return Math.max(1, Math.round((px * dotsPerMm * 25.4) / 96));
}

/** Raster font size in dots at text scale 1 (Font A). */
export const KOT_RASTER_BASE_FONT_DOTS = 24;
export const KOT_RASTER_MIN_TEXT_SCALE = 0.5;
export const KOT_RASTER_MAX_TEXT_SCALE = 4;

export interface KotElementSize {
  /** Whether the ESC/POS text line uses double height. */
  doubleHeight: boolean;
  /** Raster font multiplier; raster glyphs scale evenly, without double height. */
  textScale: number;
  /** Glyph height the size asks for, in dots. */
  targetDots: number;
  /** Glyph height the raster ticket will print, in dots. */
  rasterDots: number;
}

/**
 * Maps a logical font size to the printer: text mode can only print single or double height, so
 * sizes from 1.5× the base font print double height; raster prints the exact size by scaling.
 */
export function kotElementSize(px: number, dotsPerMm: number): KotElementSize {
  const targetDots = kotPxToDots(px, dotsPerMm);
  const textScale =
    Math.round(
      Math.min(
        KOT_RASTER_MAX_TEXT_SCALE,
        Math.max(KOT_RASTER_MIN_TEXT_SCALE, targetDots / KOT_RASTER_BASE_FONT_DOTS),
      ) * 100,
    ) / 100;
  return {
    doubleHeight: targetDots >= KOT_RASTER_BASE_FONT_DOTS * 1.5,
    textScale,
    targetDots,
    rasterDots: Math.round(KOT_RASTER_BASE_FONT_DOTS * textScale),
  };
}

/** Characters per line at a size, from the Font A cell (half the font height wide). */
export function kotCharactersPerLine(widthDots: number, size: KotElementSize): number {
  const cellDots = (KOT_RASTER_BASE_FONT_DOTS / 2) * size.textScale;
  return Math.max(1, Math.floor(widthDots / cellDots));
}

export function formatKotQuantity(quantity: number, format: KotQuantityFormat): string {
  if (format === 'suffix') return `x${quantity}`;
  if (format === 'times') return `${quantity} ×`;
  return `${quantity}x`;
}

export type KotLayoutWarning =
  | { code: 'item-too-large'; charactersPerLine: number }
  | { code: 'table-wraps'; charactersPerLine: number }
  | { code: 'quantity-crowds-name'; charactersPerLine: number }
  | { code: 'text-mode-approximate' };

/**
 * Checks a layout against the printable width: sizes too big to fit a useful line, a table name
 * that will wrap, and printers that can only approximate the sizes. Text is wrapped, never cut.
 */
export function kotLayoutWarnings(
  config: KotLayoutConfig,
  printable: { widthDots: number; dotsPerMm: number; raster: boolean },
  sample: { tableName?: string } = {},
): KotLayoutWarning[] {
  const warnings: KotLayoutWarning[] = [];
  const t = config.typography;
  const item = kotCharactersPerLine(
    printable.widthDots,
    kotElementSize(t.item.fontSize, printable.dotsPerMm),
  );
  if (item < 12) warnings.push({ code: 'item-too-large', charactersPerLine: item });
  const table = kotCharactersPerLine(
    printable.widthDots,
    kotElementSize(t.table.fontSize, printable.dotsPerMm),
  );
  const tableText = sample.tableName ?? '';
  if (tableText && [...tableText].length > table) {
    warnings.push({ code: 'table-wraps', charactersPerLine: table });
  }
  const quantity = kotCharactersPerLine(
    printable.widthDots,
    kotElementSize(t.quantity.fontSize, printable.dotsPerMm),
  );
  if (quantity < 8) warnings.push({ code: 'quantity-crowds-name', charactersPerLine: quantity });
  if (!printable.raster) warnings.push({ code: 'text-mode-approximate' });
  return warnings;
}

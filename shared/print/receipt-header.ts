/**
 * Bill header layout: the shop name line and the header group (table box beside the order,
 * invoice and date lines). Stored as one JSON setting; when it is absent bills keep the
 * built-in header, so existing stores print exactly as before until a layout is saved.
 */

export const RECEIPT_HEADER_LAYOUT_SETTING = 'bill_header_layout';

export type HeaderAlign = 'left' | 'center' | 'right';
export const HEADER_ALIGNS: readonly HeaderAlign[] = ['left', 'center', 'right'];

export interface ReceiptHeaderLayout {
  shopNamePt: number;
  shopNameBold: boolean;
  shopNameAlign: HeaderAlign;
  shopNameOffsetMm: number;
  shopNameSpacingMm: number;
  tableBorder: boolean;
  tableLabelPt: number;
  tableNumberPt: number;
  tableNumberBold: boolean;
  tableWidthMm: number;
  tableHeightMm: number;
  tableBorderMm: number;
  tableRadiusMm: number;
  tablePaddingMm: number;
  ordPt: number;
  ordBold: boolean;
  invPt: number;
  invBold: boolean;
  datePt: number;
  infoLineHeight: number;
  gapMm: number;
  groupOffsetMm: number;
  groupTopMm: number;
  groupBottomMm: number;
  groupAlign: HeaderAlign;
}

type NumericField = {
  [K in keyof ReceiptHeaderLayout]: ReceiptHeaderLayout[K] extends number ? K : never;
}[keyof ReceiptHeaderLayout];
type BooleanField = {
  [K in keyof ReceiptHeaderLayout]: ReceiptHeaderLayout[K] extends boolean ? K : never;
}[keyof ReceiptHeaderLayout];
type AlignField = {
  [K in keyof ReceiptHeaderLayout]: ReceiptHeaderLayout[K] extends HeaderAlign ? K : never;
}[keyof ReceiptHeaderLayout];

export interface HeaderNumberSpec {
  min: number;
  max: number;
  step: number;
  unit: 'pt' | 'mm' | '';
}

export const RECEIPT_HEADER_NUMBER_SPECS: Record<NumericField, HeaderNumberSpec> = {
  shopNamePt: { min: 6, max: 28, step: 0.5, unit: 'pt' },
  shopNameOffsetMm: { min: -10, max: 10, step: 0.5, unit: 'mm' },
  shopNameSpacingMm: { min: 0, max: 10, step: 0.5, unit: 'mm' },
  tableLabelPt: { min: 6, max: 16, step: 0.5, unit: 'pt' },
  tableNumberPt: { min: 10, max: 40, step: 0.5, unit: 'pt' },
  tableWidthMm: { min: 8, max: 40, step: 0.5, unit: 'mm' },
  tableHeightMm: { min: 8, max: 40, step: 0.5, unit: 'mm' },
  tableBorderMm: { min: 0.1, max: 1, step: 0.1, unit: 'mm' },
  tableRadiusMm: { min: 0, max: 6, step: 0.5, unit: 'mm' },
  tablePaddingMm: { min: 0, max: 5, step: 0.5, unit: 'mm' },
  ordPt: { min: 6, max: 18, step: 0.5, unit: 'pt' },
  invPt: { min: 6, max: 18, step: 0.5, unit: 'pt' },
  datePt: { min: 6, max: 18, step: 0.5, unit: 'pt' },
  infoLineHeight: { min: 1, max: 2, step: 0.1, unit: '' },
  gapMm: { min: 0, max: 10, step: 0.5, unit: 'mm' },
  groupOffsetMm: { min: -10, max: 10, step: 0.5, unit: 'mm' },
  groupTopMm: { min: 0, max: 10, step: 0.5, unit: 'mm' },
  groupBottomMm: { min: 0, max: 10, step: 0.5, unit: 'mm' },
};

const BOOLEAN_FIELDS: readonly BooleanField[] = [
  'shopNameBold',
  'tableBorder',
  'tableNumberBold',
  'ordBold',
  'invBold',
];
const ALIGN_FIELDS: readonly AlignField[] = ['shopNameAlign', 'groupAlign'];

/** Suggested starting design for a store that has not saved a header layout yet. */
export const DEFAULT_RECEIPT_HEADER_LAYOUT: Readonly<ReceiptHeaderLayout> = Object.freeze({
  shopNamePt: 12,
  shopNameBold: true,
  shopNameAlign: 'center',
  shopNameOffsetMm: 0,
  shopNameSpacingMm: 0,
  tableBorder: true,
  tableLabelPt: 9,
  tableNumberPt: 22,
  tableNumberBold: true,
  tableWidthMm: 14,
  tableHeightMm: 22,
  tableBorderMm: 0.3,
  tableRadiusMm: 2,
  tablePaddingMm: 1,
  ordPt: 9,
  ordBold: true,
  invPt: 8,
  invBold: false,
  datePt: 8,
  infoLineHeight: 1.3,
  gapMm: 2,
  groupOffsetMm: 0,
  groupTopMm: 1,
  groupBottomMm: 1,
  groupAlign: 'left',
});

function snap(value: number, spec: HeaderNumberSpec): number {
  const clamped = Math.min(spec.max, Math.max(spec.min, value));
  const decimals = String(spec.step).split('.')[1]?.length ?? 0;
  return Number((Math.round(clamped / spec.step) * spec.step).toFixed(decimals));
}

/** True when `value` is an in-range multiple of the field's step. */
export function isHeaderNumber(field: NumericField, value: unknown): value is number {
  const spec = RECEIPT_HEADER_NUMBER_SPECS[field];
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    value >= spec.min - 1e-9 &&
    value <= spec.max + 1e-9 &&
    Math.abs(value / spec.step - Math.round(value / spec.step)) < 1e-6
  );
}

/** Fills every missing or invalid field from the defaults; never throws. */
export function normalizeReceiptHeaderLayout(value: unknown): ReceiptHeaderLayout {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const layout: ReceiptHeaderLayout = { ...DEFAULT_RECEIPT_HEADER_LAYOUT };
  for (const field of Object.keys(RECEIPT_HEADER_NUMBER_SPECS) as NumericField[]) {
    const raw = source[field];
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      layout[field] = snap(raw, RECEIPT_HEADER_NUMBER_SPECS[field]);
    }
  }
  for (const field of BOOLEAN_FIELDS) {
    if (typeof source[field] === 'boolean') layout[field] = source[field] as boolean;
  }
  for (const field of ALIGN_FIELDS) {
    const raw = source[field];
    if (typeof raw === 'string' && (HEADER_ALIGNS as readonly string[]).includes(raw)) {
      layout[field] = raw as HeaderAlign;
    }
  }
  return layout;
}

/** The stored layout, or null when the store keeps the built-in header. */
export function parseReceiptHeaderLayout(raw: unknown): ReceiptHeaderLayout | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'object') return normalizeReceiptHeaderLayout(raw);
  if (typeof raw !== 'string') return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? normalizeReceiptHeaderLayout(parsed) : null;
  } catch {
    return null;
  }
}

/** Why a submitted layout is rejected, or null when it is acceptable (null clears it). */
export function receiptHeaderLayoutError(value: unknown): string | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return `${RECEIPT_HEADER_LAYOUT_SETTING} must be an object or null`;
  }
  const source = value as Record<string, unknown>;
  for (const field of Object.keys(RECEIPT_HEADER_NUMBER_SPECS) as NumericField[]) {
    if (source[field] !== undefined && !isHeaderNumber(field, source[field])) {
      const spec = RECEIPT_HEADER_NUMBER_SPECS[field];
      return `${RECEIPT_HEADER_LAYOUT_SETTING}.${field} must be a multiple of ${spec.step} between ${spec.min} and ${spec.max}`;
    }
  }
  for (const field of BOOLEAN_FIELDS) {
    if (source[field] !== undefined && typeof source[field] !== 'boolean') {
      return `${RECEIPT_HEADER_LAYOUT_SETTING}.${field} must be a boolean`;
    }
  }
  for (const field of ALIGN_FIELDS) {
    if (
      source[field] !== undefined &&
      !(HEADER_ALIGNS as readonly unknown[]).includes(source[field])
    ) {
      return `${RECEIPT_HEADER_LAYOUT_SETTING}.${field} must be one of ${HEADER_ALIGNS.join(', ')}`;
    }
  }
  return null;
}

export const MM_PER_PT = 25.4 / 72;

/**
 * Rough printed width of `text`: Latin digits and capitals run about 0.6 em, Thai about 0.55 em,
 * bold adds 6%. Used only to warn before printing; the renderers measure real glyphs and wrap.
 */
export function estimateTextWidthMm(text: string, pt: number, bold: boolean): number {
  let ems = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (code >= 0x0e31 && code <= 0x0e3a) continue;
    if (code >= 0x0e47 && code <= 0x0e4e) continue;
    ems += /[0-9A-Z\-#]/.test(char) ? 0.6 : code >= 0x0e00 && code <= 0x0e7f ? 0.55 : 0.5;
  }
  return ems * pt * MM_PER_PT * (bold ? 1.06 : 1);
}

export interface HeaderGroupTexts {
  orderNumber: string;
  invoiceNumber: string;
  dateText: string;
  tableLabel: string;
  tableName: string;
}

export interface HeaderGroupFit {
  /** Width the table box, gap and widest info line need together. */
  requiredMm: number;
  /** Width available inside the calibrated content area after the group offset. */
  availableMm: number;
  infoWidthMm: number;
  overflowMm: number;
  tableOverflowMm: number;
}

/** Header Width = table box + gap + widest order/invoice/date line, against the content width. */
export function headerGroupFit(
  layout: ReceiptHeaderLayout,
  texts: HeaderGroupTexts,
  contentWidthMm: number,
): HeaderGroupFit {
  const infoWidthMm = Math.max(
    estimateTextWidthMm(texts.orderNumber, layout.ordPt, layout.ordBold),
    estimateTextWidthMm(texts.invoiceNumber, layout.invPt, layout.invBold),
    estimateTextWidthMm(texts.dateText, layout.datePt, false),
  );
  const box = layout.tableWidthMm;
  const requiredMm = box + layout.gapMm + infoWidthMm;
  const availableMm = Math.max(0, contentWidthMm - Math.abs(layout.groupOffsetMm));
  const inner = box - 2 * (layout.tablePaddingMm + (layout.tableBorder ? layout.tableBorderMm : 0));
  const tableText = Math.max(
    estimateTextWidthMm(texts.tableLabel, layout.tableLabelPt, false),
    estimateTextWidthMm(texts.tableName, layout.tableNumberPt, layout.tableNumberBold),
  );
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    requiredMm: round(requiredMm),
    availableMm: round(availableMm),
    infoWidthMm: round(infoWidthMm),
    overflowMm: round(Math.max(0, requiredMm - availableMm)),
    tableOverflowMm: round(Math.max(0, tableText - inner)),
  };
}

/** A one-digit table number reads as "04" in the box, as the built-in header prints it. */
export function headerTableNumber(name: string): string {
  const trimmed = name.trim();
  return /^\d$/.test(trimmed) ? trimmed.padStart(2, '0') : trimmed;
}

/** What the ESC/POS raster surface needs to paint a configured header band. */
export interface RasterHeaderSpec {
  readonly kind: 'shop-name' | 'group';
  readonly layout: ReceiptHeaderLayout;
  readonly dotsPerMm: number;
  readonly shopName?: string;
  readonly tableLabel?: string;
  readonly tableName?: string;
  readonly orderNumber?: string;
  readonly invoiceNumber?: string;
  readonly dateText?: string;
}

export function isRasterHeaderSpec(value: unknown): value is RasterHeaderSpec {
  if (!value || typeof value !== 'object') return false;
  const spec = value as Partial<RasterHeaderSpec>;
  const text = (field: unknown) =>
    field === undefined || (typeof field === 'string' && field.length <= 512);
  return (
    (spec.kind === 'shop-name' || spec.kind === 'group') &&
    typeof spec.dotsPerMm === 'number' &&
    Number.isFinite(spec.dotsPerMm) &&
    spec.dotsPerMm >= 4 &&
    spec.dotsPerMm <= 16 &&
    receiptHeaderLayoutError(spec.layout) === null &&
    !!spec.layout &&
    [
      spec.shopName,
      spec.tableLabel,
      spec.tableName,
      spec.orderNumber,
      spec.invoiceNumber,
      spec.dateText,
    ].every(text)
  );
}

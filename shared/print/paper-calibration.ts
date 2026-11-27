/**
 * Per-printer paper calibration: margins, whole-page shift, content alignment, and paper feed
 * and cut. Pure helpers shared by the backend renderers and the settings UI.
 */

export const PRINTER_PAPER_CALIBRATION_SETTING = 'printer_paper_calibration';

export const PAPER_CONTENT_ALIGNMENTS = ['left', 'center', 'right'] as const;
export type PaperContentAlign = (typeof PAPER_CONTENT_ALIGNMENTS)[number];

export const PAPER_CUT_FEED_MODES = ['default', 'custom'] as const;
export type PaperCutFeedMode = (typeof PAPER_CUT_FEED_MODES)[number];

/** 'profile' keeps the cut the printer profile sends. */
export const PAPER_CUT_MODES = ['profile', 'full', 'partial'] as const;
export type PaperCutMode = (typeof PAPER_CUT_MODES)[number];

export interface PrinterPaperCalibration {
  leftMarginMm: number;
  rightMarginMm: number;
  topMarginMm: number;
  bottomMarginMm: number;
  /** Whole-page horizontal shift in mm; negative moves left. */
  offsetMm: number;
  /** Paper fed before the cut when cutFeedMode is 'custom'; 0 there means no feed at all. */
  cutFeedMm: number;
  /** 'default' keeps the printer's usual feed before the cut. */
  cutFeedMode: PaperCutFeedMode;
  feedAfterCutMm: number;
  autoCut: boolean;
  cutMode: PaperCutMode;
  align: PaperContentAlign;
}

type NumericField = {
  [K in keyof PrinterPaperCalibration]: PrinterPaperCalibration[K] extends number ? K : never;
}[keyof PrinterPaperCalibration];

export const PAPER_CALIBRATION_STEP_MM = 0.5;

export const PAPER_CALIBRATION_SPECS: Record<NumericField, { min: number; max: number }> = {
  leftMarginMm: { min: 0, max: 10 },
  rightMarginMm: { min: 0, max: 10 },
  topMarginMm: { min: 0, max: 10 },
  bottomMarginMm: { min: 0, max: 10 },
  offsetMm: { min: -10, max: 10 },
  cutFeedMm: { min: 0, max: 20 },
  feedAfterCutMm: { min: 0, max: 20 },
};

export const PAPER_CALIBRATION_NUMERIC_FIELDS = Object.keys(
  PAPER_CALIBRATION_SPECS,
) as NumericField[];

export const DEFAULT_PRINTER_PAPER_CALIBRATION: PrinterPaperCalibration = {
  leftMarginMm: 0,
  rightMarginMm: 0,
  topMarginMm: 0,
  bottomMarginMm: 0,
  offsetMm: 0,
  cutFeedMm: 0,
  cutFeedMode: 'default',
  feedAfterCutMm: 0,
  autoCut: true,
  cutMode: 'profile',
  align: 'center',
};

export type PrinterPaperCalibrationMap = Record<string, PrinterPaperCalibration>;

export function normalizePaperCalibrationValue(field: NumericField, value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return 0;
  const { min, max } = PAPER_CALIBRATION_SPECS[field];
  const clamped = Math.min(max, Math.max(min, parsed));
  return Math.round(clamped / PAPER_CALIBRATION_STEP_MM) * PAPER_CALIBRATION_STEP_MM || 0;
}

export function isPaperCalibrationValue(field: NumericField, value: unknown): boolean {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const { min, max } = PAPER_CALIBRATION_SPECS[field];
  return value >= min && value <= max && Number.isInteger(value / PAPER_CALIBRATION_STEP_MM);
}

export function normalizePrinterPaperCalibration(value: unknown): PrinterPaperCalibration {
  const source = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const result = { ...DEFAULT_PRINTER_PAPER_CALIBRATION };
  for (const field of PAPER_CALIBRATION_NUMERIC_FIELDS) {
    result[field] = normalizePaperCalibrationValue(field, source[field]);
  }
  result.align = (PAPER_CONTENT_ALIGNMENTS as readonly unknown[]).includes(source.align)
    ? (source.align as PaperContentAlign)
    : 'center';
  // Older entries have no mode: a positive cut feed was the only way to ask for a custom one.
  result.cutFeedMode = (PAPER_CUT_FEED_MODES as readonly unknown[]).includes(source.cutFeedMode)
    ? (source.cutFeedMode as PaperCutFeedMode)
    : result.cutFeedMm > 0
      ? 'custom'
      : 'default';
  result.autoCut = typeof source.autoCut === 'boolean' ? source.autoCut : true;
  result.cutMode = (PAPER_CUT_MODES as readonly unknown[]).includes(source.cutMode)
    ? (source.cutMode as PaperCutMode)
    : 'profile';
  return result;
}

/** Explains the first invalid field of a submitted calibration, or null when it is valid. */
export function printerPaperCalibrationError(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return 'calibration must be an object';
  }
  const source = value as Record<string, unknown>;
  for (const field of PAPER_CALIBRATION_NUMERIC_FIELDS) {
    if (source[field] === undefined) continue;
    if (!isPaperCalibrationValue(field, source[field])) {
      const { min, max } = PAPER_CALIBRATION_SPECS[field];
      return `${field} must be a multiple of ${PAPER_CALIBRATION_STEP_MM} between ${min} and ${max}`;
    }
  }
  if (
    source.align !== undefined &&
    !(PAPER_CONTENT_ALIGNMENTS as readonly unknown[]).includes(source.align)
  ) {
    return 'align must be left, center, or right';
  }
  if (
    source.cutFeedMode !== undefined &&
    !(PAPER_CUT_FEED_MODES as readonly unknown[]).includes(source.cutFeedMode)
  ) {
    return 'cutFeedMode must be default or custom';
  }
  if (source.autoCut !== undefined && typeof source.autoCut !== 'boolean') {
    return 'autoCut must be a boolean';
  }
  if (
    source.cutMode !== undefined &&
    !(PAPER_CUT_MODES as readonly unknown[]).includes(source.cutMode)
  ) {
    return 'cutMode must be profile, full, or partial';
  }
  return null;
}

export function isDefaultPaperCalibration(calibration: PrinterPaperCalibration): boolean {
  return (
    PAPER_CALIBRATION_NUMERIC_FIELDS.every((field) => calibration[field] === 0) &&
    calibration.align === 'center' &&
    calibration.cutFeedMode === 'default' &&
    calibration.autoCut &&
    calibration.cutMode === 'profile'
  );
}

/** Parses the stored per-printer map; malformed JSON or entries mean no calibration. */
export function parsePrinterPaperCalibrationMap(raw: unknown): PrinterPaperCalibrationMap {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
  const result: PrinterPaperCalibrationMap = {};
  for (const [printerId, entry] of Object.entries(parsed as Record<string, unknown>)) {
    if (!printerId || !entry || typeof entry !== 'object') continue;
    result[printerId] = normalizePrinterPaperCalibration(entry);
  }
  return result;
}

/** Millimetres to printer dots: round(mm × DPI / 25.4). */
export function mmToDots(mm: number, dotsPerMm: number): number {
  return Math.round(mm * dotsPerMm);
}

export function dotsPerMmFromDpi(dpi: number): number {
  return dpi / 25.4;
}

export interface PaperLayout {
  /** Width of the printed content in dots. */
  contentDots: number;
  /** Blank dots left of the content; never negative. */
  leftDots: number;
  /** Blank dots right of the content; never negative. */
  rightDots: number;
  /** Printable area after margins, in dots. */
  areaDots: number;
  /** True when the shift narrowed the content to keep it on the head. */
  clipped: boolean;
}

/**
 * Places content on the print head: margins narrow the printable area, alignment positions the
 * content inside it, and the shift moves everything. The result always stays on the head, never
 * at a negative position.
 */
export function resolvePaperLayout(
  headDots: number,
  dotsPerMm: number,
  calibration: PrinterPaperCalibration,
  requestedContentDots?: number,
): PaperLayout {
  const minArea = Math.max(1, Math.round(headDots / 2));
  const marginLeft = mmToDots(calibration.leftMarginMm, dotsPerMm);
  const marginRight = mmToDots(calibration.rightMarginMm, dotsPerMm);
  const areaDots = Math.max(minArea, headDots - marginLeft - marginRight);
  const contentDots = Math.max(
    1,
    Math.min(
      areaDots,
      requestedContentDots && requestedContentDots > 0 ? requestedContentDots : areaDots,
    ),
  );
  const slack = areaDots - contentDots;
  const alignDots =
    calibration.align === 'left'
      ? 0
      : calibration.align === 'right'
        ? slack
        : Math.floor(slack / 2);
  const areaLeft = Math.min(marginLeft, headDots - areaDots);
  const wanted = areaLeft + alignDots + mmToDots(calibration.offsetMm, dotsPerMm);
  // Content that would run past the head is narrowed instead: the edge on the shifted side moves
  // by the full shift and the far edge stops at the head.
  const leftDots = Math.min(headDots - minArea, Math.max(0, wanted));
  const rightEdge = Math.min(headDots, Math.max(leftDots + minArea, wanted + contentDots));
  const placedDots = rightEdge - leftDots;
  return {
    contentDots: placedDots,
    leftDots,
    rightDots: headDots - rightEdge,
    areaDots,
    clipped: placedDots !== contentDots,
  };
}

/** Largest Font A column count that fits the printable width (12-dot cells). */
export function maxColumnsForDots(dots: number, cellDots = 12): number {
  return Math.max(1, Math.floor(dots / cellDots));
}

const ESC = 0x1b;
const GS = 0x1d;

function feedDots(dots: number): number[] {
  const bytes: number[] = [];
  let remaining = Math.max(0, Math.round(dots));
  while (remaining > 0) {
    const step = Math.min(255, remaining);
    bytes.push(ESC, 0x4a, step);
    remaining -= step;
  }
  return bytes;
}

function cutLength(data: Uint8Array, at: number): number {
  const mode = data[at + 2];
  return mode === 0x41 || mode === 0x42 || mode === 0x61 || mode === 0x62 ? 4 : 3;
}

/**
 * The cut to send in place of the one at `at`: the profile's own bytes, or the same cut function
 * switched to a full or partial cut, keeping any feed amount it carries.
 */
function cutBytes(data: Uint8Array, at: number, length: number, mode: PaperCutMode): number[] {
  if (mode === 'profile') return Array.from(data.subarray(at, at + length));
  const full = mode === 'full';
  if (length === 4) {
    const family = data[at + 2] >= 0x61 ? 0x61 : 0x41;
    return [GS, 0x56, family + (full ? 0 : 1), data[at + 3]];
  }
  return full ? [GS, 0x56, 0x00] : [GS, 0x56, 0x42, 0x00];
}

/** Bytes taken by an image or 2D-code command starting at `at`, so its payload is never scanned. */
function binaryCommandLength(data: Uint8Array, at: number): number {
  const a = data[at];
  const b = data[at + 1];
  if (a === GS && b === 0x76 && data[at + 2] === 0x30 && at + 7 < data.length) {
    const widthBytes = data[at + 4] + data[at + 5] * 256;
    const height = data[at + 6] + data[at + 7] * 256;
    return 8 + widthBytes * height;
  }
  if (a === GS && b === 0x28 && at + 4 < data.length) {
    return 5 + data[at + 3] + data[at + 4] * 256;
  }
  if (a === ESC && b === 0x2a && at + 4 < data.length) {
    const columns = data[at + 3] + data[at + 4] * 256;
    return 5 + columns * (data[at + 2] >= 32 ? 3 : 1);
  }
  return 0;
}

function hasLaterCut(data: Uint8Array): boolean {
  for (let i = 0; i < data.length - 1; i += 1) {
    if (data[i] === GS && data[i + 1] === 0x56) return true;
  }
  return false;
}

/**
 * Adds the top margin at the start of each ticket and the bottom margin once after its content,
 * then the feed and cut: a custom feed replaces every ESC d directly before the cut (0 mm feeds
 * nothing), the cut can be switched off or changed between full and partial, and an optional
 * feed follows it. Image and 2D-code payloads such as the bill QR are copied untouched. Uses
 * ESC J only, so no negative or out-of-range value ever reaches the printer.
 */
export function applyPaperFeeds(
  data: Uint8Array,
  calibration: PrinterPaperCalibration,
  dotsPerMm: number,
): Uint8Array {
  const top = feedDots(mmToDots(calibration.topMarginMm, dotsPerMm));
  const bottom = feedDots(mmToDots(calibration.bottomMarginMm, dotsPerMm));
  const customFeed = calibration.cutFeedMode === 'custom';
  const cutFeed = customFeed ? feedDots(mmToDots(calibration.cutFeedMm, dotsPerMm)) : [];
  const afterCut = calibration.autoCut
    ? feedDots(mmToDots(calibration.feedAfterCutMm, dotsPerMm))
    : [];
  const changesCut = !calibration.autoCut || calibration.cutMode !== 'profile';
  if (!top.length && !bottom.length && !customFeed && !afterCut.length && !changesCut) {
    return data;
  }
  const out: number[] = [];
  let start = 0;
  if (data.length >= 2 && data[0] === ESC && data[1] === 0x40) {
    out.push(ESC, 0x40);
    start = 2;
  }
  out.push(...top);
  let sawCut = false;
  for (let i = start; i < data.length; i += 1) {
    const binary = binaryCommandLength(data, i);
    if (binary > 0) {
      for (let j = 0; j < binary && i + j < data.length; j += 1) out.push(data[i + j]);
      i += binary - 1;
      continue;
    }
    if (data[i] === GS && data[i + 1] === 0x56 && i + 2 < data.length) {
      const length = Math.min(cutLength(data, i), data.length - i);
      while (
        customFeed &&
        out.length >= 3 &&
        out[out.length - 3] === ESC &&
        out[out.length - 2] === 0x64
      ) {
        out.length -= 3;
      }
      out.push(...bottom, ...cutFeed);
      if (calibration.autoCut) {
        out.push(...cutBytes(data, i, length, calibration.cutMode), ...afterCut);
      }
      i += length - 1;
      sawCut = true;
      const rest = data.subarray(i + 1);
      if (top.length > 0 && hasLaterCut(rest)) {
        const nextInit = rest.length >= 2 && rest[0] === ESC && rest[1] === 0x40;
        if (nextInit) {
          out.push(ESC, 0x40);
          i += 2;
        }
        out.push(...top);
      }
      continue;
    }
    out.push(data[i]);
  }
  if (!sawCut) out.push(...bottom);
  return Uint8Array.from(out);
}

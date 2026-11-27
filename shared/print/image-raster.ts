/**
 * Pure image rasterization and dithering helpers for ESC/POS receipt logo printing.
 *
 * Adheres strictly to print kernel invariants: pure functions only, no DOM,
 * no Electron, no Node IO, no filesystem, no network.
 */

import { type RasterBand, DEFAULT_RASTER_MAX_BAND_HEIGHT } from './raster';

const MAX_LOGO_RASTER_JSON_LENGTH = 250_000;
const MAX_LOGO_WIDTH_DOTS = 576;
const MAX_LOGO_HEIGHT_DOTS = 0xffff;
/** Receipt logos print at twice their stored size unless the merchant picks another size. */
export const RECEIPT_LOGO_PRINT_SCALE = 2;

export const RECEIPT_LOGO_SIZE_PRESETS = ['small', 'medium', 'large'] as const;
export type ReceiptLogoSizePreset = (typeof RECEIPT_LOGO_SIZE_PRESETS)[number];
/**
 * A preset keeps whole-number scaling (`medium` is the original fixed size); a number is a
 * free scale factor from the size slider that resamples and fits the paper width.
 */
export type ReceiptLogoSize = ReceiptLogoSizePreset | number;
export const DEFAULT_RECEIPT_LOGO_SIZE: ReceiptLogoSize = 'medium';
export const RECEIPT_LOGO_SCALE_MIN = 0.5;
export const RECEIPT_LOGO_SCALE_MAX = 3;
export const RECEIPT_LOGO_SCALE_STEP = 0.1;

const RECEIPT_LOGO_PRESET_SCALE: Record<ReceiptLogoSizePreset, number> = {
  small: 1,
  medium: RECEIPT_LOGO_PRINT_SCALE,
  large: 3,
};

function isReceiptLogoSizePreset(value: unknown): value is ReceiptLogoSizePreset {
  return (
    typeof value === 'string' && (RECEIPT_LOGO_SIZE_PRESETS as readonly string[]).includes(value)
  );
}

function isReceiptLogoScale(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const steps = value / RECEIPT_LOGO_SCALE_STEP;
  return (
    value >= RECEIPT_LOGO_SCALE_MIN &&
    value <= RECEIPT_LOGO_SCALE_MAX &&
    Math.abs(steps - Math.round(steps)) < 1e-9
  );
}

export function isReceiptLogoSize(value: unknown): value is ReceiptLogoSize {
  return isReceiptLogoSizePreset(value) || isReceiptLogoScale(value);
}

/** Accepts a preset, a scale number, or a stored numeric string; anything else is `medium`. */
export function normalizeReceiptLogoSize(value: unknown): ReceiptLogoSize {
  if (isReceiptLogoSizePreset(value)) return value;
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed === 'number' && Number.isFinite(parsed)) {
    const clamped = Math.min(RECEIPT_LOGO_SCALE_MAX, Math.max(RECEIPT_LOGO_SCALE_MIN, parsed));
    return Math.round(clamped / RECEIPT_LOGO_SCALE_STEP) / (1 / RECEIPT_LOGO_SCALE_STEP);
  }
  return DEFAULT_RECEIPT_LOGO_SIZE;
}

export function receiptLogoPrintScale(size: unknown): number {
  const normalized = normalizeReceiptLogoSize(size);
  return typeof normalized === 'number' ? normalized : RECEIPT_LOGO_PRESET_SCALE[normalized];
}

/** True when the size came from the slider and scales by a free factor. */
export function receiptLogoScaleIsFractional(size: unknown): boolean {
  return typeof normalizeReceiptLogoSize(size) === 'number';
}

/** Printed logo width in dots for a stored variant, mirroring `getLogoRasterBands`. */
export function receiptLogoPrintedWidthDots(
  variantWidth: number,
  targetWidthDots: number,
  size: unknown,
): number {
  const scale = receiptLogoPrintScale(size);
  if (receiptLogoScaleIsFractional(size)) {
    return Math.max(1, Math.min(targetWidthDots, Math.round(variantWidth * scale)));
  }
  const factor = Math.max(
    1,
    Math.min(Math.floor(scale), Math.floor(targetWidthDots / variantWidth)),
  );
  return variantWidth * factor;
}

export const RECEIPT_LOGO_OFFSET_LIMIT_MM = 10;
export const RECEIPT_LOGO_OFFSET_STEP_MM = 0.5;
const RECEIPT_LOGO_DOTS_PER_MM = 8;

/** Horizontal logo shift in millimetres; negative moves left. Invalid input means centred. */
export function normalizeReceiptLogoOffsetMm(value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return 0;
  const clamped = Math.min(
    RECEIPT_LOGO_OFFSET_LIMIT_MM,
    Math.max(-RECEIPT_LOGO_OFFSET_LIMIT_MM, parsed),
  );
  return Math.round(clamped / RECEIPT_LOGO_OFFSET_STEP_MM) * RECEIPT_LOGO_OFFSET_STEP_MM || 0;
}

export function isReceiptLogoOffsetMm(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value) <= RECEIPT_LOGO_OFFSET_LIMIT_MM &&
    Number.isInteger(value / RECEIPT_LOGO_OFFSET_STEP_MM)
  );
}

export function receiptLogoOffsetDots(
  offsetMm: unknown,
  dotsPerMm: number = RECEIPT_LOGO_DOTS_PER_MM,
): number {
  return Math.round(normalizeReceiptLogoOffsetMm(offsetMm) * dotsPerMm);
}

export interface BillPrintCalibration {
  /** Printed width in mm; 0 uses the paper's default printable width. */
  widthMm: number;
  /** Horizontal shift of the whole bill in mm; negative moves left. */
  offsetMm: number;
  /** Body text size in points; 0 sizes text from the printer's column count. */
  fontSizePt: number;
  /** Printed PromptPay QR side in mm; 0 keeps the default size. */
  qrSizeMm: number;
  /** Line height as a multiple of the font size; 0 keeps the default. */
  lineHeight: number;
  /** Footer message size in points; 0 keeps the body size. */
  footerFontSizePt: number;
  /** Footer message alignment: -1 left, 0 centre, 1 right. */
  footerAlign: number;
  /** 1 prints amounts without the currency symbol; 0 keeps it. */
  hideCurrencySymbol: number;
  /** Browser-print scale in percent; 0 prints at 100%. */
  scalePct: number;
  /** Space kept inside the content width on both sides, in mm. */
  paddingMm: number;
  /** Blank space above the bill on the browser page, in mm. */
  topOffsetMm: number;
}

interface BillPrintSettingSpec {
  readonly setting: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  /** 0 means "automatic" and lies outside the range. */
  readonly zeroIsDefault: boolean;
}

export const BILL_PRINT_CALIBRATION_SPECS: Record<
  keyof BillPrintCalibration,
  BillPrintSettingSpec
> = {
  widthMm: { setting: 'bill_print_width_mm', min: 40, max: 72, step: 1, zeroIsDefault: true },
  offsetMm: { setting: 'bill_print_offset_mm', min: -5, max: 5, step: 0.5, zeroIsDefault: false },
  fontSizePt: { setting: 'bill_font_size_pt', min: 7, max: 16, step: 0.5, zeroIsDefault: true },
  qrSizeMm: { setting: 'bill_qr_size_mm', min: 20, max: 60, step: 1, zeroIsDefault: true },
  lineHeight: { setting: 'bill_line_height', min: 1, max: 2, step: 0.1, zeroIsDefault: true },
  footerFontSizePt: {
    setting: 'bill_footer_font_size_pt',
    min: 7,
    max: 20,
    step: 0.5,
    zeroIsDefault: true,
  },
  footerAlign: { setting: 'bill_footer_align', min: -1, max: 1, step: 1, zeroIsDefault: false },
  hideCurrencySymbol: {
    setting: 'bill_hide_currency_symbol',
    min: 1,
    max: 1,
    step: 1,
    zeroIsDefault: true,
  },
  scalePct: { setting: 'bill_print_scale_pct', min: 80, max: 120, step: 1, zeroIsDefault: true },
  paddingMm: { setting: 'bill_print_padding_mm', min: 0, max: 5, step: 0.5, zeroIsDefault: false },
  topOffsetMm: {
    setting: 'bill_print_top_offset_mm',
    min: 0,
    max: 10,
    step: 0.5,
    zeroIsDefault: false,
  },
};

export const BILL_PRINT_CALIBRATION_FIELDS = Object.keys(
  BILL_PRINT_CALIBRATION_SPECS,
) as (keyof BillPrintCalibration)[];

export const DEFAULT_BILL_PRINT_CALIBRATION: BillPrintCalibration = {
  widthMm: 0,
  offsetMm: 0,
  fontSizePt: 0,
  qrSizeMm: 0,
  lineHeight: 0,
  footerFontSizePt: 0,
  footerAlign: 0,
  hideCurrencySymbol: 0,
  scalePct: 0,
  paddingMm: 0,
  topOffsetMm: 0,
};

function roundToStep(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toFixed(2)) || 0;
}

/** Clamps a stored or typed value onto the field's range and step; invalid input means default. */
export function normalizeBillPrintSetting(
  field: keyof BillPrintCalibration,
  value: unknown,
): number {
  const spec = BILL_PRINT_CALIBRATION_SPECS[field];
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed)) return 0;
  if (spec.zeroIsDefault && parsed <= 0) return 0;
  return roundToStep(Math.min(spec.max, Math.max(spec.min, parsed)), spec.step);
}

export function isBillPrintSettingValue(
  field: keyof BillPrintCalibration,
  value: unknown,
): boolean {
  const spec = BILL_PRINT_CALIBRATION_SPECS[field];
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  if (value === 0) return true;
  return (
    value >= spec.min &&
    value <= spec.max &&
    Math.abs(value / spec.step - Math.round(value / spec.step)) < 1e-6
  );
}

export function billPrintSettingError(field: keyof BillPrintCalibration): string {
  const spec = BILL_PRINT_CALIBRATION_SPECS[field];
  return `${spec.setting} must be ${spec.zeroIsDefault ? '0 or ' : ''}a multiple of ${spec.step} between ${spec.min} and ${spec.max}`;
}

/** Reads every calibration field from a settings map keyed by setting name. */
export function billPrintCalibrationFromSettings(
  source: Record<string, unknown> | null | undefined,
): BillPrintCalibration {
  const result = { ...DEFAULT_BILL_PRINT_CALIBRATION };
  for (const field of BILL_PRINT_CALIBRATION_FIELDS) {
    result[field] = normalizeBillPrintSetting(
      field,
      source?.[BILL_PRINT_CALIBRATION_SPECS[field].setting],
    );
  }
  return result;
}

export function billPrintCalibrationToSettings(
  calibration: BillPrintCalibration,
): Record<string, number> {
  return Object.fromEntries(
    BILL_PRINT_CALIBRATION_FIELDS.map((field) => [
      BILL_PRINT_CALIBRATION_SPECS[field].setting,
      normalizeBillPrintSetting(field, calibration[field]),
    ]),
  );
}

export const RECEIPT_LOGO_DIMENSION_MIN_MM = 5;
export const RECEIPT_LOGO_DIMENSION_MAX_MM = 100;
export const RECEIPT_LOGO_DIMENSION_STEP_MM = 0.5;

/** Typed logo width or height in mm; 0 means automatic (follow the size setting or aspect ratio). */
export function normalizeReceiptLogoDimensionMm(value: unknown): number {
  const parsed = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof parsed !== 'number' || !Number.isFinite(parsed) || parsed <= 0) return 0;
  const clamped = Math.min(
    RECEIPT_LOGO_DIMENSION_MAX_MM,
    Math.max(RECEIPT_LOGO_DIMENSION_MIN_MM, parsed),
  );
  return Math.round(clamped / RECEIPT_LOGO_DIMENSION_STEP_MM) * RECEIPT_LOGO_DIMENSION_STEP_MM;
}

export function isReceiptLogoDimensionMm(value: unknown): value is number {
  if (value === 0) return true;
  if (typeof value !== 'number' || !Number.isFinite(value)) return false;
  const steps = value / RECEIPT_LOGO_DIMENSION_STEP_MM;
  return (
    value >= RECEIPT_LOGO_DIMENSION_MIN_MM &&
    value <= RECEIPT_LOGO_DIMENSION_MAX_MM &&
    Math.abs(steps - Math.round(steps)) < 1e-9
  );
}

export interface ReceiptLogoBoxMm {
  readonly widthMm?: unknown;
  readonly heightMm?: unknown;
  /** Printer head resolution; absent means 8 dots/mm (203 dpi). */
  readonly dotsPerMm?: number;
}

/**
 * Exact printed logo size in dots from typed mm values. One value keeps the aspect ratio, two
 * values set both sides; width never exceeds the paper. Null when neither value is set.
 */
export function receiptLogoBoxDots(
  variantWidth: number,
  variantHeight: number,
  targetWidthDots: number,
  box: ReceiptLogoBoxMm,
): { width: number; height: number } | null {
  const dotsPerMm = box.dotsPerMm ?? RECEIPT_LOGO_DOTS_PER_MM;
  const widthDots = Math.round(normalizeReceiptLogoDimensionMm(box.widthMm) * dotsPerMm);
  const heightDots = Math.round(normalizeReceiptLogoDimensionMm(box.heightMm) * dotsPerMm);
  if (widthDots === 0 && heightDots === 0) return null;
  if (widthDots > 0 && heightDots > 0) {
    return { width: Math.min(widthDots, targetWidthDots), height: heightDots };
  }
  if (widthDots > 0) {
    const width = Math.min(widthDots, targetWidthDots);
    return { width, height: Math.max(1, Math.round((variantHeight * width) / variantWidth)) };
  }
  const width = Math.round((variantWidth * heightDots) / variantHeight);
  if (width <= targetWidthDots) return { width: Math.max(1, width), height: heightDots };
  return {
    width: targetWidthDots,
    height: Math.max(1, Math.round((variantHeight * targetWidthDots) / variantWidth)),
  };
}

export interface PackedLogoVariant {
  readonly width: number;
  readonly height: number;
  readonly dataBase64: string;
}

export interface ReceiptLogoData {
  readonly version: 1;
  readonly originalDataUrl: string;
  readonly variants: {
    readonly [widthDots: string]: PackedLogoVariant;
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function parseReceiptLogoData(value: ReceiptLogoData | string): ReceiptLogoData | null {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    if (value.length > MAX_LOGO_RASTER_JSON_LENGTH || !value.startsWith('{')) return null;
    try {
      parsed = JSON.parse(value) as unknown;
    } catch {
      return null;
    }
  }

  if (
    !isRecord(parsed) ||
    !hasExactKeys(parsed, ['version', 'originalDataUrl', 'variants']) ||
    parsed.version !== 1 ||
    typeof parsed.originalDataUrl !== 'string' ||
    parsed.originalDataUrl.length > MAX_LOGO_RASTER_JSON_LENGTH ||
    !isRecord(parsed.variants)
  ) {
    return null;
  }

  const variants = parsed.variants;
  const variantWidths = Object.keys(variants);
  if (
    variantWidths.length === 0 ||
    variantWidths.some((width) => width !== '384' && width !== '576')
  ) {
    return null;
  }

  for (const widthKey of variantWidths) {
    const variant = variants[widthKey];
    if (
      !isRecord(variant) ||
      !hasExactKeys(variant, ['width', 'height', 'dataBase64']) ||
      typeof variant.dataBase64 !== 'string' ||
      variant.dataBase64.length > MAX_LOGO_RASTER_JSON_LENGTH ||
      !Number.isSafeInteger(variant.width) ||
      (variant.width as number) <= 0 ||
      (variant.width as number) > Number(widthKey) ||
      !Number.isSafeInteger(variant.height) ||
      (variant.height as number) <= 0 ||
      (variant.height as number) > MAX_LOGO_HEIGHT_DOTS
    ) {
      return null;
    }

    const packedLength = Math.ceil((variant.width as number) / 8) * (variant.height as number);
    const base64Length = 4 * Math.ceil(packedLength / 3);
    if (
      !Number.isSafeInteger(packedLength) ||
      variant.dataBase64.length !== base64Length ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(variant.dataBase64)
    ) {
      return null;
    }
  }

  try {
    if (JSON.stringify(parsed).length > MAX_LOGO_RASTER_JSON_LENGTH) return null;
  } catch {
    return null;
  }

  return parsed as unknown as ReceiptLogoData;
}

/**
 * Pack a 1-bit row-major pixel array (1 = black, 0 = white) into MSB-first bytes
 * as required by ESC/POS GS v 0.
 */
export function pack1BitPixels(pixels: Uint8Array, width: number, height: number): Uint8Array {
  const widthBytes = Math.ceil(width / 8);
  const packed = new Uint8Array(widthBytes * height);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    const packedRowOffset = y * widthBytes;
    for (let x = 0; x < width; x += 1) {
      if (pixels[rowOffset + x] !== 0) {
        packed[packedRowOffset + Math.floor(x / 8)] |= 0x80 >> (x % 8);
      }
    }
  }

  return packed;
}

/**
 * Unpack MSB-first bytes into a 1-byte-per-pixel array (1 = black, 0 = white).
 */
export function unpack1BitPixels(packed: Uint8Array, width: number, height: number): Uint8Array {
  const widthBytes = Math.ceil(width / 8);
  const pixels = new Uint8Array(width * height);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * width;
    const packedRowOffset = y * widthBytes;
    for (let x = 0; x < width; x += 1) {
      const byte = packed[packedRowOffset + Math.floor(x / 8)];
      if ((byte & (0x80 >> (x % 8))) !== 0) {
        pixels[rowOffset + x] = 1;
      }
    }
  }

  return pixels;
}

/**
 * Find the non-white/non-transparent content bounding box of an RGBA image,
 * padded by `margin` pixels and clamped to the image bounds.
 * Falls back to the full image bounds if the image is blank or uniform white.
 */
export function findLogoContentBounds(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  margin = 4,
): { x: number; y: number; width: number; height: number } {
  if (width <= 0 || height <= 0 || rgba.length < width * height * 4) {
    return { x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) };
  }

  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      const a = rgba[idx + 3];
      if (a < 16) continue;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      const alphaNorm = a / 255;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) * alphaNorm + 255 * (1 - alphaNorm);
      if (lum < 250) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return { x: 0, y: 0, width, height };
  }

  const safeMargin = Math.max(0, Math.floor(margin));
  const x0 = Math.max(0, minX - safeMargin);
  const y0 = Math.max(0, minY - safeMargin);
  const x1 = Math.min(width - 1, maxX + safeMargin);
  const y1 = Math.min(height - 1, maxY + safeMargin);

  return {
    x: x0,
    y: y0,
    width: x1 - x0 + 1,
    height: y1 - y0 + 1,
  };
}

/**
 * Stretches the [min, max] luminance range of grayscale pixels (0..255) to [0, 255]
 * when the image has non-white content (`min < 245` and `max > min`) so colored or
 * low-contrast logos dither cleanly to 1-bit.
 */
export function normalizeGrayscaleContrast(grayscale: Float32Array): Float32Array {
  const out = new Float32Array(grayscale.length);
  if (grayscale.length === 0) return out;

  let min = 255;
  let max = 0;
  for (let i = 0; i < grayscale.length; i += 1) {
    const val = grayscale[i];
    if (val < min) min = val;
    if (val > max) max = val;
  }

  if (max <= min || min >= 245) {
    out.set(grayscale);
    return out;
  }

  const span = max - min;
  for (let i = 0; i < grayscale.length; i += 1) {
    out[i] = Math.min(255, Math.max(0, ((grayscale[i] - min) / span) * 255));
  }
  return out;
}

/**
 * Applies classic Floyd-Steinberg error-diffusion dithering to grayscale pixels.
 * Input: values 0..255 (0 = black, 255 = white).
 * Output: 1 for black (ink on thermal paper), 0 for white (no ink).
 */
export function ditherGrayscalePixels(
  grayscale: Float32Array,
  width: number,
  height: number,
): Uint8Array {
  const output = new Uint8Array(width * height);
  const buffer = new Float32Array(grayscale);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = y * width + x;
      const oldVal = buffer[idx];
      const newVal = oldVal < 128 ? 0 : 255;
      output[idx] = newVal === 0 ? 1 : 0; // 1 = black pixel
      const err = oldVal - newVal;

      if (x + 1 < width) {
        buffer[idx + 1] += (err * 7) / 16;
      }
      if (y + 1 < height) {
        if (x > 0) {
          buffer[(y + 1) * width + (x - 1)] += (err * 3) / 16;
        }
        buffer[(y + 1) * width + x] += (err * 5) / 16;
        if (x + 1 < width) {
          buffer[(y + 1) * width + (x + 1)] += (err * 1) / 16;
        }
      }
    }
  }

  return output;
}

/**
 * Center a pixel bitmap horizontally within a target dot width by padding with 0s.
 * `offsetDots` shifts it from centre, clamped so the bitmap stays inside the target width.
 */
export function centerPixels(
  sourcePixels: Uint8Array,
  sourceWidth: number,
  sourceHeight: number,
  targetWidthDots: number,
  offsetDots = 0,
): Uint8Array {
  if (sourceWidth === targetWidthDots) {
    return new Uint8Array(sourcePixels);
  }

  const padded = new Uint8Array(targetWidthDots * sourceHeight);
  const spare = Math.max(0, targetWidthDots - sourceWidth);
  const leftPad = Math.min(spare, Math.max(0, Math.floor(spare / 2) + Math.round(offsetDots)));
  const copyWidth = Math.min(sourceWidth, targetWidthDots);

  for (let y = 0; y < sourceHeight; y += 1) {
    const srcStart = y * sourceWidth;
    const dstStart = y * targetWidthDots + leftPad;
    for (let x = 0; x < copyWidth; x += 1) {
      padded[dstStart + x] = sourcePixels[srcStart + x];
    }
  }

  return padded;
}

function upscalePixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  factor: number,
): Uint8Array {
  if (factor === 1) return pixels;
  const outWidth = width * factor;
  const out = new Uint8Array(outWidth * height * factor);
  for (let y = 0; y < height * factor; y += 1) {
    const srcRow = Math.floor(y / factor) * width;
    for (let x = 0; x < outWidth; x += 1) {
      out[y * outWidth + x] = pixels[srcRow + Math.floor(x / factor)];
    }
  }
  return out;
}

function resamplePixels(
  pixels: Uint8Array,
  width: number,
  height: number,
  outWidth: number,
  outHeight: number,
): Uint8Array {
  const out = new Uint8Array(outWidth * outHeight);
  for (let y = 0; y < outHeight; y += 1) {
    const srcRow = Math.min(height - 1, Math.floor((y * height) / outHeight)) * width;
    for (let x = 0; x < outWidth; x += 1) {
      out[y * outWidth + x] =
        pixels[srcRow + Math.min(width - 1, Math.floor((x * width) / outWidth))];
    }
  }
  return out;
}

/**
 * Parse and resolve raster bands for the target printer width from stored logo data.
 * `scale` enlarges the logo by a whole-number factor, or by a free factor when `fractional`,
 * never past the paper width; `offsetDots` shifts it horizontally from centre.
 */
export function getLogoRasterBands(
  storedLogoData: ReceiptLogoData | string | null | undefined,
  targetWidthDots: number,
  maxBandHeight = DEFAULT_RASTER_MAX_BAND_HEIGHT,
  scale = 1,
  offsetDots = 0,
  fractional = false,
  box?: ReceiptLogoBoxMm,
): RasterBand[] {
  if (
    !storedLogoData ||
    !Number.isSafeInteger(targetWidthDots) ||
    targetWidthDots <= 0 ||
    targetWidthDots > MAX_LOGO_WIDTH_DOTS ||
    !Number.isSafeInteger(maxBandHeight) ||
    maxBandHeight <= 0 ||
    maxBandHeight > MAX_LOGO_HEIGHT_DOTS
  ) {
    return [];
  }

  const parsed = parseReceiptLogoData(storedLogoData);
  if (!parsed) return [];

  // Pick exact match or closest matching width variant
  const widths = Object.keys(parsed.variants)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
  if (widths.length === 0) return [];

  let selectedWidth = widths[0];
  if (parsed.variants[String(targetWidthDots)]) {
    selectedWidth = targetWidthDots;
  } else {
    // Pick largest variant that fits within targetWidthDots, or the smallest available
    const smaller = widths.filter((w) => w <= targetWidthDots);
    selectedWidth = smaller.length > 0 ? Math.max(...smaller) : Math.min(...widths);
  }

  const variant = parsed.variants[String(selectedWidth)];
  if (!variant) return [];

  try {
    const binaryStr =
      typeof atob === 'function'
        ? atob(variant.dataBase64)
        : Buffer.from(variant.dataBase64, 'base64').toString('binary');
    const packed = new Uint8Array(binaryStr.length);
    for (let i = 0; i < binaryStr.length; i += 1) {
      packed[i] = binaryStr.charCodeAt(i);
    }
    if (packed.length !== Math.ceil(variant.width / 8) * variant.height) return [];

    const source = unpack1BitPixels(packed, variant.width, variant.height);
    let width: number;
    let height: number;
    let unpacked: Uint8Array;
    const boxDots = box
      ? receiptLogoBoxDots(variant.width, variant.height, targetWidthDots, box)
      : null;
    if (boxDots) {
      width = boxDots.width;
      height = boxDots.height;
      unpacked = resamplePixels(source, variant.width, variant.height, width, height);
    } else if (fractional) {
      width = receiptLogoPrintedWidthDots(variant.width, targetWidthDots, scale);
      height = Math.max(1, Math.round((variant.height * width) / variant.width));
      unpacked = resamplePixels(source, variant.width, variant.height, width, height);
    } else {
      const factor = Math.max(
        1,
        Math.min(Math.floor(scale), Math.floor(targetWidthDots / variant.width)),
      );
      width = variant.width * factor;
      height = variant.height * factor;
      unpacked = upscalePixels(source, variant.width, variant.height, factor);
    }
    const centered = centerPixels(unpacked, width, height, targetWidthDots, offsetDots);
    const bands: RasterBand[] = [];
    for (let row = 0; row < height; row += maxBandHeight) {
      const heightDots = Math.min(maxBandHeight, height - row);
      bands.push({
        widthDots: targetWidthDots,
        heightDots,
        pixels: centered.slice(row * targetWidthDots, (row + heightDots) * targetWidthDots),
      });
    }
    return bands;
  } catch {
    return [];
  }
}

export interface LogoAutoEnableState {
  logoChanged: boolean;
  receiptLogo: string | null | undefined;
  pendingAutoEnable: boolean;
  visibilityOverriddenAfterUpload: boolean;
}

/**
 * Determines whether saving Store Details should automatically enable `bill_show_logo`.
 * Returns true only when a new non-empty logo was uploaded in the current editing
 * session and the merchant has not explicitly toggled Store Logo visibility since upload.
 */
export function shouldAutoEnableBillShowLogo(state: LogoAutoEnableState): boolean {
  return (
    state.logoChanged &&
    Boolean(state.receiptLogo) &&
    state.pendingAutoEnable &&
    !state.visibilityOverriddenAfterUpload
  );
}

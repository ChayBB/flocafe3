/**
 * Renderer/transport-neutral raster contract for ESC/POS thermal printing.
 *
 * This module is deliberately pure: it knows nothing about Electron, fonts,
 * printers, or transports. A profile must opt into raster explicitly before
 * callers may encode a band. Pixels are packed MSB-first as required by
 * ESC/POS GS v 0 (m=0).
 */

import type { ThermalPrinterCapabilities } from './thermal-capabilities';
import { isRasterHeaderSpec, type RasterHeaderSpec } from './receipt-header';

export const DEFAULT_RASTER_MAX_BAND_HEIGHT = 200;
const MAX_RASTER_WIDTH_DOTS = 8192;
export const GS_V_0_MODE = 0;

export type RasterTextDirection = 'ltr' | 'rtl';
export type RasterStyle =
  | 'normal'
  | 'bold'
  | 'double-height'
  | 'double-width'
  | 'font-b'
  | 'inverse'
  | 'boxed';
export type RasterLayoutKind = 'financial-summary' | 'financial-item' | 'kot-item';

export interface RasterTextLayout {
  readonly kind: RasterLayoutKind;
  readonly columns: readonly {
    readonly text: string;
    readonly align: 'left' | 'right' | 'center';
    readonly widthRatio?: number;
    /** Per-column font multiplier; only `kot-item` layouts use it. */
    readonly textScale?: number;
    /** Per-column weight; only `kot-item` layouts use it. */
    readonly bold?: boolean;
  }[];
}

export interface RasterBand {
  readonly widthDots: number;
  readonly heightDots: number;
  /** One byte per pixel, row-major. Non-zero pixels are printed black. */
  readonly pixels: Uint8Array;
}

/** A complete semantic unit rendered as one or more bounded raster bands. */
export interface RasterSemanticUnit {
  readonly unitId: string;
  readonly financial: boolean;
  readonly complete: boolean;
  readonly bands: readonly RasterBand[];
}

export interface RasterSemanticLineGroup {
  readonly groupId: string;
  readonly lineIndex: number;
  readonly lineCount: number;
  readonly sourceLines?: readonly string[];
  readonly sourceControlLines?: readonly string[];
  readonly sourceLayouts?: readonly (RasterTextLayout | undefined)[];
  /** Per source line font scale for raster rows, e.g. 1.3 prints that row 30% larger. */
  readonly sourceTextScales?: readonly (number | undefined)[];
  /** Per source line alignment, overriding the control line's centring. */
  readonly sourceAligns?: readonly ('left' | 'center' | 'right' | undefined)[];
  /** Per source line styles added to those the control line asks for. */
  readonly sourceStyles?: readonly (readonly RasterStyle[] | undefined)[];
  /** Extra dots between wrapped lines of every row in the group. */
  readonly lineSpacingDots?: number;
  /** Rasterize the group even when the printer could print its text natively. */
  readonly forceRaster?: boolean;
  /** Scale glyphs evenly by the text scale alone, ignoring double height and width. */
  readonly exactSize?: boolean;
  readonly financialSourceLines?: readonly boolean[];
  readonly financial?: boolean;
  /** Paints the group as one configured header band instead of line by line. */
  readonly header?: RasterHeaderSpec;
}

export interface RasterRenderRequest {
  readonly version: 1;
  readonly requestId: string;
  readonly text: string;
  readonly widthDots: number;
  readonly maxBandHeight: number;
  readonly direction: RasterTextDirection;
  readonly align?: 'left' | 'center' | 'right';
  readonly layout?: RasterTextLayout;
  readonly style: RasterStyle;
  readonly styles?: readonly RasterStyle[];
  /** Font and line-height multiplier, between 1 and {@link MAX_RASTER_TEXT_SCALE}. */
  readonly textScale?: number;
  /** Extra dots between wrapped lines. */
  readonly lineSpacingDots?: number;
  /** Break long text between words where possible; the default breaks between characters. */
  readonly wrap?: 'word';
  readonly financial: boolean;
  readonly maxLines: number;
  /** An optional data: URL for a font bundled by the application, never a network URL. */
  readonly bundledFont?: { readonly family: string; readonly dataUrl: string };
  /** A configured header band; `text` still carries the plain fallback lines. */
  readonly header?: RasterHeaderSpec;
}

export type RasterRenderResult =
  | {
      readonly version: 1;
      readonly requestId: string;
      readonly ok: true;
      readonly unit: RasterSemanticUnit;
    }
  | {
      readonly version: 1;
      readonly requestId: string;
      readonly ok: false;
      readonly code: 'invalid-request' | 'font-unavailable' | 'render-failed';
      readonly detail: string;
    };

export interface RasterIpcRequestMessage {
  readonly version: 1;
  readonly request: RasterRenderRequest;
}

export interface RasterIpcResultMessage {
  readonly version: 1;
  readonly result: RasterRenderResult;
}

export function rasterCapabilityEnabled(
  capabilities: ThermalPrinterCapabilities | undefined,
  mode: 'mixed' | 'whole-receipt' = 'mixed',
): boolean {
  return (
    capabilities?.raster.enabled === true &&
    Number.isSafeInteger(capabilities.raster.widthDots) &&
    capabilities.raster.widthDots > 0 &&
    capabilities.raster.widthDots <= MAX_RASTER_WIDTH_DOTS &&
    Number.isSafeInteger(capabilities.raster.maxBandHeight) &&
    capabilities.raster.maxBandHeight > 0 &&
    capabilities.raster.maxBandHeight <= DEFAULT_RASTER_MAX_BAND_HEIGHT &&
    capabilities.raster.modes.includes(mode)
  );
}

export function rasterWebUsbPathEnabled(
  capabilities: ThermalPrinterCapabilities | undefined,
  rendererAvailable: boolean,
  profileId: unknown,
): boolean {
  return (
    rasterCapabilityEnabled(capabilities, 'mixed') &&
    rendererAvailable &&
    typeof profileId === 'string' &&
    profileId.length > 0
  );
}

export function validateRasterBand(
  band: RasterBand,
  maxBandHeight = DEFAULT_RASTER_MAX_BAND_HEIGHT,
): void {
  if (!Number.isSafeInteger(maxBandHeight) || maxBandHeight <= 0 || maxBandHeight > 0xffff)
    throw new Error('Invalid maximum raster band height');
  if (!Number.isSafeInteger(band.widthDots) || band.widthDots <= 0)
    throw new Error('Raster width must be a positive integer');
  if (!Number.isSafeInteger(band.heightDots) || band.heightDots <= 0)
    throw new Error('Raster height must be a positive integer');
  if (band.heightDots > 0xffff) throw new Error('Raster height exceeds GS v 0 limit');
  if (band.heightDots > maxBandHeight)
    throw new Error(`Raster band exceeds maximum height of ${maxBandHeight}`);
  const widthBytes = Math.ceil(band.widthDots / 8);
  if (widthBytes > 0xffff) throw new Error('Raster width exceeds GS v 0 limit');
  const expectedLength = widthBytes * band.heightDots;
  if (band.pixels.length !== band.widthDots * band.heightDots) {
    throw new Error('Raster pixels must contain one value per pixel');
  }
  if (!Number.isSafeInteger(expectedLength)) throw new Error('Raster dimensions are too large');
}

/** Widens a band with `margin` white dots on each side. */
export function padRasterBand(
  band: RasterBand,
  margin: number,
  rightMargin: number = margin,
): RasterBand {
  if (margin <= 0 && rightMargin <= 0) return band;
  margin = Math.max(0, margin);
  const widthDots = band.widthDots + margin + Math.max(0, rightMargin);
  const pixels = new Uint8Array(widthDots * band.heightDots);
  for (let y = 0; y < band.heightDots; y += 1)
    pixels.set(
      band.pixels.subarray(y * band.widthDots, (y + 1) * band.widthDots),
      y * widthDots + margin,
    );
  return { widthDots, heightDots: band.heightDots, pixels };
}

/** Encode exactly one validated band using GS v 0, m=0 (normal density). */
export function encodeGsV0Band(
  band: RasterBand,
  maxBandHeight = DEFAULT_RASTER_MAX_BAND_HEIGHT,
): Uint8Array {
  validateRasterBand(band, maxBandHeight);
  const widthBytes = Math.ceil(band.widthDots / 8);
  const payload = new Uint8Array(widthBytes * band.heightDots);

  for (let y = 0; y < band.heightDots; y += 1) {
    for (let x = 0; x < band.widthDots; x += 1) {
      if (band.pixels[y * band.widthDots + x] !== 0) {
        payload[y * widthBytes + Math.floor(x / 8)] |= 0x80 >> (x % 8);
      }
    }
  }

  const command = new Uint8Array(8 + payload.length);
  command.set([
    0x1d,
    0x76,
    0x30,
    GS_V_0_MODE,
    widthBytes & 0xff,
    (widthBytes >> 8) & 0xff,
    band.heightDots & 0xff,
    (band.heightDots >> 8) & 0xff,
  ]);
  command.set(payload, 8);
  return command;
}

export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

/**
 * Encode complete semantic units in order. No partial unit is ever emitted;
 * this is the shared pre-transport guard used by backend and WebUSB callers.
 */
export function encodeRasterUnits(
  units: readonly RasterSemanticUnit[],
  capabilities: ThermalPrinterCapabilities,
  mode: 'mixed' | 'whole-receipt' = 'mixed',
): Uint8Array {
  if (!rasterCapabilityEnabled(capabilities, mode))
    throw new Error(`Raster ${mode} output is not enabled for this printer profile`);
  const parts: Uint8Array[] = [];
  for (const unit of units) {
    if (!unit.complete || unit.bands.length === 0) {
      throw new Error(
        unit.financial
          ? 'Financial raster unit is incomplete'
          : `Raster unit ${unit.unitId} is incomplete`,
      );
    }
    for (const band of unit.bands) {
      if (band.widthDots !== capabilities.raster.widthDots) {
        throw new Error(
          `Raster width ${band.widthDots} does not match profile width ${capabilities.raster.widthDots}`,
        );
      }
      parts.push(
        encodeGsV0Band(
          padRasterBand(
            band,
            capabilities.sideMarginDots ?? 0,
            capabilities.sideMarginRightDots ?? capabilities.sideMarginDots ?? 0,
          ),
          capabilities.raster.maxBandHeight,
        ),
      );
    }
  }
  return concatBytes(parts);
}

/** Diagnostic bands used by the capability-gated printer test page. */
export function buildRasterDiagnosticBands(
  widthDots: number,
  maxBandHeight = DEFAULT_RASTER_MAX_BAND_HEIGHT,
): RasterBand[] {
  if (!Number.isSafeInteger(widthDots) || widthDots <= 0 || widthDots > MAX_RASTER_WIDTH_DOTS)
    throw new Error('Invalid diagnostic raster width');
  if (
    !Number.isSafeInteger(maxBandHeight) ||
    maxBandHeight <= 0 ||
    maxBandHeight > DEFAULT_RASTER_MAX_BAND_HEIGHT
  ) {
    throw new Error('Invalid diagnostic raster band height');
  }
  const makeBand = (
    heightDots: number,
    yOffset: number,
    pixel: (x: number, y: number) => boolean,
  ): RasterBand => ({
    widthDots,
    heightDots,
    pixels: Uint8Array.from({ length: widthDots * heightDots }, (_, index) => {
      const x = index % widthDots;
      const y = yOffset + Math.floor(index / widthDots);
      return pixel(x, y) ? 1 : 0;
    }),
  });
  const bands: RasterBand[] = [];
  const appendBands = (heightDots: number, pixel: (x: number, y: number) => boolean): void => {
    for (let offset = 0; offset < heightDots; offset += maxBandHeight) {
      bands.push(makeBand(Math.min(maxBandHeight, heightDots - offset), offset, pixel));
    }
  };
  appendBands(48, (x) => x >= 8 && x < widthDots - 8);
  appendBands(48, (x, y) => Math.floor(x / 8) % 2 === Math.floor(y / 8) % 2);
  appendBands(24, () => true);
  bands.forEach((band) => validateRasterBand(band, maxBandHeight));
  return bands;
}

/** Tested compatibility path; callers must opt into the profile's whole-receipt mode. */
export function encodeWholeReceiptRaster(
  unit: RasterSemanticUnit,
  capabilities: ThermalPrinterCapabilities,
  cutMode: 'full' | 'partial',
): Uint8Array {
  return concatBytes([
    encodeRasterUnits([unit], capabilities, 'whole-receipt'),
    encodeRasterFeedAndCut(cutMode),
  ]);
}

export type MixedPrintPart =
  | { readonly kind: 'native'; readonly bytes: Uint8Array }
  | { readonly kind: 'raster'; readonly unit: RasterSemanticUnit };

/**
 * Assemble transport-neutral mixed output. Native bytes are copied verbatim;
 * raster parts are encoded in order, so backend and WebUSB share this boundary.
 */
export function encodeMixedPrintParts(
  parts: readonly MixedPrintPart[],
  capabilities: ThermalPrinterCapabilities,
  cutMode: 'full' | 'partial',
): Uint8Array {
  const encoded: Uint8Array[] = [];
  for (const part of parts) {
    encoded.push(
      part.kind === 'native'
        ? new Uint8Array(part.bytes)
        : encodeRasterUnits([part.unit], capabilities),
    );
  }
  encoded.push(encodeRasterFeedAndCut(cutMode));
  return concatBytes(encoded);
}

/** Standard trailing feed and profile-selected cut used by all raw paths. */
export function encodeRasterFeedAndCut(cutMode: 'full' | 'partial', feedLines = 5): Uint8Array {
  if (!Number.isSafeInteger(feedLines) || feedLines < 0 || feedLines > 255)
    throw new Error('Invalid raster feed count');
  return new Uint8Array([
    0x1b,
    0x64,
    feedLines,
    ...(cutMode === 'partial' ? [0x1d, 0x56, 0x42, 0x00] : [0x1d, 0x56, 0x00]),
  ]);
}

export function isBundledFontDataUrl(dataUrl: unknown): boolean {
  return (
    typeof dataUrl === 'string' &&
    dataUrl.length <= 4_000_000 &&
    /^data:font\/(?:woff2?|truetype|opentype);base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)
  );
}

export const MAX_RASTER_TEXT_SCALE = 4;
export const MIN_RASTER_TEXT_SCALE = 0.5;
export const MAX_RASTER_LINE_SPACING_DOTS = 64;
const RASTER_STYLES: readonly RasterStyle[] = [
  'normal',
  'bold',
  'double-height',
  'double-width',
  'font-b',
  'inverse',
  'boxed',
];
const isTextScale = (value: unknown): boolean =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= MIN_RASTER_TEXT_SCALE &&
  value <= MAX_RASTER_TEXT_SCALE;

export function isRasterRenderRequest(value: unknown): value is RasterRenderRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<RasterRenderRequest>;
  return (
    request.version === 1 &&
    typeof request.requestId === 'string' &&
    request.requestId.length > 0 &&
    request.requestId.length <= 128 &&
    typeof request.text === 'string' &&
    request.text.length <= 16_000 &&
    Number.isSafeInteger(request.widthDots) &&
    (request.widthDots as number) > 0 &&
    (request.widthDots as number) <= MAX_RASTER_WIDTH_DOTS &&
    Number.isSafeInteger(request.maxBandHeight) &&
    (request.maxBandHeight as number) > 0 &&
    (request.maxBandHeight as number) <= DEFAULT_RASTER_MAX_BAND_HEIGHT &&
    (request.direction === 'ltr' || request.direction === 'rtl') &&
    (request.align === undefined ||
      request.align === 'left' ||
      request.align === 'center' ||
      request.align === 'right') &&
    (request.textScale === undefined || isTextScale(request.textScale)) &&
    (request.wrap === undefined || request.wrap === 'word') &&
    (request.lineSpacingDots === undefined ||
      (Number.isSafeInteger(request.lineSpacingDots) &&
        (request.lineSpacingDots as number) >= 0 &&
        (request.lineSpacingDots as number) <= MAX_RASTER_LINE_SPACING_DOTS)) &&
    (request.layout === undefined ||
      (!!request.layout &&
        (request.layout.kind === 'financial-summary' ||
          request.layout.kind === 'financial-item' ||
          (request.layout.kind === 'kot-item' && request.layout.columns.length === 2)) &&
        Array.isArray(request.layout.columns) &&
        request.layout.columns.length >= 2 &&
        (request.layout.columns.length <= 3 ||
          (request.layout.columns.length === 4 &&
            request.layout.columns.every(
              (column) => !!column && typeof column.widthRatio === 'number',
            ))) &&
        request.layout.columns.every(
          (column) =>
            !!column &&
            typeof column.text === 'string' &&
            column.text.length <= 16_000 &&
            (column.align === 'left' || column.align === 'right' || column.align === 'center') &&
            (column.widthRatio === undefined ||
              (typeof column.widthRatio === 'number' &&
                Number.isFinite(column.widthRatio) &&
                column.widthRatio > 0 &&
                column.widthRatio <= 1)) &&
            (column.textScale === undefined || isTextScale(column.textScale)) &&
            (column.bold === undefined || typeof column.bold === 'boolean'),
        ) &&
        request.layout.columns.reduce(
          (sum, col) => sum + (typeof col?.widthRatio === 'number' ? col.widthRatio : 0),
          0,
        ) <= 1.000001)) &&
    RASTER_STYLES.includes(request.style as RasterStyle) &&
    (request.styles === undefined ||
      (Array.isArray(request.styles) &&
        request.styles.length > 0 &&
        request.styles.length <= RASTER_STYLES.length &&
        request.styles.every((style) => RASTER_STYLES.includes(style)))) &&
    typeof request.financial === 'boolean' &&
    (request.header === undefined || isRasterHeaderSpec(request.header)) &&
    Number.isSafeInteger(request.maxLines) &&
    (request.maxLines as number) > 0 &&
    (request.maxLines as number) <= 256 &&
    (request.bundledFont === undefined ||
      (!!request.bundledFont &&
        typeof request.bundledFont === 'object' &&
        typeof request.bundledFont.family === 'string' &&
        /^[A-Za-z0-9 _-]{1,64}$/.test(request.bundledFont.family) &&
        isBundledFontDataUrl(request.bundledFont.dataUrl)))
  );
}

function isRasterBand(value: unknown): value is RasterBand {
  if (!value || typeof value !== 'object') return false;
  const band = value as Partial<RasterBand>;
  return (
    Number.isSafeInteger(band.widthDots) &&
    (band.widthDots as number) > 0 &&
    Number.isSafeInteger(band.heightDots) &&
    (band.heightDots as number) > 0 &&
    band.pixels instanceof Uint8Array &&
    band.pixels.length === (band.widthDots as number) * (band.heightDots as number)
  );
}

function isRasterSemanticUnit(value: unknown): value is RasterSemanticUnit {
  if (!value || typeof value !== 'object') return false;
  const unit = value as Partial<RasterSemanticUnit>;
  return (
    typeof unit.unitId === 'string' &&
    typeof unit.financial === 'boolean' &&
    typeof unit.complete === 'boolean' &&
    Array.isArray(unit.bands) &&
    unit.bands.every(isRasterBand)
  );
}

export function isRasterRenderResult(value: unknown): value is RasterRenderResult {
  if (!value || typeof value !== 'object') return false;
  const result = value as Partial<RasterRenderResult>;
  if (result.version !== 1 || typeof result.requestId !== 'string') return false;
  if (result.ok === true) return isRasterSemanticUnit(result.unit);
  return (
    result.ok === false &&
    (result.code === 'invalid-request' ||
      result.code === 'font-unavailable' ||
      result.code === 'render-failed') &&
    typeof result.detail === 'string'
  );
}

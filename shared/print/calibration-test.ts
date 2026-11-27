/**
 * The printer calibration test page: a ruler, edge and centre marks, and the active calibration,
 * so the shop can see exactly where the head prints. It never touches orders, bills, or payments.
 */

import type { RasterBand } from './raster';
import { padToDisplayCells } from './width';
import type { PaperLayout, PrinterPaperCalibration } from './paper-calibration';

function blankBand(widthDots: number, heightDots: number): RasterBand & { pixels: Uint8Array } {
  return {
    widthDots,
    heightDots,
    pixels: new Uint8Array(widthDots * heightDots),
  };
}

function fill(
  band: RasterBand & { pixels: Uint8Array },
  x0: number,
  y0: number,
  width: number,
  height: number,
): void {
  const x1 = Math.min(band.widthDots, x0 + width);
  const y1 = Math.min(band.heightDots, y0 + height);
  for (let y = Math.max(0, y0); y < y1; y += 1) {
    band.pixels.fill(1, y * band.widthDots + Math.max(0, x0), y * band.widthDots + x1);
  }
}

function dashedVertical(band: RasterBand & { pixels: Uint8Array }, x: number, dash = 6): void {
  for (let y = 0; y < band.heightDots; y += dash * 2) fill(band, x - 1, y, 2, dash);
}

/** Box top with a millimetre ruler and a dashed centre line, `widthDots` wide. */
export function buildCalibrationRulerBand(widthDots: number, dotsPerMm: number): RasterBand {
  const height = 56;
  const band = blankBand(widthDots, height);
  fill(band, 0, 0, widthDots, 3);
  fill(band, 0, 0, 3, height);
  fill(band, widthDots - 3, 0, 3, height);
  const baseline = height - 8;
  fill(band, 0, baseline, widthDots, 2);
  const mm = Math.floor(widthDots / dotsPerMm);
  for (let i = 0; i <= mm; i += 1) {
    const x = Math.min(widthDots - 2, Math.round(i * dotsPerMm));
    const tick = i % 10 === 0 ? 28 : i % 5 === 0 ? 18 : 10;
    fill(band, x, baseline - tick, 2, tick);
  }
  dashedVertical(band, Math.floor(widthDots / 2));
  return band;
}

/** Left, centre, and right black bars inside the box sides, closing with the box bottom. */
export function buildCalibrationBarsBand(widthDots: number, dotsPerMm: number): RasterBand {
  const height = 112;
  const band = blankBand(widthDots, height);
  fill(band, 0, 0, 3, height);
  fill(band, widthDots - 3, 0, 3, height);
  fill(band, 0, height - 3, widthDots, 3);
  const barWidth = Math.max(8, Math.round(2.5 * dotsPerMm));
  const barHeight = Math.round(height * 0.7);
  const top = Math.round((height - barHeight) / 2);
  fill(band, 0, top, barWidth, barHeight);
  fill(band, Math.round((widthDots - barWidth) / 2), top, barWidth, barHeight);
  fill(band, widthDots - barWidth, top, barWidth, barHeight);
  dashedVertical(band, Math.floor(widthDots / 2));
  return band;
}

/** "LEFT  CENTER  RIGHT" spread across the line. */
export function calibrationEdgeLabels(columns: number): string {
  const center = 'CENTER';
  const leftSpace = Math.max(1, Math.floor((columns - center.length) / 2) - 4);
  const rightSpace = Math.max(1, columns - 4 - leftSpace - center.length - 5);
  return `LEFT${' '.repeat(leftSpace)}${center}${' '.repeat(rightSpace)}RIGHT`;
}

/** Ruler numbers every 10 mm placed on the text grid. */
export function calibrationRulerNumbers(
  columns: number,
  contentDots: number,
  dotsPerMm: number,
): string {
  const cells = Array<string>(columns).fill(' ');
  const cellDots = contentDots / columns;
  const mm = Math.floor(contentDots / dotsPerMm);
  for (let value = 0; value <= mm; value += 10) {
    const label = String(value);
    const centerCell = Math.round((value * dotsPerMm) / cellDots);
    const start = Math.min(
      columns - label.length,
      Math.max(0, centerCell - Math.floor(label.length / 2)),
    );
    if (cells.slice(start, start + label.length).some((cell) => cell !== ' ')) continue;
    for (let i = 0; i < label.length; i += 1) cells[start + i] = label[i];
  }
  return cells.join('').replace(/\s+$/, '');
}

function mm(value: number): string {
  return `${Number(value.toFixed(1))} mm`;
}

export interface CalibrationTestInput {
  printerName: string;
  profileLabel: string;
  paperMm: number;
  dpi: number;
  dotsPerMm: number;
  headDots: number;
  columns: number;
  calibration: PrinterPaperCalibration;
  layout: PaperLayout;
  /** Pre-encoded ruler and bars (raster printers only). */
  rulerBytes?: Uint8Array;
  barsBytes?: Uint8Array;
}

function rawLine(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `{RAW_BYTES:${btoa(binary)}}`;
}

function valueRow(label: string, value: string, columns: number): string {
  return `${padToDisplayCells(label, Math.max(1, columns - value.length))}${value}`;
}

function textBars(columns: number): string {
  const cells = Array<string>(columns).fill(' ');
  cells[0] = '#';
  cells[Math.floor((columns - 1) / 2)] = '#';
  cells[columns - 1] = '#';
  return cells.join('');
}

/** Document lines for the calibration test page. */
export function buildCalibrationTestLines(input: CalibrationTestInput): string[] {
  const { columns, calibration, layout, dotsPerMm } = input;
  const rule = '-'.repeat(columns);
  const lines = [
    '{INIT}',
    '{CENTER}{BOLD}{DOUBLE_HEIGHT}FLOCAFE CALIBRATION{/DOUBLE_HEIGHT}{/BOLD}{/CENTER}',
    `{CENTER}${input.paperMm} mm / ${input.dpi} DPI{/CENTER}`,
    `{CENTER}${input.printerName}{/CENTER}`,
    '',
    calibrationEdgeLabels(columns),
  ];
  if (input.rulerBytes && input.barsBytes) {
    lines.push(rawLine(input.rulerBytes));
    lines.push(calibrationRulerNumbers(columns, layout.contentDots, dotsPerMm));
  } else {
    lines.push(`|${'-'.repeat(Math.max(0, columns - 2))}|`);
  }
  lines.push(
    '',
    '{CENTER}Horizontal alignment test{/CENTER}',
    '{CENTER}ทดสอบตัวอักษรภาษาไทย{/CENTER}',
    `{CENTER}${'1234567890'.repeat(2).slice(0, columns)}{/CENTER}`,
    '',
  );
  if (input.barsBytes) lines.push(rawLine(input.barsBytes));
  else lines.push(textBars(columns));
  lines.push(
    rule,
    valueRow('Profile', input.profileLabel, columns),
    valueRow('Head', `${input.headDots} dots / ${mm(input.headDots / dotsPerMm)}`, columns),
    valueRow(
      'Print area',
      `${layout.contentDots} dots / ${mm(layout.contentDots / dotsPerMm)}`,
      columns,
    ),
    valueRow('Columns', String(columns), columns),
    valueRow(
      'Left / Right margin',
      `${mm(calibration.leftMarginMm)} / ${mm(calibration.rightMarginMm)}`,
      columns,
    ),
    valueRow(
      'Top / Bottom margin',
      `${mm(calibration.topMarginMm)} / ${mm(calibration.bottomMarginMm)}`,
      columns,
    ),
    valueRow('Offset', mm(calibration.offsetMm), columns),
    valueRow('Alignment', calibration.align, columns),
    valueRow(
      'Feed before cut',
      calibration.cutFeedMode === 'custom' ? mm(calibration.cutFeedMm) : 'default',
      columns,
    ),
    valueRow('Feed after cut', mm(calibration.feedAfterCutMm), columns),
    valueRow('Cut', calibration.autoCut ? calibration.cutMode : 'off', columns),
    valueRow(
      'Blank left / right',
      `${mm(layout.leftDots / dotsPerMm)} / ${mm(layout.rightDots / dotsPerMm)}`,
      columns,
    ),
  );
  if (layout.clipped) lines.push('{BOLD}Shift narrowed the print area{/BOLD}');
  lines.push(
    '',
    `{CENTER}${'- '.repeat(Math.max(0, Math.floor((columns - 10) / 4)))}CUT LINE${' -'.repeat(Math.max(0, Math.floor((columns - 10) / 4)))}{/CENTER}`,
    '{CUT}',
  );
  return lines;
}

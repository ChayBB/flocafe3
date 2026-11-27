/**
 * Canvas painter for configured bill header bands (shop name, or the table box beside the
 * order, invoice and date lines). Serialized into the Electron raster surface next to
 * paintRasterRequest, so it must stay self-contained: no imports or module-level values.
 */
import type { RasterRenderRequest, RasterRenderResult } from './raster';

export interface HeaderCanvasContext {
  font: string;
  textBaseline: string;
  textAlign: string;
  fillStyle: unknown;
  strokeStyle: unknown;
  lineWidth: number;
  measureText(text: string): { width: number };
  fillRect(x: number, y: number, width: number, height: number): void;
  fillText(text: string, x: number, y: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  closePath(): void;
  stroke(): void;
  getImageData(
    x: number,
    y: number,
    width: number,
    height: number,
  ): { readonly data: ArrayLike<number> };
}

export interface HeaderCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d', options?: { alpha?: boolean }): HeaderCanvasContext | null;
}

export function paintHeaderRaster(
  request: RasterRenderRequest,
  createCanvas: () => HeaderCanvas,
): RasterRenderResult {
  const fail = (detail: string): RasterRenderResult => ({
    version: 1,
    requestId: request.requestId,
    ok: false,
    code: 'render-failed',
    detail,
  });
  try {
    const spec = request.header;
    if (!spec) return fail('Header request has no header spec');
    const layout = spec.layout;
    const canvas = createCanvas();
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) return fail('Canvas 2D context is unavailable');
    if (typeof Intl.Segmenter !== 'function') return fail('Grapheme segmentation is unavailable');
    const width = request.widthDots;
    const dpm = spec.dotsPerMm;
    const pxPerPt = (dpm * 25.4) / 72;
    const fallback =
      '"Segoe UI", "Noto Sans Thai", "Leelawadee UI", Thonburi, Tahoma, "Noto Sans", sans-serif';
    const family = request.bundledFont
      ? JSON.stringify(request.bundledFont.family) + ', ' + fallback
      : fallback;
    const fontOf = (pt: number, bold: boolean) =>
      (bold ? '700 ' : '400 ') + Math.max(1, Math.round(pt * pxPerPt)) + 'px ' + family;
    const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
    const measure = (text: string, font: string) => {
      context.font = font;
      return context.measureText(text).width;
    };
    // Breaks at spaces when it can and inside a word only when a word alone is too wide,
    // so long order and invoice numbers wrap whole rather than being cut.
    const wrap = (text: string, font: string, maxWidth: number): string[] => {
      const lines: string[] = [];
      let current = '';
      const limit = Math.max(1, maxWidth);
      for (const word of text.split(/(\s+)/)) {
        if (!word) continue;
        const candidate = current + word;
        if (measure(candidate, font) <= limit) {
          current = candidate;
          continue;
        }
        if (current.trim()) lines.push(current.trimEnd());
        current = word.trimStart();
        if (measure(current, font) <= limit) continue;
        let piece = '';
        for (const { segment } of segmenter.segment(current)) {
          if (piece && measure(piece + segment, font) > limit) {
            lines.push(piece);
            piece = segment;
          } else piece += segment;
        }
        current = piece;
      }
      if (current.trim() || lines.length === 0) lines.push(current.trimEnd());
      return lines;
    };
    type Run = { text: string; font: string; size: number; x: number; y: number; align: string };
    const runs: Run[] = [];
    let height = 0;
    let box: { x: number; y: number; w: number; h: number } | null = null;
    const mm = (value: number) => Math.round(value * dpm);
    const offset = (value: number) => Math.round(value * dpm);

    if (spec.kind === 'shop-name') {
      const font = fontOf(layout.shopNamePt, layout.shopNameBold);
      const size = Math.round(layout.shopNamePt * pxPerPt);
      const shift = offset(layout.shopNameOffsetMm);
      const left = Math.max(0, shift);
      const right = Math.max(0, -shift);
      const available = Math.max(1, width - left - right);
      const lines = wrap(spec.shopName ?? '', font, available);
      const lineHeight = Math.round(size * 1.25);
      // Thai vowels and tone marks rise above the em box, so the first line gets headroom.
      let y = mm(layout.shopNameSpacingMm) + Math.round(size * 0.3);
      for (const text of lines) {
        const x =
          layout.shopNameAlign === 'center'
            ? left + available / 2
            : layout.shopNameAlign === 'right'
              ? left + available
              : left;
        runs.push({ text, font, size, x, y, align: layout.shopNameAlign });
        y += lineHeight;
      }
      height = y + mm(1);
    } else {
      const top = mm(layout.groupTopMm);
      const shift = offset(layout.groupOffsetMm);
      const available = Math.max(1, width - Math.abs(shift));
      const border = layout.tableBorder ? Math.max(1, mm(layout.tableBorderMm)) : 0;
      const pad = mm(layout.tablePaddingMm);
      const boxW = Math.min(mm(layout.tableWidthMm), available);
      const gap = mm(layout.gapMm);
      const inner = Math.max(1, boxW - 2 * (pad + border));
      const labelFont = fontOf(layout.tableLabelPt, false);
      const numberFont = fontOf(layout.tableNumberPt, layout.tableNumberBold);
      const labelSize = Math.round(layout.tableLabelPt * pxPerPt);
      const numberSize = Math.round(layout.tableNumberPt * pxPerPt);
      const boxLines = [
        ...wrap(spec.tableLabel ?? '', labelFont, inner).map((text) => ({
          text,
          font: labelFont,
          size: labelSize,
        })),
        ...wrap(spec.tableName ?? '', numberFont, inner).map((text) => ({
          text,
          font: numberFont,
          size: numberSize,
        })),
      ].filter((line) => line.text);
      const boxContent = boxLines.reduce((sum, line) => sum + Math.round(line.size * 1.15), 0);
      const boxH = Math.max(mm(layout.tableHeightMm), boxContent + 2 * (pad + border));
      const infoMax = Math.max(1, available - boxW - gap);
      const infoParts = [
        { text: spec.orderNumber ?? '', pt: layout.ordPt, bold: layout.ordBold },
        { text: spec.invoiceNumber ?? '', pt: layout.invPt, bold: layout.invBold },
        { text: spec.dateText ?? '', pt: layout.datePt, bold: false },
      ].filter((part) => part.text.trim());
      const infoLines = infoParts.flatMap((part) => {
        const font = fontOf(part.pt, part.bold);
        const size = Math.round(part.pt * pxPerPt);
        return wrap(part.text.trim(), font, infoMax).map((text) => ({ text, font, size }));
      });
      const lineHeightOf = (size: number) => Math.round(size * layout.infoLineHeight);
      const infoH = infoLines.reduce((sum, line) => sum + lineHeightOf(line.size), 0);
      const infoW = infoLines.reduce(
        (max, line) => Math.max(max, measure(line.text, line.font)),
        0,
      );
      const groupW = Math.min(available, boxW + gap + Math.ceil(infoW));
      const groupH = Math.max(boxH, infoH);
      const slack = width - groupW;
      const base =
        layout.groupAlign === 'center' ? slack / 2 : layout.groupAlign === 'right' ? slack : 0;
      const x0 = Math.round(Math.min(Math.max(0, slack), Math.max(0, base + shift)));
      const boxY = top + Math.round((groupH - boxH) / 2);
      if (border > 0) box = { x: x0, y: boxY, w: boxW, h: boxH };
      let y = boxY + Math.round((boxH - boxContent) / 2);
      for (const line of boxLines) {
        runs.push({
          text: line.text,
          font: line.font,
          size: line.size,
          x: x0 + boxW / 2,
          y,
          align: 'center',
        });
        y += Math.round(line.size * 1.15);
      }
      y = top + Math.round((groupH - infoH) / 2);
      for (const line of infoLines) {
        const lh = lineHeightOf(line.size);
        runs.push({
          text: line.text,
          font: line.font,
          size: line.size,
          x: x0 + boxW + gap,
          y: y + Math.round((lh - line.size) / 2),
          align: 'left',
        });
        y += lh;
      }
      height = top + groupH + mm(layout.groupBottomMm);
    }

    canvas.width = width;
    canvas.height = Math.max(1, Math.ceil(height));
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, canvas.height);
    context.fillStyle = '#000';
    context.textBaseline = 'top';
    for (const run of runs) {
      context.font = run.font;
      context.textAlign = run.align;
      context.fillText(run.text, run.x, run.y);
    }
    if (box) {
      const line = Math.max(1, Math.round(layout.tableBorderMm * dpm));
      const half = line / 2;
      const x = box.x + half;
      const y = box.y + half;
      const w = box.w - line;
      const h = box.h - line;
      const r = Math.min(Math.round(layout.tableRadiusMm * dpm), w / 2, h / 2);
      context.strokeStyle = '#000';
      context.lineWidth = line;
      context.beginPath();
      context.moveTo(x + r, y);
      context.arcTo(x + w, y, x + w, y + h, r);
      context.arcTo(x + w, y + h, x, y + h, r);
      context.arcTo(x, y + h, x, y, r);
      context.arcTo(x, y, x + w, y, r);
      context.closePath();
      context.stroke();
    }
    const image = context.getImageData(0, 0, width, canvas.height).data;
    const pixels = new Uint8Array(width * canvas.height);
    for (let i = 0; i < pixels.length; i++) pixels[i] = image[i * 4] < 128 ? 1 : 0;
    const bands = [];
    for (let start = 0; start < canvas.height; start += request.maxBandHeight) {
      const bandHeight = Math.min(request.maxBandHeight, canvas.height - start);
      bands.push({
        widthDots: width,
        heightDots: bandHeight,
        pixels: pixels.slice(start * width, (start + bandHeight) * width),
      });
    }
    return {
      version: 1,
      requestId: request.requestId,
      ok: true,
      unit: { unitId: request.requestId, financial: false, complete: true, bands },
    };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

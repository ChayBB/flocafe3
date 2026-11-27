import type { Bill } from '@/lib/types';
import { normalizeBillPrintSetting, type BillPrintCalibration } from '@print/image-raster';
import {
  generateBillHtml,
  printHtmlInWindow,
  resolveThermalPrintArea,
  type PaperSize,
  type ReceiptTenant,
  type WebPrintOptions,
} from './web-print';

export const PATTERN_BOX_WIDTHS_MM = [60, 64, 66, 68, 70, 72] as const;
export const REFERENCE_LINE_MM = 50;
const TEST_QR_TEXT = 'FLOCAFE-CALIBRATION-TEST';

export interface CalibrationPatternInfo {
  title: string;
  printerLine: string;
  methodLine: string;
  referenceLabel: string;
  measureHint: string;
}

const mm = (value: number) => `${Math.round(value * 100) / 100}mm`;

/** Left edge of a box of `widthMm` on the page, placed the way the bill is (centred plus offset). */
export function patternBoxLeftMm(pageMm: number, widthMm: number, offsetMm: number): number {
  const slack = Math.max(0, pageMm - widthMm);
  return Math.min(slack, Math.max(0, slack / 2 + offsetMm));
}

function rulerHtml(pageMm: number): string {
  const ticks: string[] = [];
  for (let x = 0; x <= Math.floor(pageMm); x += 1) {
    const height = x % 10 === 0 ? 4 : x % 5 === 0 ? 2.5 : 1.5;
    ticks.push(
      `<span class="tick" style="left:${mm(x)};height:${mm(height)}"></span>` +
        (x % 10 === 0 ? `<span class="tick-label" style="left:${mm(x)}">${x}</span>` : ''),
    );
  }
  return `<div class="ruler" style="width:${mm(pageMm)}">${ticks.join('')}</div>`;
}

/** A physical test page printed through the same browser print path as bills, never scaled. */
export function generateCalibrationPatternHtml(opts: {
  paperSize: PaperSize;
  calibration: Partial<BillPrintCalibration>;
  info: CalibrationPatternInfo;
  qrDataUrl?: string;
}): string {
  const area = resolveThermalPrintArea(opts.paperSize, { calibration: opts.calibration });
  const page = area.pageMm;
  const offset = opts.calibration.offsetMm ?? 0;
  const boxes = PATTERN_BOX_WIDTHS_MM.filter((width) => width <= page)
    .map((width) => {
      const left = patternBoxLeftMm(page, width, offset);
      return `<div class="box" style="width:${mm(width)};margin-left:${mm(left)}"><span>L</span><b>${width} mm</b><span>R</span></div>`;
    })
    .join('');
  const contentStyle = `width:${mm(area.widthMm)};margin-left:${mm(area.leftMm)}`;
  const escape = (text: string) =>
    text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${escape(opts.info.title)}</title><style>
    @font-face { font-family: 'Sarabun'; src: url('/fonts/Sarabun-Regular.ttf') format('truetype'); font-weight: 400; }
    @font-face { font-family: 'Sarabun'; src: url('/fonts/Sarabun-Bold.ttf') format('truetype'); font-weight: 700; }
    @page { size: ${page}mm auto; margin: 0; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { width: ${mm(page)}; margin: 0; }
    body { font-family: 'Sarabun', 'Leelawadee UI', Tahoma, sans-serif; font-size: 10px; color: #000; padding-top: 2mm; }
    .content { text-align: center; }
    .info { margin: 1mm 0; line-height: 1.3; }
    .info strong { font-size: 12px; }
    .ruler { position: relative; height: 8mm; border-top: 0.3mm solid #000; margin: 2mm 0 1mm; }
    .tick { position: absolute; top: 0; width: 0.25mm; background: #000; }
    .tick-label { position: absolute; top: 4.2mm; font-size: 8px; transform: translateX(-50%); }
    .boxes { position: relative; padding: 1mm 0; }
    .boxes::after { content: ''; position: absolute; top: 0; bottom: 0; left: ${mm(page / 2)}; border-left: 0.3mm dashed #000; }
    .box { display: flex; justify-content: space-between; align-items: center; height: 6mm; border: 0.3mm solid #000; margin-bottom: 1mm; padding: 0 1mm; font-size: 9px; background: #fff; position: relative; z-index: 1; }
    .reference { margin: 3mm 0 1mm; height: 4mm; border-left: 0.3mm solid #000; border-right: 0.3mm solid #000; position: relative; }
    .reference::before { content: ''; position: absolute; left: 0; right: 0; top: 50%; border-top: 0.4mm solid #000; }
    .label { font-size: 9px; }
    .sample { margin-top: 2mm; font-size: 12px; line-height: 1.4; }
    .prices { width: 100%; border-collapse: collapse; margin-top: 1mm; font-size: 11px; }
    .prices td { padding: 0.5mm 0; }
    .prices td:last-child { text-align: right; white-space: nowrap; }
    .prices tr.total td { border-top: 0.3mm solid #000; font-weight: 700; }
    .qr { width: 30mm; height: 30mm; margin: 2mm auto 0; display: block; image-rendering: pixelated; }
  </style></head><body>
    <div class="content info" style="${contentStyle}">
      <strong>${escape(opts.info.title)}</strong><br>${escape(opts.info.printerLine)}<br>${escape(opts.info.methodLine)}
    </div>
    ${rulerHtml(page)}
    <div class="boxes">${boxes}</div>
    <div class="reference" style="width:${mm(REFERENCE_LINE_MM)};margin-left:${mm(patternBoxLeftMm(page, REFERENCE_LINE_MM, offset))}"></div>
    <div class="label" style="${contentStyle}">${escape(opts.info.referenceLabel)}</div>
    <div class="label" style="${contentStyle}">${escape(opts.info.measureHint)}</div>
    <div class="sample" style="${contentStyle}">
      ข้าวผัดกะเพราหมึก ต้มยำกุ้ง ผัดไทย
      <table class="prices">
        <tr><td>ข้าวผัดกะเพราหมึก</td><td>1</td><td>90</td></tr>
        <tr><td>ต้มยำกุ้งน้ำข้น</td><td>2</td><td>1,250.00</td></tr>
        <tr class="total"><td>ยอดรวมทั้งสิ้น</td><td></td><td>1,340.00</td></tr>
      </table>
    </div>
    ${opts.qrDataUrl ? `<img class="qr" src="${opts.qrDataUrl}" alt="">` : ''}
  </body></html>`;
}

async function testQrDataUrl(): Promise<string | undefined> {
  try {
    const { default: QRCode } = await import('qrcode');
    return await QRCode.toDataURL(TEST_QR_TEXT, { margin: 0, width: 240 });
  } catch {
    return undefined;
  }
}

function openPrintWindow(): Window {
  const printWindow = window.open('', '_blank', 'width=800,height=600');
  if (!printWindow) throw new Error('Popup window was blocked by browser');
  return printWindow;
}

/** Prints the calibration pattern through the browser print dialog, as bills are. */
export async function printCalibrationPattern(
  opts: Parameters<typeof generateCalibrationPatternHtml>[0],
): Promise<void> {
  const printWindow = openPrintWindow();
  try {
    const html = generateCalibrationPatternHtml({ ...opts, qrDataUrl: await testQrDataUrl() });
    await printHtmlInWindow(printWindow, html);
  } catch (error) {
    if (!printWindow.closed) printWindow.close();
    throw error;
  }
}

/** A made-up bill for checking placement; its QR encodes test text, never a payment. */
export function sampleCalibrationBill(): Bill {
  const createdAt = new Date().toISOString();
  return {
    id: 0,
    bill_number: 'INV-TEST-0001',
    order_id: 0,
    subtotal: 1340,
    tax_amount: 0,
    discount_amount: 0,
    service_charge: 0,
    total: 1340,
    paid_amount: 0,
    payment_status: 'unpaid',
    created_at: createdAt,
    order: {
      id: 0,
      order_number: 'ORD-TEST-0001',
      type: 'dine_in',
      status: 'served',
      subtotal: 1340,
      total: 1340,
      created_at: createdAt,
      items: [
        {
          id: 1,
          product_id: 'test-1',
          product_name: 'ข้าวผัดกะเพราหมึก',
          quantity: 1,
          unit_price: 90,
          total_price: 90,
          status: 'served',
        },
        {
          id: 2,
          product_id: 'test-2',
          product_name: 'ต้มยำกุ้งน้ำข้น',
          quantity: 2,
          unit_price: 625,
          total_price: 1250,
          status: 'served',
        },
      ],
      table: { id: 'test', name: '99', capacity: 4, status: 'occupied', is_active: true },
    },
  } as unknown as Bill;
}

/** Prints the sample bill with the given calibration through the browser print dialog. */
export async function printSampleCalibrationBill(
  tenant: ReceiptTenant,
  opts: WebPrintOptions,
): Promise<void> {
  const printWindow = openPrintWindow();
  try {
    const html = generateBillHtml(sampleCalibrationBill(), tenant, {
      ...opts,
      paymentQrDataUrl: await testQrDataUrl(),
      isReprint: false,
    });
    await printHtmlInWindow(printWindow, html);
  } catch (error) {
    if (!printWindow.closed) printWindow.close();
    throw error;
  }
}

/** Scale that makes the printed reference line measure exactly 50 mm; null for an unusable reading. */
export function suggestScalePct(measuredMm: number, currentPct: number): number | null {
  if (!Number.isFinite(measuredMm) || measuredMm < 25 || measuredMm > 100) return null;
  const current = currentPct > 0 ? currentPct : 100;
  return normalizeBillPrintSetting(
    'scalePct',
    Math.round((current * REFERENCE_LINE_MM) / measuredMm),
  );
}

/** Offset that evens the measured paper margins either side of a box; negative moves left. */
export function suggestOffsetMm(
  leftMm: number,
  rightMm: number,
  currentOffsetMm: number,
): number | null {
  if (![leftMm, rightMm].every((value) => Number.isFinite(value) && value >= 0 && value <= 40))
    return null;
  return normalizeBillPrintSetting('offsetMm', currentOffsetMm + (rightMm - leftMm) / 2);
}

/** Paper margins either side of the content, assuming the driver's printable width is centred on the paper. */
export function physicalMarginsMm(opts: {
  paperMm: number;
  printableMm: number;
  leftMm: number;
  widthMm: number;
}): { leftMm: number; rightMm: number; overflowMm: number } {
  const hardMargin = Math.max(0, (opts.paperMm - opts.printableMm) / 2);
  const left = hardMargin + opts.leftMm;
  const overflow = Math.max(0, opts.leftMm + opts.widthMm - opts.printableMm);
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    leftMm: round(left),
    rightMm: round(Math.max(0, opts.paperMm - left - opts.widthMm)),
    overflowMm: round(overflow),
  };
}

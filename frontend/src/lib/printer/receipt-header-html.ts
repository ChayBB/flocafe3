import { headerTableNumber, type ReceiptHeaderLayout } from '@print/receipt-header';

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

const justify = { left: 'flex-start', center: 'center', right: 'flex-end' } as const;

/** Offsets pad the opposite side, so a shift never pushes content past the print area. */
function offsetPadding(offsetMm: number): string {
  return offsetMm >= 0 ? `padding-left: ${offsetMm}mm;` : `padding-right: ${-offsetMm}mm;`;
}

/** Styles for the configured shop name and header group, in physical units on the bill page. */
export function receiptHeaderCss(layout: ReceiptHeaderLayout): string {
  return `
    .hdr-name { font-size: ${layout.shopNamePt}pt; font-weight: ${layout.shopNameBold ? 700 : 400}; text-align: ${layout.shopNameAlign}; margin: ${layout.shopNameSpacingMm}mm 0 1mm; ${offsetPadding(layout.shopNameOffsetMm)} line-height: 1.2; overflow-wrap: anywhere; color: #000; }
    .hdr-group { display: flex; align-items: center; justify-content: ${justify[layout.groupAlign]}; gap: ${layout.gapMm}mm; margin: ${layout.groupTopMm}mm 0 ${layout.groupBottomMm}mm; ${offsetPadding(layout.groupOffsetMm)} color: #000; }
    .hdr-table { flex: 0 0 ${layout.tableWidthMm}mm; width: ${layout.tableWidthMm}mm; min-height: ${layout.tableHeightMm}mm; padding: ${layout.tablePaddingMm}mm; border: ${layout.tableBorder ? `${layout.tableBorderMm}mm solid #000` : 'none'}; border-radius: ${layout.tableRadiusMm}mm; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; line-height: 1.1; overflow-wrap: anywhere; min-width: 0; }
    .hdr-table-label { font-size: ${layout.tableLabelPt}pt; font-weight: 400; }
    .hdr-table-number { font-size: ${layout.tableNumberPt}pt; font-weight: ${layout.tableNumberBold ? 700 : 400}; max-width: 100%; }
    .hdr-info { display: flex; flex-direction: column; min-width: 0; line-height: ${layout.infoLineHeight}; overflow-wrap: anywhere; }
    .hdr-ord { font-size: ${layout.ordPt}pt; font-weight: ${layout.ordBold ? 700 : 400}; }
    .hdr-inv { font-size: ${layout.invPt}pt; font-weight: ${layout.invBold ? 700 : 400}; }
    .hdr-date { font-size: ${layout.datePt}pt; font-weight: 400; }`;
}

export function receiptShopNameHtml(name: string): string {
  return `<div class="hdr-name">${escapeHtml(name)}</div>`;
}

/** Table box beside the order, invoice and date lines; identifiers wrap, never truncate. */
export function receiptHeaderGroupHtml(parts: {
  tableLabel: string;
  tableName: string;
  orderNumber: string;
  /** Already-escaped invoice markup, so a caller can keep its direction isolation. */
  invoiceHtml: string;
  /** Already-escaped date markup. */
  dateHtml: string;
}): string {
  const order = parts.orderNumber.trim();
  return `<div class="hdr-group" dir="ltr">
      <div class="hdr-table"><span class="hdr-table-label" dir="auto">${escapeHtml(parts.tableLabel)}</span><span class="hdr-table-number" dir="auto">${escapeHtml(headerTableNumber(parts.tableName))}</span></div>
      <div class="hdr-info">
        ${order ? `<span class="hdr-ord">${escapeHtml(order)}</span>` : ''}
        ${parts.invoiceHtml ? `<span class="hdr-inv">${parts.invoiceHtml}</span>` : ''}
        ${parts.dateHtml ? `<span class="hdr-date" dir="auto">${parts.dateHtml}</span>` : ''}
      </div>
    </div>`;
}

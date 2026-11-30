/** Thermal-width bill printing using browser print dialog for merchants without hardware printers. */

import type { Bill, Tenant } from '@/lib/types';
import { receiptChargeLines } from '@/lib/charges';
import toast from 'react-hot-toast';
import type { PrintWarning } from './warnings';
import {
  getCountryByCode,
  getCurrencyFractionDigits,
  getCurrencySymbol,
  resolveIntlCurrencyDisplay,
  formatCurrencyForTenant,
  formatNumberForTenant,
  formatDateForTenant,
} from '@/lib/countries';
import { columnsForReceiptPaperSize } from '@print/width';
import { normalizePrinterTextSize, type PrinterTextSize } from '@print/text-size';
import {
  normalizeBillPrintSetting,
  type BillPrintCalibration,
  normalizeReceiptLogoDimensionMm,
  normalizeReceiptLogoOffsetMm,
  normalizeReceiptLogoSize,
  type ReceiptLogoSize,
} from '@print/image-raster';
import { parseDbTimestamp } from '@/lib/utils';
import { loadLocaleMessages } from '@/lib/i18n/loader';
import {
  buildFrontendBillDocument,
  ensurePrintLanguagesLoaded,
  printLabelResolver,
  resolveBillPrintLanguages,
  resolveReadyBillPrintLanguages,
} from './print-document';
import { LANGUAGES, type Language } from '@/lib/i18n/languages';
import {
  getBlock,
  type BusinessHeaderBlock,
  type CustomerBlock,
  type DirectionalText,
  type DocumentMetaBlock,
  type ItemTableBlock,
  type MessageBlock,
  type PaymentsBlock,
  paymentDisplayRows,
  type TaxBreakdownBlock,
  type TotalsBlock,
} from '@print/document';
import type { ResolvedPrintLanguages, TextDirection } from '@print/types';
import type { ReceiptHeaderLayout } from '@print/receipt-header';
import {
  receiptHeaderCss,
  receiptHeaderGroupHtml,
  receiptShopNameHtml,
} from './receipt-header-html';

export type PaperSize = 'thermal58' | 'thermal80';

/** The slice of a tenant a browser receipt needs to render locale-correctly. */
export type ReceiptTenant = Pick<
  Tenant,
  | 'business_name'
  | 'currency'
  | 'country'
  | 'timezone'
  | 'currency_display'
  | 'number_digits'
  | 'calendar'
>;

/** Encodes HTML entity characters so database-sourced values can't inject markup/scripts into the bill print window. */
export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Render one kernel-annotated value with bidi-isolated LTR span when RTL. */

/** Medium (the original size) caps the logo at 120px; slider scales grow that cap linearly. */
function receiptLogoImgAttrs(
  logoSize: unknown,
  logoOffsetMm: unknown,
  logoWidthMm: unknown,
  logoHeightMm: unknown,
): string {
  const size = normalizeReceiptLogoSize(logoSize);
  const widthMm = normalizeReceiptLogoDimensionMm(logoWidthMm);
  const heightMm = normalizeReceiptLogoDimensionMm(logoHeightMm);
  const styles: string[] = [];
  if (widthMm > 0 || heightMm > 0) {
    styles.push(
      'max-width: 100%',
      'max-height: none',
      `width: ${widthMm > 0 ? `${widthMm}mm` : 'auto'}`,
      `height: ${heightMm > 0 ? `${heightMm}mm` : 'auto'}`,
    );
  } else if (typeof size === 'number') {
    styles.push('max-width: 100%', `max-height: ${Math.round(60 * size)}px`);
  }
  const offsetMm = normalizeReceiptLogoOffsetMm(logoOffsetMm);
  if (offsetMm !== 0) styles.push('position: relative', `left: ${offsetMm}mm`);
  const className =
    typeof size === 'number' || widthMm > 0 || heightMm > 0
      ? 'receipt-logo'
      : `receipt-logo receipt-logo--${size}`;
  return `class="${className}"${styles.length > 0 ? ` style="${styles.join('; ')}"` : ''}`;
}
function directionalValue(value: DirectionalText | null, base: TextDirection): string {
  if (!value) return '';
  if (value.direction === 'ltr' && base === 'rtl') {
    return `<span class="ltr" dir="ltr">${escapeHtml(value.text)}</span>`;
  }
  return escapeHtml(value.text);
}

export interface WebPrintOptions {
  paperSize?: PaperSize;
  /** Per-printer text size ('normal' | 'large' | 'extra_large'). Default: 'normal'. */
  textSize?: PrinterTextSize;
  /** Exact column count the configured printer declares; overrides `paperSize`. */
  columns?: number;
  includeTaxId?: boolean;
  taxRegistrationNumber?: string;
  address?: string;
  phone?: string;
  footerNote?: string;
  businessName?: string;
  showBusinessName?: boolean;
  showLogo?: boolean;
  receiptLogo?: string;
  receiptLogoRaster?: string;
  receiptLogoSize?: ReceiptLogoSize;
  receiptLogoOffsetMm?: number;
  receiptLogoWidthMm?: number;
  receiptLogoHeightMm?: number;
  showTaxBreakdown?: boolean;
  showCustomerName?: boolean;
  showCustomerPhone?: boolean;
  deliveryShowCustomerPhoneAlways?: boolean;
  showTableNumber?: boolean;
  /** Print the Order Number in a large bold callout banner on customer receipts. */
  showLargeOrderNumber?: boolean;
  /** Ignored for browser receipts: HTML uses locale currency formatting and code fallback. */
  useUnicode?: boolean;
  /** Show a large "REPRINT" banner so a reprinted bill can't be mistaken for the original. */
  isReprint?: boolean;
  /** Hide trailing .00 on printed amounts while keeping non-zero decimals. */
  trimDecimals?: boolean;
  /** UI language used when resolving an inherited receipt language policy. */
  language?: Language;
  /** Resolved receipt languages supplied by the caller's print policy. */
  languages?: ResolvedPrintLanguages;
  /** PromptPay QR (PNG data URL) for the bill total, printed centred under the footer. */
  paymentQrDataUrl?: string;
  /** PromptPay account holder printed under the "scan to pay" line; empty prints nothing. */
  paymentQrAccountName?: string;
  /** Fetches the payment QR after the print window opens; resolving undefined prints no QR. */
  loadPaymentQr?: () => Promise<PaymentQrImage | undefined>;
  /** Printer calibration: print area, position, font size, QR size, and line spacing. */
  printCalibration?: Partial<BillPrintCalibration>;
  /** Saved shop-name and table/order header layout; null or absent keeps the built-in header. */
  headerLayout?: ReceiptHeaderLayout | null;
}

export interface PaymentQrImage {
  dataUrl: string;
  accountName?: string;
}

/** A named account reads caption, name, then QR; without a name the caption stays under the QR. */
function paymentQrBlock(
  dataUrl: string | undefined,
  caption: string,
  accountName?: string,
): string {
  if (!dataUrl?.startsWith('data:image/')) return '';
  const image = `<img class="payment-qr" src="${escapeHtml(dataUrl)}" alt="QR" />`;
  const captionHtml = `<p class="payment-qr-caption">${escapeHtml(caption)}</p>`;
  const name = accountName?.trim();
  return name
    ? `${captionHtml}<p class="payment-qr-account">${escapeHtml(name)}</p>${image}`
    : `${image}${captionHtml}`;
}

/** Resolve tax-id label printed on receipt (special case for Iranian Economic Code). */
function resolveTaxIdLabel(country: string | undefined, lang: Language): string {
  if (country?.toUpperCase() === 'IR') return printLabelResolver('receipt.economicCode', lang);
  return getCountryByCode(country ?? '')?.taxIdLabel || 'Tax ID';
}

/** Ensure the requested receipt language messages are loaded in memory. */
export async function ensureReceiptMessagesLoaded(lang: Language): Promise<Language[]> {
  try {
    await loadLocaleMessages(lang);
    return [];
  } catch {
    return [lang];
  }
}

/** Generate HTML for A4/A5 printing and open print dialog. */
export async function printWebBill(
  bill: Bill,
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
  reservedWindow?: Window | null,
): Promise<PrintWarning[]> {
  // 1. Open popup window synchronously to maintain transient user activation
  const printWindow =
    reservedWindow === undefined
      ? typeof window !== 'undefined'
        ? window.open('', '_blank', 'width=800,height=600')
        : null
      : reservedWindow;
  if (!printWindow && typeof document === 'undefined') {
    toast.error('Please allow popups to print bills');
    throw new Error('Popup window was blocked by browser');
  }

  // Ensure print policy and language bundles are loaded before synchronous document build.
  let warnings: PrintWarning[];
  let html: string;
  try {
    const languages = opts.languages ?? (await resolveReadyBillPrintLanguages(opts.language));
    const failedLanguages = await ensurePrintLanguagesLoaded(languages);
    const loadedQr = opts.paymentQrDataUrl
      ? undefined
      : await opts.loadPaymentQr?.().catch(() => undefined);
    const paymentQrDataUrl = opts.paymentQrDataUrl ?? loadedQr?.dataUrl;
    const paymentQrAccountName = opts.paymentQrDataUrl
      ? opts.paymentQrAccountName
      : loadedQr?.accountName;
    warnings = failedLanguages.map((language) => ({
      field: 'receipt language',
      text: language,
      message: `Receipt language "${language}" could not be loaded, so English labels were used. Check the locale bundle and retry.`,
      kind: 'locale' as const,
    }));
    html = generateBillHtml(bill, tenant, {
      ...opts,
      languages,
      paymentQrDataUrl,
      paymentQrAccountName,
    });
  } catch (error) {
    if (printWindow && !printWindow.closed) printWindow.close();
    throw error;
  }

  if (!printWindow) {
    await printHtmlInHiddenFrame(html);
    return warnings;
  }

  await printHtmlInWindow(printWindow, html);
  return warnings;
}

/** Writes a ready document into a print window and opens the print dialog once its images decode. */
export function printHtmlInWindow(printWindow: Window, html: string): Promise<void> {
  if (printWindow.closed) {
    throw new Error('Print window was closed before receipt could be printed');
  }

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;

    const cleanup = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const settle = (err?: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (err) {
        if (!printWindow.closed) printWindow.close();
        reject(err);
      } else {
        resolve();
      }
    };

    let printing = false;
    const triggerPrint = () => {
      if (settled || printing) return;
      printing = true;
      // The logo and payment QR are images: printing before they decode leaves them blank.
      void whenImagesReady(printWindow.document).then(printNow);
    };

    const printNow = () => {
      if (settled) return;
      try {
        if (printWindow.closed) {
          settle(new Error('Print window was closed before receipt could be printed'));
          return;
        }
        printWindow.addEventListener?.('afterprint', () => {
          if (!printWindow.closed) printWindow.close();
        });
        printWindow.print();
        settle();
      } catch (err) {
        console.error('Failed to trigger print on window:', err);
        toast.error('Failed to open print dialog');
        settle(err instanceof Error ? err : new Error(String(err)));
      }
    };

    try {
      printWindow.document.open();
      printWindow.document.write(html);
      printWindow.document.close();

      if (printWindow.document.readyState === 'complete') {
        triggerPrint();
      } else {
        printWindow.onload = () => {
          triggerPrint();
        };

        // Poll window state to prevent hanging promise if user closes popup while loading
        let elapsed = 0;
        pollTimer = setInterval(() => {
          elapsed += 50;
          if (printWindow.closed) {
            settle(new Error('Print window was closed before receipt could be printed'));
          } else if (printWindow.document.readyState === 'complete' || elapsed >= 3000) {
            triggerPrint();
          }
        }, 50);
      }
    } catch (err) {
      console.error('Failed to write receipt to print window:', err);
      toast.error('Failed to open print dialog');
      settle(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

const IMAGE_WAIT_MS = 2000;

/** Resolves once every image and web font in the document has loaded (or failed), or after a short cap. */
function whenImagesReady(doc: Document): Promise<void> {
  const pending: Promise<unknown>[] = Array.from(doc.images).map((img) =>
    img.decode ? img.decode().catch(() => undefined) : Promise.resolve(),
  );
  if (doc.fonts?.ready) pending.push(doc.fonts.ready.catch(() => undefined));
  if (pending.length === 0) return Promise.resolve();
  return Promise.race([
    Promise.all(pending).then(() => undefined),
    new Promise<void>((resolve) => setTimeout(resolve, IMAGE_WAIT_MS)),
  ]);
}

/** Prints through an off-screen iframe, which the popup blocker does not apply to. */
function printHtmlInHiddenFrame(html: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    const remove = () => {
      if (frame.parentNode) frame.parentNode.removeChild(frame);
    };
    frame.onload = () => {
      try {
        const frameWindow = frame.contentWindow;
        if (!frameWindow) throw new Error('Print frame is unavailable');
        frameWindow.addEventListener('afterprint', remove);
        frameWindow.focus();
        frameWindow.print();
        setTimeout(remove, 60_000);
        resolve();
      } catch (err) {
        remove();
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}

// Document → HTML rendering
/** Generate HTML string for bill (for preview or PDF generation). */
export function generateBillHtml(
  bill: Bill,
  tenant: ReceiptTenant,
  opts: WebPrintOptions = {},
): string {
  const {
    paperSize = 'thermal58',
    includeTaxId = false,
    taxRegistrationNumber,
    address,
    phone,
    footerNote,
    businessName,
    showBusinessName = true,
    showLogo = false,
    receiptLogo,
    receiptLogoRaster,
    receiptLogoSize,
    receiptLogoOffsetMm,
    receiptLogoWidthMm,
    receiptLogoHeightMm,
    showTaxBreakdown = true,
    showCustomerName = true,
    showCustomerPhone = true,
    deliveryShowCustomerPhoneAlways,
    showTableNumber = true,
    isReprint = false,
    trimDecimals = false,
  } = opts;

  const languages = resolvePrintLanguages(opts);
  const lang = languages[0] as Language;
  const pointsUnit = lang === 'th' ? 'คะแนน' : 'pts';

  const document = buildFrontendBillDocument(bill, tenant, {
    columns: opts.columns ?? columnsForReceiptPaperSize(paperSize === 'thermal80' ? 80 : 58),
    businessName: showBusinessName ? (businessName ?? tenant.business_name) : undefined,
    address,
    phone,
    footerNote,
    taxRegistrationNumber,
    includeTaxId: includeTaxId && !!taxRegistrationNumber,
    taxIdLabel: resolveTaxIdLabel(tenant.country, lang),
    showBusinessName,
    showLogo,
    receiptLogo,
    receiptLogoRaster,
    receiptLogoSize,
    receiptLogoOffsetMm,
    receiptLogoWidthMm,
    receiptLogoHeightMm,
    showTaxBreakdown,
    showCustomerName,
    showCustomerPhone,
    deliveryShowCustomerPhoneAlways,
    showTableNumber,
    showLargeOrderNumber: opts.showLargeOrderNumber,
    isReprint,
    trimDecimals,
    languages,
  });
  const base = document.direction.base;
  const dir = base;
  const localeTag = LANGUAGES[lang]?.locale ?? lang;

  const header = getBlock(document, 'business-header') as BusinessHeaderBlock | undefined;
  const meta = getBlock(document, 'document-meta') as DocumentMetaBlock | undefined;
  const customer = getBlock(document, 'customer') as CustomerBlock | undefined;
  const itemsBlock = getBlock(document, 'item-table') as ItemTableBlock | undefined;
  const breakdown = getBlock(document, 'tax-breakdown') as TaxBreakdownBlock | undefined;
  const totals = getBlock(document, 'totals') as TotalsBlock | undefined;
  const payments = getBlock(document, 'payments') as PaymentsBlock | undefined;
  const messages = getBlock(document, 'message') as MessageBlock | undefined;

  // Presentation labels come from the document or fallback to shared catalog.
  const metaTableLabel = documentLabel(meta?.table?.label, 'pos.tableLabel', lang);
  const L = {
    billNumber: documentLabel(meta?.billNumberLabel, 'receipt.billNumber', lang),
    date: documentLabel(meta?.dateLabel, 'receipt.date', lang),
    table: stripLabelPlaceholder(metaTableLabel),
    customer: documentLabel(customer?.nameLabel, 'pos.customer', lang),
    customerNo: documentLabel(customer?.phoneLabel, 'print.numberShort', lang),
    deliveryAddress: documentLabel(customer?.addressLabel, 'print.deliverySlip.address', lang),
    totalTax: surfaceLabel(totals?.tax?.label, 'pos.tax', 'receipt.totalTax', lang),
    deliveryCharge: surfaceLabel(
      totals?.deliveryCharge?.label,
      'pos.delivery',
      'receipt.deliveryCharge',
      lang,
    ),
    packagingCharge: documentLabel(totals?.packagingCharge?.label, 'pos.packaging', lang),
    grandTotal: surfaceLabel(
      totals?.grandTotal?.label,
      'print.grandTotal',
      'receipt.grandTotal',
      lang,
    ),
    taxDetails: breakdown?.heading.primary ?? printLabelResolver('receipt.taxDetails', lang),
    paymentsHeader: payments?.heading.primary ?? printLabelResolver('receipt.payments', lang),
    netPaid: printLabelResolver('receipt.netPaid', lang),
    thankYou: surfaceLabel(messages?.thankYou, 'print.thankYouShort', 'receipt.thankYou', lang),
    taxIncluded: messages?.taxIncluded.primary ?? printLabelResolver('receipt.taxIncluded', lang),
    printBill: printLabelResolver('receipt.printBill', lang),
    scanToPay: printLabelResolver('receipt.scanToPay', lang),
  };

  const invoiceNumberLabel = L.billNumber;
  const netPaidLabel = netPaidLabelFor(L.netPaid);
  const printArea = resolveThermalPrintArea(paperSize, {
    calibration: opts.printCalibration,
    textSize: opts.textSize,
  });
  const headerLayout = opts.headerLayout ?? null;
  const styles =
    getPaperStyles(paperSize, opts.textSize) +
    thermalPrintAreaStyles(printArea) +
    (headerLayout ? receiptHeaderCss(headerLayout) : '');

  const items = itemsBlock?.rows ?? [];
  const itemisedCharges = receiptChargeLines(totals?.chargesBreakdown);
  const itemisedChargeIds = new Set(itemisedCharges.map((charge) => charge.id));
  const hideCurrencySymbol =
    normalizeBillPrintSetting('hideCurrencySymbol', opts.printCalibration?.hideCurrencySymbol) > 0;
  const fmtAmount = (value: number) =>
    formatAmount(value, tenant, trimDecimals, hideCurrencySymbol);
  const fmtQuantity = (value: number) =>
    formatNumberForTenant(Number(value) || 0, tenant.country, { digits: tenant.number_digits });

  const hasTax = totals?.tax != null || (breakdown != null && breakdown.lines.length > 0);
  const largeOrderNumber =
    meta?.showLargeOrderNumber === true
      ? (meta.orderNumber?.text ?? '').trim().replace(/^#/, '')
      : '';
  const receiptDate = meta
    ? escapeHtml(formatReceiptDate(meta.timestamp.text, tenant, LANGUAGES[lang]?.locale ?? lang))
    : '';
  const tableName = meta?.table?.name.text.trim() ?? '';
  const orderNumberText = (meta?.orderNumber?.text ?? '').trim().replace(/^#/, '');
  const tableBlock =
    meta && tableName && headerLayout
      ? receiptHeaderGroupHtml({
          tableLabel: L.table,
          tableName,
          orderNumber: orderNumberText,
          invoiceHtml: directionalValue(meta.invoiceNumber, base),
          dateHtml: receiptDate,
        })
      : meta && tableName
        ? `<div class="bill-meta">
      <div class="table-box"><span class="table-box-label">${escapeHtml(L.table)}</span><span class="table-box-number">${escapeHtml(/^\d$/.test(tableName) ? tableName.padStart(2, '0') : tableName)}</span></div>
      <div class="bill-meta-lines">
        ${orderNumberText ? `<strong dir="ltr">${escapeHtml(orderNumberText)}</strong>` : ''}
        <span>${directionalValue(meta.invoiceNumber, base)}</span>
        <span>${receiptDate}</span>
      </div>
    </div>`
        : '';

  return `<!DOCTYPE html>
<html lang="${localeTag}" dir="${dir}">
<head>
  <meta charset="utf-8">
  <title>${escapeHtml(invoiceNumberLabel)} ${escapeHtml(meta?.invoiceNumber.text ?? '')}</title>
  <style>
    ${styles}
    @media print {
      .no-print { display: none !important; }
      body { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="bill-container">
    ${messages?.reprintBanner ? `<div class="reprint-banner">${escapeHtml(messages.reprintBanner.primary)}</div>` : ''}
    ${messages?.onlineOrderBanner ? `<div class="online-order-banner">${escapeHtml(messages.onlineOrderBanner.label.primary)}${messages.onlineOrderBanner.platform.text ? `<div class="online-order-detail">${escapeHtml(messages.onlineOrderBanner.platform.text)}</div>` : ''}${messages.onlineOrderBanner.externalOrderId.text ? `<div class="online-order-detail">#${escapeHtml(messages.onlineOrderBanner.externalOrderId.text)}</div>` : ''}</div>` : ''}
    <!-- Header -->
    <div class="header">
      ${header?.logo && header.logo.startsWith('data:image/') ? `<div class="logo-container"><img ${receiptLogoImgAttrs(header.logoSize, header.logoOffsetMm, header.logoWidthMm, header.logoHeightMm)} src="${escapeHtml(header.logo)}" alt="Logo" /></div>` : ''}
      ${header?.name ? (headerLayout ? receiptShopNameHtml(header.name.text) : `<h1>${escapeHtml(header.name.text)}</h1>`) : ''}
      ${header?.address ? `<p>${escapeHtml(header.address.text).replace(/\n/g, '<br>')}</p>` : ''}
      ${header?.phone && header.phoneLabel ? `<p>${escapeHtml(header.phoneLabel.primary)}: ${directionalValue(header.phone, base)}</p>` : ''}
      ${header?.taxId ? `<p>${escapeHtml(header.taxId.label.primary)}: ${directionalValue(header.taxId.value, base)}</p>` : ''}
    </div>

    <!-- Bill Details -->
    ${largeOrderNumber && !tableBlock ? `<div class="order-number-banner" dir="ltr" style="direction: ltr; unicode-bidi: isolate;">#${escapeHtml(largeOrderNumber)}</div>` : ''}
    ${tableBlock}
    <div class="bill-details">
      <table>
        ${
          tableBlock
            ? ''
            : `<tr><td colspan="2"><strong>${escapeHtml(invoiceNumberLabel)}</strong> ${meta ? directionalValue(meta.invoiceNumber, base) : ''}</td></tr>
        <tr><td colspan="2"><strong>${escapeHtml(L.date)}</strong> ${receiptDate}</td></tr>`
        }
        ${customer?.heading ? `<tr><td colspan="2"><strong>${escapeHtml(customer.heading.primary)}</strong></td></tr>` : ''}
        ${customer?.name ? `<tr><td><strong>${escapeHtml(L.customer)}</strong> ${escapeHtml(customer.name.text)}</td><td></td></tr>` : ''}
        ${customer?.phone ? `<tr><td><strong>${escapeHtml(L.customerNo)}</strong> ${directionalValue(customer.phone, base)}</td><td></td></tr>` : ''}
        ${customer?.address ? `<tr><td><strong>${escapeHtml(L.deliveryAddress)}</strong> ${directionalValue(customer.address, base).replace(/\n/g, '<br>')}</td><td></td></tr>` : ''}
      </table>
    </div>

    <!-- Items Table -->
    <table class="items-table">
      <thead>
        <tr>
          <th>${escapeHtml(itemsBlock?.header.item.primary ?? '')}</th>
          <th class="text-end">${escapeHtml(itemsBlock?.header.quantity.primary ?? '')}</th>
          <th class="text-end">${escapeHtml(itemsBlock?.header.amount.primary ?? '')}</th>
        </tr>
      </thead>
      <tbody>
        ${items
          .map(
            (row) => `
          <tr>
            <td>
              ${escapeHtml(row.name.text)}
              ${row.addons.length > 0 ? `<br><small class="text-muted">${row.addons.map((a) => `+ ${escapeHtml(a.name.text)}${(a.quantity ?? 1) > 1 ? ` ×${escapeHtml(a.quantity)}` : ''}${a.price > 0 ? ` (${fmtAmount(a.price)})` : ''}`).join(', ')}</small>` : ''}
            </td>
            <td class="text-end num">${fmtQuantity(row.quantity)}</td>
            <td class="text-end num">${fmtAmount(row.amount)}</td>
          </tr>
        `,
          )
          .join('')}
      </tbody>
    </table>

    <!-- Tax Breakdown -->
    ${
      breakdown && breakdown.lines.length > 0
        ? `
    <table class="tax-table">
      <thead>
        <tr><th colspan="2">${escapeHtml(L.taxDetails)}</th></tr>
      </thead>
      <tbody>
        ${breakdown.lines
          .map(
            (line) => `
          <tr><td>${escapeHtml(line.rate === null ? line.label.primary : `${line.label.primary} @${line.rate}%`)}</td><td class="text-end num">${fmtAmount(line.amount)}</td></tr>
        `,
          )
          .join('')}
      </tbody>
    </table>
    `
        : ''
    }

    <!-- Totals -->
    <table class="totals-table">
      ${
        totals
          ? `
      ${totals.pointsRedeemed ? `<tr><td>${escapeHtml(totals.pointsRedeemed.label.primary)}</td><td class="text-end num">-${escapeHtml(totals.pointsRedeemed.points)} ${pointsUnit}</td></tr>` : ''}
      <tr><td>${escapeHtml(totals.subtotal.label.primary)}</td><td class="text-end num">${fmtAmount(totals.subtotal.amount)}</td></tr>
      ${totals.discount ? `<tr><td>${escapeHtml(totals.discount.label.primary)}</td><td class="text-end num">-${fmtAmount(totals.discount.amount)}</td></tr>` : ''}
      ${totals.tax ? `<tr><td>${escapeHtml(L.totalTax)}</td><td class="text-end num">${fmtAmount(totals.tax.amount)}</td></tr>` : ''}
      ${totals.serviceCharge && !itemisedChargeIds.has('service_charge') ? `<tr><td>${escapeHtml(totals.serviceCharge.label.primary)}</td><td class="text-end num">${fmtAmount(totals.serviceCharge.amount)}</td></tr>` : ''}
      ${totals.deliveryCharge ? `<tr><td>${escapeHtml(L.deliveryCharge)}</td><td class="text-end num">${fmtAmount(totals.deliveryCharge.amount)}</td></tr>` : ''}
      ${totals.packagingCharge && !itemisedChargeIds.has('packaging_charge') ? `<tr><td>${escapeHtml(L.packagingCharge)}</td><td class="text-end num">${fmtAmount(totals.packagingCharge.amount)}</td></tr>` : ''}
      ${itemisedCharges.map((charge) => `<tr><td>${escapeHtml(charge.name)}</td><td class="text-end num">${fmtAmount(charge.amount)}</td></tr>`).join('')}
      <tr class="total-row"><td><strong>${escapeHtml(L.grandTotal)}</strong></td><td class="text-end num"><strong>${fmtAmount(totals.grandTotal.amount)}</strong></td></tr>
      ${totals.pointsEarned ? `<tr><td>${escapeHtml(totals.pointsEarned.label.primary)}</td><td class="text-end num">${escapeHtml(totals.pointsEarned.points)} ${pointsUnit}</td></tr>` : ''}
      ${totals.pointsBalance ? `<tr><td>${escapeHtml(totals.pointsBalance.label.primary)}</td><td class="text-end num">${escapeHtml(totals.pointsBalance.points)} ${pointsUnit}</td></tr>` : ''}
      `
          : ''
      }
    </table>

    <!-- Payments -->
    ${
      payments && payments.lines.length > 0
        ? `
    <table class="payments-table">
      <thead>
        <tr><th colspan="2">${escapeHtml(L.paymentsHeader)}</th></tr>
      </thead>
      <tbody>
        ${payments.lines
          .map((line) =>
            paymentDisplayRows(line)
              .map(
                (row, index) => `
          <tr><td>${escapeHtml(index === 0 ? netPaidLabel(row.label, payments.lines.length > 1) : paymentLineLabel(row.label))}</td><td class="text-end num">${fmtAmount(row.amount)}</td></tr>
        `,
              )
              .join(''),
          )
          .join('')}
      </tbody>
    </table>
    `
        : ''
    }

    <!-- Footer -->
    <div class="footer">
      <p class="footer-note">${escapeHtml(messages?.footerNote ? messages.footerNote.text : L.thankYou)}</p>
      ${hasTax ? `<p>${escapeHtml(L.taxIncluded)}</p>` : ''}
      ${paymentQrBlock(opts.paymentQrDataUrl, L.scanToPay, opts.paymentQrAccountName)}
    </div>
  </div>

  <div class="no-print" style="text-align:center;margin-top:20px;">
    <button onclick="window.print()" style="padding:10px 20px;font-size:16px;cursor:pointer;">${escapeHtml(L.printBill)}</button>
  </div>
</body>
</html>
  `;
}

// Helpers
/** Resolve the receipt language list through the shared policy bridge. */
function resolvePrintLanguages(
  opts: Pick<WebPrintOptions, 'language' | 'languages'>,
): ResolvedPrintLanguages {
  return opts.languages ?? resolveBillPrintLanguages(opts.language);
}

/** Read a semantic document label, retaining the canonical resolver fallback. */
function documentLabel(
  label: { primary: string } | null | undefined,
  conceptId: string,
  lang: Language,
): string {
  return label?.primary ?? printLabelResolver(conceptId, lang);
}

/** Retain browser wording while honoring semantic label override from merchant document. */
function surfaceLabel(
  semanticLabel: { primary: string } | null | undefined,
  semanticConceptId: string,
  browserConceptId: string,
  lang: Language,
): string {
  const semanticDefault = printLabelResolver(semanticConceptId, lang);
  return semanticLabel && semanticLabel.primary !== semanticDefault
    ? semanticLabel.primary
    : printLabelResolver(browserConceptId, lang);
}

/** Remove the semantic table label's interpolation token for a separate value cell. */
function stripLabelPlaceholder(label: string): string {
  return label
    .replace('{name}', '')
    .replace(/[:：]\s*$/, '')
    .trim();
}

/** Unknown payment methods keep their legacy capitalized literal rendering. */
/** The amount each payment settled prints as net paid; split payments keep their method beside it. */
function netPaidLabelFor(netPaid: string) {
  return (method: { conceptId?: string; primary: string }, split: boolean) =>
    split ? `${netPaid} (${paymentLineLabel(method)})` : netPaid;
}

function paymentLineLabel(label: { conceptId?: string; primary: string }): string {
  return label.conceptId !== undefined
    ? label.primary
    : label.primary.charAt(0).toUpperCase() + label.primary.slice(1);
}

const CSS_PX_PER_PT = 96 / 72;
/** Body text size in points by paper: 10.5pt on 80 mm, 9pt on the narrower 58 mm page. */
const DEFAULT_BODY_FONT_PT: Record<PaperSize, number> = { thermal80: 10.5, thermal58: 9 };
/** The grand total and the "scan to pay" line share one size, a step above the body text. */
const PAY_HEADLINE_SCALE = 1.3;
/** The grand total sits two point sizes below the "scan to pay" line, never smaller than the body. */
const GRAND_TOTAL_STEP_DOWN_PT = 2;
const grandTotalPx = (bodyPx: number) =>
  Math.round(
    Math.max(bodyPx, bodyPx * PAY_HEADLINE_SCALE - GRAND_TOTAL_STEP_DOWN_PT * CSS_PX_PER_PT) * 10,
  ) / 10;
const DEFAULT_LINE_HEIGHT = 1.3;
const DEFAULT_QR_SIZE_MM = 42;
const TEXT_SIZE_SCALE: Record<PrinterTextSize, number> = {
  normal: 1,
  large: 1.15,
  extra_large: 1.3,
};

/**
 * Width of the page the receipt driver reports: thermal drivers expose the printable width
 * (72 mm on 80 mm paper, 48 mm on 58 mm), not the paper width.
 */
function printablePageMm(size: PaperSize): number {
  return size === 'thermal80' ? 72 : 48;
}

export interface ThermalPrintArea {
  pageMm: number;
  widthMm: number;
  leftMm: number;
  fontPx: number;
  lineHeight: number;
  qrSizeMm: number;
  /** Footer message size in px; 0 keeps the body size. */
  footerFontPx: number;
  footerAlign: 'left' | 'center' | 'right';
  /** Weight of the bill details, items, and subtotals; extra-large text keeps them heavier. */
  bodyWeight: number;
  /** Content scale (1 = 100%), applied inside the content width so the bill keeps its place. */
  scale: number;
  paddingMm: number;
  topOffsetMm: number;
}

/** The calibrated receipt area on the driver's printable page, with its type and QR sizes. */
export function resolveThermalPrintArea(
  size: PaperSize,
  opts: {
    calibration?: Partial<BillPrintCalibration>;
    textSize?: PrinterTextSize;
  },
): ThermalPrintArea {
  const setting = (field: keyof BillPrintCalibration) =>
    normalizeBillPrintSetting(field, opts.calibration?.[field]);
  const pageMm = printablePageMm(size);
  const widthMm = Math.min(pageMm, setting('widthMm') || pageMm);
  const slackMm = pageMm - widthMm;
  const leftMm = Math.min(slackMm, Math.max(0, slackMm / 2 + setting('offsetMm')));
  const fontPt =
    setting('fontSizePt') ||
    DEFAULT_BODY_FONT_PT[size] * TEXT_SIZE_SCALE[normalizePrinterTextSize(opts.textSize)];
  return {
    pageMm,
    widthMm,
    leftMm,
    fontPx: Math.round(fontPt * CSS_PX_PER_PT * 10) / 10,
    lineHeight: setting('lineHeight') || DEFAULT_LINE_HEIGHT,
    qrSizeMm: Math.min(widthMm, setting('qrSizeMm') || DEFAULT_QR_SIZE_MM),
    footerFontPx: Math.round(setting('footerFontSizePt') * CSS_PX_PER_PT * 10) / 10,
    footerAlign: FOOTER_ALIGN[setting('footerAlign')] ?? 'center',
    bodyWeight: normalizePrinterTextSize(opts.textSize) === 'extra_large' ? 700 : 400,
    scale: (setting('scalePct') || 100) / 100,
    paddingMm: Math.min(setting('paddingMm'), widthMm / 4),
    topOffsetMm: setting('topOffsetMm'),
  };
}

/** CSS that scales the bill inside its content box, so a 50 mm line can be trued without moving it. */
function thermalScaleStyles(area: ThermalPrintArea): string {
  if (area.scale === 1) return '';
  const innerMm = Math.round(((area.widthMm - area.paddingMm * 2) / area.scale) * 100) / 100;
  return `
    .bill-container { zoom: ${area.scale}; width: ${innerMm}mm; max-width: none; }`;
}

/** On 80 mm paper items read name 60% (wrapping), quantity 16% centred, amount 24% unwrapped. */
const FIXED_ITEM_COLUMNS = `
    .items-table { table-layout: fixed; }
    .items-table th:nth-child(1), .items-table td:nth-child(1) { width: 60%; text-align: start; overflow-wrap: anywhere; }
    .items-table th:nth-child(2), .items-table td:nth-child(2) { width: 16%; text-align: center !important; white-space: nowrap; }
    .items-table th:nth-child(3), .items-table td:nth-child(3) { width: 24%; text-align: end; white-space: nowrap; }`;

const FOOTER_ALIGN: Record<number, ThermalPrintArea['footerAlign']> = {
  [-1]: 'left',
  0: 'center',
  1: 'right',
};

export function thermalPrintAreaStyles(area: ThermalPrintArea): string {
  const font = `${area.fontPx}px`;
  return `
    @page { size: ${area.pageMm}mm auto; margin: 0; }
    html { margin: 0; padding: 0; }
    body { width: ${area.widthMm}mm; max-width: ${area.widthMm}mm; margin: 0 0 0 ${area.leftMm}mm; padding: ${area.topOffsetMm}mm ${area.paddingMm}mm 0; font-size: ${font}; line-height: ${area.lineHeight}; }
    .bill-container { padding: 1mm 0; width: 100%; max-width: 100%; font-size: ${font}; overflow-wrap: anywhere; }
    .header { margin-bottom: 6px; padding-bottom: 4px; }
    .receipt-logo { max-width: 100%; }
    .header h1 { font-size: 1.3em; }
    .order-number-banner { font-size: 1.1em; font-weight: 800; text-align: center; margin: 4px 0; }
${area.pageMm >= 72 ? FIXED_ITEM_COLUMNS : ''}
    .items-table td { font-size: ${font}; }
    .bill-details, .bill-details strong, .items-table th, .items-table td, .items-table .text-muted, .totals-table td, .tax-table th, .tax-table td, .payments-table th, .payments-table td { font-size: ${font}; font-weight: ${area.bodyWeight}; }
    .items-table tr, .totals-table tr, .payments-table, .payment-qr, .payment-qr-caption, .payment-qr-account { break-inside: avoid; }
    .total-row, .totals-table .total-row td { font-size: ${grandTotalPx(area.fontPx)}px; font-weight: 700; }
    .reprint-banner, .online-order-banner { font-size: 1.3em; }
    .items-table th, .items-table td, .tax-table th, .tax-table td, .totals-table td, .payments-table th, .payments-table td { padding: 2px 2px; }
    .bill-details, .items-table, .totals-table, .tax-table, .payments-table { margin-bottom: 6px; }
    .footer { margin-top: 8px; padding-top: 6px; }
    .footer-note { text-align: ${area.footerAlign};${area.footerFontPx > 0 ? ` font-size: ${area.footerFontPx}px;` : ''} }
    .payment-qr-caption { font-size: ${Math.round(area.fontPx * PAY_HEADLINE_SCALE * 10) / 10}px; }
    .bill-meta, .bill-meta-lines strong { font-size: ${font}; }
    .payment-qr-account { font-size: 1.1em; overflow-wrap: anywhere; }
    .payment-qr { width: ${area.qrSizeMm}mm; height: ${area.qrSizeMm}mm; max-width: 100%; image-rendering: pixelated; }
${thermalScaleStyles(area)}
  `;
}

export function getPaperStyles(size: PaperSize, textSize?: PrinterTextSize): string {
  const normalizedTextSize = normalizePrinterTextSize(textSize);
  const baseStyles = `
    @font-face { font-family: 'Sarabun'; src: url('/fonts/Sarabun-Regular.ttf') format('truetype'); font-weight: 400; }
    @font-face { font-family: 'Sarabun'; src: url('/fonts/Sarabun-SemiBold.ttf') format('truetype'); font-weight: 600; }
    @font-face { font-family: 'Sarabun'; src: url('/fonts/Sarabun-Bold.ttf') format('truetype'); font-weight: 700; }
    * { box-sizing: border-box; margin: 0; padding: 0; }
    .footer-note { white-space: pre-line; }
    .bill-meta { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 6px 0; color: #000; }
    .table-box { flex: 0 1 auto; min-width: 3.4em; max-width: 45%; overflow-wrap: anywhere; padding: 2px 6px; border: 1.5px solid #000; border-radius: 6px; text-align: center; line-height: 1.15; }
    .table-box-label { display: block; }
    .table-box-number { display: block; font-size: 2em; font-weight: 700; }
    .bill-meta-lines { display: flex; flex-direction: column; min-width: 0; overflow-wrap: anywhere; }
    .bill-meta-lines strong { font-weight: 700; }
    body { font-family: 'Sarabun', -apple-system, 'Segoe UI', Tahoma, 'Noto Naskh Arabic', 'Noto Sans Bengali', 'Vrinda', 'Bangla Sangam MN', 'Noto Sans Devanagari', 'Nirmala UI', 'Kohinoor Devanagari', 'Devanagari Sangam MN', 'Noto Sans Gurmukhi', 'Raavi', 'Kohinoor Gurmukhi', 'Gurmukhi Sangam MN', 'Noto Sans Telugu', 'Kohinoor Telugu', 'Telugu Sangam MN', 'Noto Sans Tamil', 'Latha', 'Tamil Sangam MN', 'Noto Sans Thai', 'Leelawadee UI', Thonburi, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', 'Hiragino Sans', 'Yu Gothic', 'Meiryo', 'Noto Sans CJK JP', 'Noto Sans JP', 'Helvetica Neue', Arial, sans-serif; font-size: 13px; font-weight: 600; line-height: 1.4; color: #000; }
    body:lang(zh-TW) { font-family: -apple-system, 'Segoe UI', Tahoma, 'Noto Naskh Arabic', 'PingFang TC', 'Microsoft JhengHei', 'Noto Sans CJK TC', 'Noto Sans TC', 'Helvetica Neue', Arial, sans-serif; }
    .bill-container { max-width: 100%; margin: 0 auto; color: #000; }
    .reprint-banner { text-align: center; font-size: 20px; font-weight: 700; letter-spacing: 2px; color: #000; border: 2px solid #000; padding: 6px; margin-bottom: 12px; }
    .online-order-banner { text-align: center; font-size: 18px; font-weight: 700; letter-spacing: 1px; color: #000; border: 2px solid #000; padding: 6px; margin-bottom: 12px; }
    .online-order-banner .online-order-detail { font-size: 13px; font-weight: 600; letter-spacing: normal; margin-top: 2px; color: #000; }
    .header { text-align: center; margin-bottom: 12px; padding-bottom: 8px; color: #000; border-bottom: 1px solid #000; }
    .receipt-logo { max-width: 80%; max-height: 120px; object-fit: contain; margin: 0 auto 8px auto; display: block; }
    .receipt-logo--small { max-width: 50%; max-height: 60px; }
    .receipt-logo--large { max-width: 100%; max-height: 180px; }
    .header h1 { font-size: 20px; font-weight: 700; margin-bottom: 4px; color: #000; }
    .bill-details { margin-bottom: 12px; color: #000; }
    .bill-details table { width: 100%; }
    .items-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .items-table th, .items-table td { padding: 6px; border-bottom: 1px solid #000; text-align: start; color: #000; }
    .items-table th { background: transparent; font-weight: 700; color: #000; }
    .tax-table, .payments-table { width: 50%; margin-inline-start: 50%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .tax-table th, .tax-table td, .payments-table th, .payments-table td { padding: 4px 6px; color: #000; }
    .tax-table th, .payments-table th { background: transparent; text-align: start; font-weight: 700; color: #000; }
    .totals-table { width: 100%; border-collapse: collapse; margin-bottom: 12px; color: #000; }
    .totals-table td { padding: 4px 6px; color: #000; }
    .total-row { border-top: 2px solid #000; font-size: 16px; font-weight: 700; color: #000; }
    .footer { text-align: center; margin-top: 16px; padding-top: 10px; border-top: 1px solid #000; color: #000; }
    .payment-qr { display: block; width: 45mm; max-width: 80%; margin: 8px auto 0; }
    .payment-qr-caption { margin: 4px 0 0; text-align: center; font-size: 1.6em; font-weight: 700; }
    .payment-qr-account { margin: 2px 0 0; text-align: center; font-size: 1.4em; font-weight: 700; }
    .text-end { text-align: end !important; }
    .num { unicode-bidi: isolate; white-space: nowrap; }
    .ltr { direction: ltr; unicode-bidi: isolate; }
    .text-muted { color: #000; font-weight: 600; }
    .text-italic { font-style: italic; color: #000; font-weight: 600; }
  `;

  switch (size) {
    case 'thermal58': {
      const bodyFontSize =
        normalizedTextSize === 'extra_large'
          ? '17px'
          : normalizedTextSize === 'large'
            ? '15px'
            : '13px';
      const headingFontSize =
        normalizedTextSize === 'extra_large'
          ? '21px'
          : normalizedTextSize === 'large'
            ? '19px'
            : '17px';
      const totalFontSize =
        normalizedTextSize === 'extra_large'
          ? '19px'
          : normalizedTextSize === 'large'
            ? '17px'
            : '15px';
      const bannerFontSize =
        normalizedTextSize === 'extra_large'
          ? '20px'
          : normalizedTextSize === 'large'
            ? '18px'
            : '16px';
      const poweredByFontSize =
        normalizedTextSize === 'extra_large'
          ? '13px'
          : normalizedTextSize === 'large'
            ? '12px'
            : '11px';
      const bodyWeight = normalizedTextSize === 'extra_large' ? 700 : 600;
      return (
        baseStyles +
        `
        @page { size: 58mm auto; margin: 0; }
        body { color: #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; width: 58mm; max-width: 58mm; margin: 0 auto; }
        .bill-container { padding: 2mm; width: 100%; max-width: 58mm; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; color: #000; }
        .reprint-banner, .online-order-banner { color: #000; border: 2px solid #000; font-size: ${bannerFontSize}; font-weight: 700; }
        .header { color: #000; border-bottom: 1px solid #000; }
        .header h1 { font-size: ${headingFontSize}; font-weight: 700; color: #000; }
        .text-muted, .text-italic { color: #000; font-weight: ${bodyWeight}; }
        .items-table th, .tax-table th, .payments-table th { background: transparent; color: #000; border-bottom: 1px solid #000; font-weight: 700; }
        .items-table td { color: #000; border-bottom: none; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; }
        .items-table tbody tr:last-child { border-bottom: 1px solid #000; }
        .total-row { color: #000; border-top: 2px solid #000; font-size: ${totalFontSize}; font-weight: 700; }
        .footer { color: #000; border-top: 1px solid #000; }
        .powered-by { color: #000; font-size: ${poweredByFontSize}; font-weight: 600; }
        .tax-table, .payments-table { width: 100%; margin-inline-start: 0; }
        .items-table th, .items-table td, .tax-table td, .totals-table td, .payments-table td { padding: 2px 4px; }
        .bill-container { overflow-wrap: anywhere; word-break: break-word; }
        .items-table thead, .items-table tbody { display: block; width: 100%; }
        .items-table thead tr, .items-table tbody tr { display: flex; flex-wrap: wrap; width: 100%; }
        .items-table thead tr { border-bottom: 1px solid #000; }
        .items-table th, .items-table td { border-bottom: none; overflow-wrap: anywhere; word-break: break-word; }
        .items-table th:first-child, .items-table td:first-child { flex: 1 1 100%; width: 100%; max-width: 100%; }
        .items-table th:not(:first-child), .items-table td:not(:first-child) { flex: 1 1 auto; min-width: 0; }
        .items-table td.num { white-space: normal; overflow-wrap: anywhere; word-break: break-word; }
      `
      );
    }
    case 'thermal80': {
      const bodyFontSize =
        normalizedTextSize === 'extra_large'
          ? '18px'
          : normalizedTextSize === 'large'
            ? '16px'
            : '14px';
      const headingFontSize =
        normalizedTextSize === 'extra_large'
          ? '22px'
          : normalizedTextSize === 'large'
            ? '20px'
            : '18px';
      const totalFontSize =
        normalizedTextSize === 'extra_large'
          ? '20px'
          : normalizedTextSize === 'large'
            ? '18px'
            : '16px';
      const bannerFontSize =
        normalizedTextSize === 'extra_large'
          ? '22px'
          : normalizedTextSize === 'large'
            ? '20px'
            : '18px';
      const poweredByFontSize =
        normalizedTextSize === 'extra_large'
          ? '13px'
          : normalizedTextSize === 'large'
            ? '12px'
            : '11px';
      const bodyWeight = normalizedTextSize === 'extra_large' ? 700 : 600;
      return (
        baseStyles +
        `
        @page { size: 80mm auto; margin: 0; }
        body { color: #000; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; width: 80mm; max-width: 80mm; margin: 0 auto; }
        .bill-container { padding: 3mm; width: 100%; max-width: 80mm; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; color: #000; }
        .reprint-banner, .online-order-banner { color: #000; border: 2px solid #000; font-size: ${bannerFontSize}; font-weight: 700; }
        .header { color: #000; border-bottom: 1px solid #000; }
        .header h1 { font-size: ${headingFontSize}; font-weight: 700; color: #000; }
        .text-muted, .text-italic { color: #000; font-weight: ${bodyWeight}; }
        .items-table th, .tax-table th, .payments-table th { background: transparent; color: #000; border-bottom: 1px solid #000; font-weight: 700; }
        .items-table td { color: #000; border-bottom: none; font-size: ${bodyFontSize}; font-weight: ${bodyWeight}; }
        .items-table tbody tr:last-child td { border-bottom: 1px solid #000; }
        .total-row { color: #000; border-top: 2px solid #000; font-size: ${totalFontSize}; font-weight: 700; }
        .footer { color: #000; border-top: 1px solid #000; }
        .powered-by { color: #000; font-size: ${poweredByFontSize}; font-weight: 600; }
        .tax-table, .payments-table { width: 100%; margin-inline-start: 0; }
      `
      );
    }
    default:
      return baseStyles;
  }
}

/** Format amount per tenant currency display, digit mode, and trimDecimals prefs. */
function formatAmount(
  value: number,
  tenant: ReceiptTenant,
  trimDecimals = false,
  hideCurrencySymbol = false,
): string {
  const numeric = Number.isFinite(Number(value)) ? Number(value) : 0;
  const prefs = { currencyDisplay: tenant.currency_display, digits: tenant.number_digits };
  const fractionDigits = getCurrencyFractionDigits(tenant.currency);
  const factor = 10 ** fractionDigits;
  const hasDecimals = fractionDigits > 0 && Math.round(numeric * factor) % factor !== 0;
  const isToman =
    (tenant.currency === 'IRR' || (!tenant.currency && tenant.country === 'IR')) &&
    (tenant.currency_display === 'toman' || tenant.currency_display === 'toman_short');

  if (hideCurrencySymbol && !isToman) {
    const digits = trimDecimals && !hasDecimals ? 0 : fractionDigits;
    try {
      return new Intl.NumberFormat(getCountryByCode(tenant.country)?.locale ?? 'en-US', {
        ...(tenant.number_digits === 'latin' ? { numberingSystem: 'latn' } : {}),
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      }).format(numeric);
    } catch {
      return numeric.toFixed(digits);
    }
  }

  // trimDecimals hides trailing .00 only when there is no fractional part.
  if (trimDecimals && !hasDecimals && !isToman) {
    const locale = getCountryByCode(tenant.country)?.locale ?? 'en-US';
    const numberingSystem = tenant.number_digits === 'latin' ? 'latn' : undefined;
    const currency = tenant.currency;
    try {
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        currencyDisplay:
          getCurrencySymbol(currency, locale) === currency
            ? 'code'
            : resolveIntlCurrencyDisplay(currency, locale),
        ...(numberingSystem ? { numberingSystem } : {}),
        minimumFractionDigits: 0,
        maximumFractionDigits: 0,
      }).format(numeric);
    } catch {
      return formatCurrencyForTenant(numeric, tenant.country, tenant.currency, prefs);
    }
  }

  return formatCurrencyForTenant(numeric, tenant.country, tenant.currency, prefs);
}

function formatReceiptDate(iso: string, tenant: ReceiptTenant, locale?: string): string {
  if (!iso) return '';
  try {
    const d = parseDbTimestamp(iso);
    if (isNaN(d.getTime())) return iso;
    return formatDateForTenant(
      d,
      tenant.country,
      tenant.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone,
      { digits: tenant.number_digits, calendar: tenant.calendar },
      { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
      locale,
    );
  } catch {
    return iso;
  }
}

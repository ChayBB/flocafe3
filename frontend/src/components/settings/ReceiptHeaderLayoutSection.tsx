'use client';

import { useId, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown, ReceiptText, Store } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  DEFAULT_RECEIPT_HEADER_LAYOUT,
  headerGroupFit,
  RECEIPT_HEADER_NUMBER_SPECS,
  type HeaderAlign,
  type ReceiptHeaderLayout,
} from '@print/receipt-header';
import { StepperRow } from '@/components/settings/NumericStepper';
import {
  receiptHeaderCss,
  receiptHeaderGroupHtml,
  receiptShopNameHtml,
} from '@/lib/printer/receipt-header-html';

type NumericKey = keyof typeof RECEIPT_HEADER_NUMBER_SPECS;

const SHOP_NAME_FIELDS = [
  'shopNamePt',
  'shopNameBold',
  'shopNameAlign',
  'shopNameOffsetMm',
  'shopNameSpacingMm',
] as const satisfies readonly (keyof ReceiptHeaderLayout)[];

export const SAMPLE_HEADER = {
  orderNumber: 'ORD-20261125-0002',
  invoiceNumber: 'INV-20261127-0004',
  tableName: '04',
};

function Collapsible({
  id,
  icon,
  title,
  subtitle,
  children,
}: {
  id: string;
  icon: ReactNode;
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  return (
    <details className="group rounded-md border border-border" data-testid={id}>
      <summary className="flex cursor-pointer list-none items-center gap-3 px-3 py-2 hover:bg-muted/40">
        <span className="text-muted-foreground">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-semibold text-foreground">{title}</span>
          <span className="block truncate text-[11px] text-muted-foreground">{subtitle}</span>
        </span>
        <ChevronDown
          size={16}
          className="text-muted-foreground transition-transform group-open:rotate-180"
          aria-hidden
        />
      </summary>
      <div className="border-t border-border p-3">{children}</div>
    </details>
  );
}

export function ReceiptHeaderLayoutSection({
  layout,
  onChange,
  editable,
  contentWidthMm,
  shopName,
  tableLabel,
  dateText,
  printMethod,
}: {
  /** Saved layout; null keeps the built-in header. */
  layout: ReceiptHeaderLayout | null;
  onChange: (layout: ReceiptHeaderLayout | null) => void;
  editable: boolean;
  /** Calibrated content width the header must fit inside. */
  contentWidthMm: number;
  shopName: string;
  tableLabel: string;
  dateText: string;
  printMethod?: 'escpos' | 'browser';
}) {
  const t = useTranslations('settings');
  const previewId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const enabled = layout !== null;
  const value = layout ?? DEFAULT_RECEIPT_HEADER_LAYOUT;
  const disabled = !editable || !enabled;
  const set = (patch: Partial<ReceiptHeaderLayout>) => onChange({ ...value, ...patch });
  const restore = (fields: readonly (keyof ReceiptHeaderLayout)[]) =>
    set(Object.fromEntries(fields.map((field) => [field, DEFAULT_RECEIPT_HEADER_LAYOUT[field]])));

  const stepper = (field: NumericKey, label: string) => {
    const spec = RECEIPT_HEADER_NUMBER_SPECS[field];
    return (
      <StepperRow
        id={`header-${field}`}
        label={label}
        value={value[field]}
        unit={spec.unit || undefined}
        min={spec.min}
        max={spec.max}
        step={spec.step}
        disabled={disabled}
        onChange={(next) => set({ [field]: next } as Partial<ReceiptHeaderLayout>)}
      />
    );
  };
  const segmented = <T extends string | boolean>(
    label: string,
    current: T,
    options: readonly { value: T; label: string }[],
    onPick: (next: T) => void,
  ) => (
    <div className="flex min-h-9 items-center justify-between gap-3 py-0.5">
      <span className="text-[13px] text-foreground">{label}</span>
      <div
        className="flex gap-0.5 rounded-md bg-muted/60 p-0.5"
        role="radiogroup"
        aria-label={label}
      >
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            role="radio"
            aria-checked={current === option.value}
            disabled={disabled}
            onClick={() => onPick(option.value)}
            className={`h-7 rounded px-2.5 text-xs font-medium disabled:opacity-50 ${
              current === option.value
                ? 'bg-card text-foreground shadow-sm'
                : 'text-muted-foreground hover:bg-muted'
            }`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
  const alignOptions: readonly { value: HeaderAlign; label: string }[] = [
    { value: 'left', label: t('paperCalibrationAlignLeft') },
    { value: 'center', label: t('paperCalibrationAlignCenter') },
    { value: 'right', label: t('paperCalibrationAlignRight') },
  ];
  const weightOptions = [
    { value: false, label: t('headerWeightNormal') },
    { value: true, label: t('headerWeightBold') },
  ] as const;
  const fit = headerGroupFit(value, { ...SAMPLE_HEADER, dateText, tableLabel }, contentWidthMm);
  const scopedCss = receiptHeaderCss(value).replace(/\n\s*\.hdr/g, `\n#hdr-${previewId} .hdr`);
  const preview = (body: string, testId: string) => (
    <div className="rounded-md bg-muted/50 p-2" data-testid={testId}>
      <style>{scopedCss}</style>
      <div
        id={`hdr-${previewId}`}
        className="mx-auto max-w-full bg-white py-1 text-black shadow-sm outline outline-1 outline-dashed outline-neutral-400"
        style={{
          width: `${contentWidthMm}mm`,
          fontFamily: "'Sarabun', 'Leelawadee UI', Tahoma, sans-serif",
        }}
        dir="ltr"
        dangerouslySetInnerHTML={{ __html: body }}
      />
      <p className="mt-1 text-center text-[11px] text-muted-foreground" dir="ltr">
        {t('headerPreviewWidth', { mm: contentWidthMm })}
      </p>
    </div>
  );
  const restoreButton = (fields: readonly (keyof ReceiptHeaderLayout)[]) => (
    <button
      type="button"
      disabled={disabled}
      onClick={() => restore(fields)}
      className="mt-2 h-8 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50"
    >
      {t('headerRestoreDefault')}
    </button>
  );
  const groupFields = (
    Object.keys(DEFAULT_RECEIPT_HEADER_LAYOUT) as (keyof ReceiptHeaderLayout)[]
  ).filter((field) => !(SHOP_NAME_FIELDS as readonly string[]).includes(field));

  return (
    <div className="space-y-2" data-testid="receipt-header-layout">
      <label className="flex min-h-9 items-center justify-between gap-3 rounded-md border border-border px-3 py-1.5">
        <span className="min-w-0">
          <span className="block text-[13px] font-medium text-foreground">
            {t('headerCustomToggle')}
          </span>
          <span className="block text-[11px] text-muted-foreground">
            {printMethod === 'escpos' ? t('headerEscposNote') : t('headerHtmlNote')}
          </span>
        </span>
        <input
          type="checkbox"
          className="h-4 w-4 accent-brand"
          checked={enabled}
          disabled={!editable}
          onChange={(event) =>
            onChange(event.target.checked ? { ...DEFAULT_RECEIPT_HEADER_LAYOUT } : null)
          }
          data-testid="header-layout-enabled"
        />
      </label>

      <Collapsible
        id="header-section-shop-name"
        icon={<Store size={16} />}
        title={t('headerShopNameTitle')}
        subtitle={t('headerShopNameSubtitle')}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="divide-y divide-border">
            {stepper('shopNamePt', t('headerFontSize'))}
            {segmented(t('headerFontWeight'), value.shopNameBold, weightOptions, (shopNameBold) =>
              set({ shopNameBold }),
            )}
            {segmented(t('headerAlign'), value.shopNameAlign, alignOptions, (shopNameAlign) =>
              set({ shopNameAlign }),
            )}
            {stepper('shopNameOffsetMm', t('headerOffset'))}
            {stepper('shopNameSpacingMm', t('headerSpacingAfterLogo'))}
            <div>{restoreButton(SHOP_NAME_FIELDS)}</div>
          </div>
          {preview(receiptShopNameHtml(shopName), 'header-preview-shop-name')}
        </div>
      </Collapsible>

      <Collapsible
        id="header-section-group"
        icon={<ReceiptText size={16} />}
        title={t('headerGroupTitle')}
        subtitle={t('headerGroupSubtitle')}
      >
        <div className="grid gap-3 lg:grid-cols-2">
          <div className="space-y-3">
            <div>
              <h4 className="text-xs font-semibold text-muted-foreground">{t('headerTableBox')}</h4>
              <div className="divide-y divide-border">
                {segmented(
                  t('headerTableBorder'),
                  value.tableBorder,
                  [
                    { value: true, label: t('headerShow') },
                    { value: false, label: t('headerHide') },
                  ],
                  (tableBorder) => set({ tableBorder }),
                )}
                {stepper('tableLabelPt', t('headerTableLabelSize'))}
                {stepper('tableNumberPt', t('headerTableNumberSize'))}
                {segmented(
                  t('headerTableNumberWeight'),
                  value.tableNumberBold,
                  weightOptions,
                  (tableNumberBold) => set({ tableNumberBold }),
                )}
                {stepper('tableWidthMm', t('headerFrameWidth'))}
                {stepper('tableHeightMm', t('headerFrameHeight'))}
                {stepper('tableBorderMm', t('headerBorderThickness'))}
                {stepper('tableRadiusMm', t('headerBorderRadius'))}
                {stepper('tablePaddingMm', t('headerPadding'))}
              </div>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-muted-foreground">
                {t('headerOrderInfo')}
              </h4>
              <div className="divide-y divide-border">
                {stepper('ordPt', t('headerOrdSize'))}
                {segmented(t('headerOrdWeight'), value.ordBold, weightOptions, (ordBold) =>
                  set({ ordBold }),
                )}
                {stepper('invPt', t('headerInvSize'))}
                {segmented(t('headerInvWeight'), value.invBold, weightOptions, (invBold) =>
                  set({ invBold }),
                )}
                {stepper('datePt', t('headerDateSize'))}
                {stepper('infoLineHeight', t('printerCalibrationLineSpacing'))}
                {stepper('gapMm', t('headerGap'))}
              </div>
            </div>
            <div>
              <h4 className="text-xs font-semibold text-muted-foreground">
                {t('headerGroupSettings')}
              </h4>
              <div className="divide-y divide-border">
                {stepper('groupOffsetMm', t('headerOffset'))}
                {stepper('groupTopMm', t('headerTopSpacing'))}
                {stepper('groupBottomMm', t('headerBottomSpacing'))}
                {segmented(t('headerAlign'), value.groupAlign, alignOptions, (groupAlign) =>
                  set({ groupAlign }),
                )}
              </div>
              {restoreButton(groupFields)}
            </div>
          </div>
          <div className="space-y-2 lg:sticky lg:top-2 lg:self-start">
            {preview(
              receiptHeaderGroupHtml({
                tableLabel,
                tableName: SAMPLE_HEADER.tableName,
                orderNumber: SAMPLE_HEADER.orderNumber,
                invoiceHtml: SAMPLE_HEADER.invoiceNumber,
                dateHtml: dateText,
              }),
              'header-preview-group',
            )}
            <p className="text-[11px] text-muted-foreground" data-testid="header-fit" dir="ltr">
              {t('headerFitSummary', { required: fit.requiredMm, available: fit.availableMm })}
            </p>
            {enabled && fit.overflowMm > 0 && (
              <p
                className="flex items-start gap-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                data-testid="header-overflow"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                {t('headerOverflow', { mm: fit.overflowMm })}
              </p>
            )}
            {enabled && fit.tableOverflowMm > 0 && (
              <p
                className="flex items-start gap-1 rounded-md bg-amber-50 px-2 py-1.5 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
                data-testid="header-table-overflow"
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                {t('headerTableOverflow')}
              </p>
            )}
          </div>
        </div>
      </Collapsible>
    </div>
  );
}

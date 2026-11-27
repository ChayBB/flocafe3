'use client';

import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ChevronDown, Link2, Link2Off, Printer, Save, Undo2 } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import {
  BILL_PRINT_CALIBRATION_SPECS,
  parseReceiptLogoData,
  RECEIPT_LOGO_OFFSET_LIMIT_MM,
  RECEIPT_LOGO_OFFSET_STEP_MM,
  DEFAULT_RECEIPT_LOGO_SIZE,
  normalizeReceiptLogoDimensionMm,
  RECEIPT_LOGO_DIMENSION_MAX_MM,
  RECEIPT_LOGO_DIMENSION_MIN_MM,
  RECEIPT_LOGO_DIMENSION_STEP_MM,
  receiptLogoBoxDots,
  receiptLogoPrintedWidthDots,
  type BillPrintCalibration,
  type ReceiptLogoSize,
} from '@print/image-raster';
import { getThermalPreviewDataUrl } from '@/lib/printer/logo-processor';
import { usePosSettingsStore, type PaperSize } from '@/store/pos-settings';
import { resolveThermalPrintArea } from '@/lib/printer/web-print';
import { PrinterPaperCalibrationSection } from '@/components/settings/PrinterPaperCalibrationSection';
import {
  PrinterCalibrationV2,
  printCalibrationSampleBill,
} from '@/components/settings/PrinterCalibrationV2';
import { StepperRow } from '@/components/settings/NumericStepper';
import { ReceiptHeaderLayoutSection } from '@/components/settings/ReceiptHeaderLayoutSection';
import { useAuthStore } from '@/store/auth';
import type { ReceiptHeaderLayout } from '@print/receipt-header';

const COLUMN_OPTIONS = [32, 40, 42, 48] as const;
const DOTS_PER_MM = 8;

type Props = {
  /** The saved printer being edited; null while adding a printer. */
  printerId?: string | null;
  connectionType?: string;
  printerName: string;
  portLabel: string;
  profileId: string;
  paperWidth: string;
  onColumnsChange: (paperWidth: string) => void;
  showLogo: boolean;
  logoSize: ReceiptLogoSize;
  logoSizeEditable: boolean;
  onLogoSizeChange: (size: ReceiptLogoSize) => void;
  logoOffsetMm: number;
  onLogoOffsetChange: (offsetMm: number) => void;
  logoWidthMm: number;
  logoHeightMm: number;
  onLogoDimensionsChange: (widthMm: number, heightMm: number) => void;
  calibration: BillPrintCalibration;
  calibrationEditable: boolean;
  onCalibrationChange: (patch: Partial<BillPrintCalibration>) => void;
  paperSize: PaperSize;
  onPaperSizeChange: (paperSize: PaperSize) => void;
  /** How bills leave this computer: direct ESC/POS bytes or the browser's print dialog. */
  printMethod?: 'escpos' | 'browser';
  onUseEscpos?: () => void;
  /** Identifies this printer's Windows queue so its driver geometry can be read. */
  driverQuery?: { ip?: string | null; device?: string | null; name?: string | null };
  onSaveProfile?: () => Promise<void> | void;
  headerLayout?: ReceiptHeaderLayout | null;
  onHeaderLayoutChange?: (layout: ReceiptHeaderLayout | null) => void;
};

export const PT_PER_CSS_PX = 72 / 96;

/** A compact labelled stepper row; kept under its old name so every calibration screen shares it. */
export function SliderTile({
  unit,
  note,
  precision,
  ...props
}: {
  id: string;
  label: string;
  value: number;
  unit?: string;
  note?: string;
  precision?: number;
  min: number;
  max: number;
  step: number;
  disabled: boolean;
  onChange: (value: number) => void;
  onReset?: () => void;
  resetLabel?: string;
}) {
  return <StepperRow unit={unit} note={note} precision={precision} {...props} />;
}

export function paperMmForProfile(profileId: string): number {
  if (profileId === 'generic-escpos-58') return 58;
  if (profileId === 'escpos-impact-76') return 76;
  return 80;
}

function printableWidthDots(paperMm: number): number {
  return paperMm <= 58 ? 384 : 576;
}

function printedLogoMm(
  rasterJson: string,
  paperMm: number,
  size: ReceiptLogoSize,
  widthMm: number,
  heightMm: number,
): { widthMm: number; heightMm: number } | null {
  const parsed = rasterJson ? parseReceiptLogoData(rasterJson) : null;
  if (!parsed) return null;
  const targetDots = printableWidthDots(paperMm);
  const variant =
    parsed.variants[String(targetDots)] ?? parsed.variants['576'] ?? parsed.variants['384'];
  if (!variant) return null;
  const box = receiptLogoBoxDots(variant.width, variant.height, targetDots, { widthMm, heightMm });
  if (box) return { widthMm: box.width / DOTS_PER_MM, heightMm: box.height / DOTS_PER_MM };
  const width = receiptLogoPrintedWidthDots(variant.width, targetDots, size);
  return {
    widthMm: width / DOTS_PER_MM,
    heightMm: Math.round((variant.height * width) / variant.width) / DOTS_PER_MM,
  };
}

function formatMm(value: number): string {
  return String(Math.round(value * 10) / 10);
}

function columnsFromPaperWidth(paperWidth: string): number {
  const parsed = Number.parseInt(paperWidth.replace(/^cols-/, ''), 10);
  return Number.isFinite(parsed) ? parsed : 42;
}

export function PrinterCalibrationCard({
  printerId = null,
  connectionType = '',
  printerName,
  portLabel,
  profileId,
  paperWidth,
  onColumnsChange,
  showLogo,
  logoSize,
  logoSizeEditable,
  onLogoSizeChange,
  logoOffsetMm,
  onLogoOffsetChange,
  logoWidthMm: typedLogoWidthMm,
  logoHeightMm: typedLogoHeightMm,
  onLogoDimensionsChange,
  calibration,
  calibrationEditable,
  onCalibrationChange,
  paperSize,
  onPaperSizeChange,
  printMethod,
  onUseEscpos,
  driverQuery,
  onSaveProfile,
  headerLayout = null,
  onHeaderLayoutChange,
}: Props) {
  const t = useTranslations('settings');
  const tAll = useTranslations();
  const locale = useLocale();
  const shopName = useAuthStore((state) => state.currentTenant?.business_name) ?? 'FloCafe';
  const headerTableLabel = tAll('pos.tableLabel', { name: '' })
    .replace(/[:：]s*$/, '')
    .trim();
  const [headerSampleDate] = useState(() => new Date());
  const headerDateText = headerSampleDate.toLocaleString(locale, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
  const paperMm = paperSize === 'thermal58' ? 58 : paperMmForProfile(profileId);
  const printMaxMm = paperMm - 8;
  const printMinMm = printMaxMm - 12;
  const [open, setOpen] = useState(false);
  const columns = columnsFromPaperWidth(paperWidth);
  const area = resolveThermalPrintArea(paperSize, { calibration });
  const clampedPrintWidth = Math.min(Math.max(area.widthMm, printMinMm), printMaxMm);
  const offsetMm = calibration.offsetMm;
  const fontSizePt = Math.round(area.fontPx * PT_PER_CSS_PX * 2) / 2;
  const specs = BILL_PRINT_CALIBRATION_SPECS;

  const areaLeftPct = (((paperMm - clampedPrintWidth) / 2 + offsetMm) / paperMm) * 100;
  const areaWidthPct = (clampedPrintWidth / paperMm) * 100;
  const subtitle = [printerName, portLabel].filter(Boolean).join(' · ');
  const receiptLogoRaster = usePosSettingsStore((state) => state.receiptLogoRaster);
  const logoPreviewUrl = useMemo(
    () => getThermalPreviewDataUrl(receiptLogoRaster),
    [receiptLogoRaster],
  );
  const printedLogo = printedLogoMm(
    receiptLogoRaster,
    paperMm,
    logoSize,
    typedLogoWidthMm,
    typedLogoHeightMm,
  );
  const logoWidthMm = printedLogo?.widthMm ?? null;
  const logoMaxWidthMm = printableWidthDots(paperMm) / DOTS_PER_MM;
  const [aspectLocked, setAspectLocked] = useState(
    !(typedLogoWidthMm > 0 && typedLogoHeightMm > 0),
  );
  const logoCustomized =
    typedLogoWidthMm > 0 || typedLogoHeightMm > 0 || logoSize !== DEFAULT_RECEIPT_LOGO_SIZE;
  const logoShiftLimitMm = logoWidthMm === null ? 0 : Math.max(0, (paperMm - logoWidthMm) / 2);
  const logoShiftMm = Math.min(logoShiftLimitMm, Math.max(-logoShiftLimitMm, logoOffsetMm));
  const logoShiftOwnPct =
    logoWidthMm === null || logoWidthMm === 0 ? 0 : (logoShiftMm / logoWidthMm) * 100;
  const logoEditable = logoSizeEditable && showLogo;
  const commitLogoWidth = (widthMm: number) =>
    onLogoDimensionsChange(widthMm, aspectLocked ? 0 : (printedLogo?.heightMm ?? 0));
  const commitLogoHeight = (heightMm: number) =>
    onLogoDimensionsChange(
      aspectLocked ? 0 : Math.min(printedLogo?.widthMm ?? 0, logoMaxWidthMm),
      heightMm,
    );
  const toggleAspectLock = () => {
    if (printedLogo) {
      if (aspectLocked) {
        onLogoDimensionsChange(
          normalizeReceiptLogoDimensionMm(printedLogo.widthMm),
          normalizeReceiptLogoDimensionMm(printedLogo.heightMm),
        );
      } else {
        onLogoDimensionsChange(normalizeReceiptLogoDimensionMm(printedLogo.widthMm), 0);
      }
    }
    setAspectLocked((locked) => !locked);
  };

  const snapshot = {
    calibration,
    logoSize,
    logoOffsetMm,
    logoWidthMm: typedLogoWidthMm,
    logoHeightMm: typedLogoHeightMm,
    paperSize,
    headerLayout,
  };
  const [baseline, setBaseline] = useState<typeof snapshot | null>(null);
  const [saving, setSaving] = useState(false);
  const dirty = baseline !== null && JSON.stringify(baseline) !== JSON.stringify(snapshot);
  const toggleOpen = () => {
    if (!open) setBaseline(snapshot);
    setOpen(!open);
  };
  const restoreBaseline = () => {
    if (!baseline) return;
    onCalibrationChange(baseline.calibration);
    onLogoSizeChange(baseline.logoSize);
    onLogoOffsetChange(baseline.logoOffsetMm);
    onLogoDimensionsChange(baseline.logoWidthMm, baseline.logoHeightMm);
    if (baseline.paperSize !== paperSize) onPaperSizeChange(baseline.paperSize);
    onHeaderLayoutChange?.(baseline.headerLayout);
    setAspectLocked(!(baseline.logoWidthMm > 0 && baseline.logoHeightMm > 0));
  };
  const saveSettings = async () => {
    if (!onSaveProfile) return;
    const saved = snapshot;
    setSaving(true);
    try {
      await onSaveProfile();
      setBaseline(saved);
    } catch {
      // The save handler reports its own failure.
    } finally {
      setSaving(false);
    }
  };
  const testPrint = async () => {
    try {
      await printCalibrationSampleBill(paperSize, calibration, headerLayout);
    } catch (error) {
      toast.error(
        error instanceof Error && error.message ? error.message : t('calibrationV2PrintFailed'),
      );
    }
  };
  const browserPath = connectionType !== 'webusb';
  const segment = (active: boolean) =>
    `h-7 rounded px-2.5 text-xs font-medium ${
      active ? 'bg-card text-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted'
    }`;
  const groupClass = 'rounded-md border border-border';
  const groupTitle =
    'border-b border-border bg-muted/40 px-3 py-1.5 text-xs font-semibold text-foreground';

  return (
    <div
      className="mt-4 overflow-hidden rounded-xl border border-border bg-card"
      data-testid="printer-calibration"
    >
      <button
        type="button"
        onClick={toggleOpen}
        aria-expanded={open}
        aria-controls="printer-calibration-body"
        className={`flex w-full items-center justify-between gap-3 px-4 py-3 text-start hover:bg-muted/60 ${
          open ? 'border-b border-border' : ''
        }`}
      >
        <span className="min-w-0">
          <span className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Printer size={16} className="shrink-0 text-muted-foreground" />
            {t('printerCalibrationTitle')}
          </span>
          {subtitle && (
            <span className="mt-0.5 block truncate text-xs text-muted-foreground" dir="auto">
              {subtitle}
            </span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2">
          {dirty && (
            <span
              className="h-2 w-2 rounded-full bg-amber-500"
              aria-label={t('calibrationUnsaved')}
            />
          )}
          <ChevronDown
            size={18}
            className={`text-foreground transition-transform ${open ? 'rotate-180' : ''}`}
            aria-hidden
          />
        </span>
      </button>

      {open && (
        <div id="printer-calibration-body" className="space-y-3 p-3 text-[13px]">
          {printMethod === 'browser' && browserPath ? (
            <div
              className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
              data-testid="printer-calibration-route"
              data-route="browser"
            >
              <span className="min-w-0 text-xs">
                <span className="font-medium">{t('printerCalibrationRouteBrowser')}</span>{' '}
                {t('printerCalibrationRouteBrowserHint')}
              </span>
              {onUseEscpos && (
                <button
                  type="button"
                  disabled={!calibrationEditable}
                  onClick={onUseEscpos}
                  className="h-7 shrink-0 rounded-md bg-brand px-2.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {t('printerCalibrationUseEscpos')}
                </button>
              )}
            </div>
          ) : printMethod === 'escpos' && printerId ? (
            <p
              className="rounded-md bg-muted/60 px-3 py-1.5 text-xs text-muted-foreground"
              data-testid="printer-calibration-route"
              data-route="escpos"
            >
              {t('printerCalibrationRouteEscpos', { port: portLabel || printerName })}
            </p>
          ) : null}

          {browserPath && (
            <PrinterCalibrationV2
              printMethod={printMethod}
              printerName={printerName}
              driverQuery={driverQuery ?? { name: printerName }}
              paperSize={paperSize}
              paperMm={paperMm}
              calibration={calibration}
              editable={calibrationEditable}
              onCalibrationChange={onCalibrationChange}
            />
          )}

          <div className="grid gap-3 lg:grid-cols-2">
            <section className={groupClass} data-testid="calibration-group-geometry">
              <h3 className={groupTitle}>{t('calibrationGroupGeometry')}</h3>
              <div className="divide-y divide-border px-3">
                <div className="flex min-h-9 items-center justify-between gap-3 py-0.5">
                  <span>{t('printerCalibrationPaperWidth')}</span>
                  <div
                    className="flex gap-0.5 rounded-md bg-muted/60 p-0.5"
                    role="radiogroup"
                    aria-label={t('printerCalibrationPaperWidth')}
                  >
                    {(['thermal58', 'thermal80'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={paperSize === option}
                        disabled={!calibrationEditable}
                        onClick={() => onPaperSizeChange(option)}
                        className={segment(paperSize === option)}
                        dir="ltr"
                      >
                        {option === 'thermal58' ? '58 mm' : '80 mm'}
                      </button>
                    ))}
                  </div>
                </div>
                <SliderTile
                  id="printer-calibration-print-width"
                  label={t('printerCalibrationPrintWidth')}
                  value={clampedPrintWidth}
                  unit="mm"
                  min={printMinMm}
                  max={printMaxMm}
                  step={specs.widthMm.step}
                  disabled={!calibrationEditable}
                  onChange={(widthMm) => onCalibrationChange({ widthMm })}
                />
                <SliderTile
                  id="printer-calibration-offset"
                  label={t(
                    printerId ? 'printerCalibrationOffsetBrowser' : 'printerCalibrationOffset',
                  )}
                  value={offsetMm}
                  unit="mm"
                  min={specs.offsetMm.min}
                  max={specs.offsetMm.max}
                  step={specs.offsetMm.step}
                  precision={1}
                  disabled={!calibrationEditable}
                  onChange={(value) => onCalibrationChange({ offsetMm: value })}
                />
                <div className="flex min-h-9 items-center justify-between gap-3 py-0.5">
                  <span>{t('printerCalibrationColumns')}</span>
                  <div
                    className="flex gap-0.5 rounded-md bg-muted/60 p-0.5"
                    role="radiogroup"
                    aria-label={t('printerCalibrationColumns')}
                  >
                    {COLUMN_OPTIONS.map((option) => (
                      <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={columns === option}
                        onClick={() => onColumnsChange(`cols-${option}`)}
                        className={segment(columns === option)}
                      >
                        {option}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="py-2">
                  <div className="rounded-md bg-muted/50 px-3 py-2">
                    <div
                      className="mx-auto max-w-full"
                      style={{ width: `${paperMm}mm`, zoom: 0.55 }}
                    >
                      <div className="border border-border bg-white py-2 text-neutral-900 shadow-sm">
                        <div
                          className="flex flex-col border-2 border-dashed border-neutral-400 transition-all"
                          style={{ marginLeft: `${areaLeftPct}%`, width: `${areaWidthPct}%` }}
                          dir="ltr"
                        >
                          <div className="border-b-2 border-dashed border-neutral-400 py-1.5 text-center">
                            {showLogo && logoPreviewUrl && printedLogo && (
                              <img
                                src={logoPreviewUrl}
                                alt=""
                                className="mx-auto mb-1 block transition-all"
                                style={{
                                  width: `${printedLogo.widthMm}mm`,
                                  height: `${printedLogo.heightMm}mm`,
                                  maxWidth: 'none',
                                  translate: `${logoShiftOwnPct}% 0`,
                                }}
                                data-testid="printer-calibration-logo"
                              />
                            )}
                            <div className="text-sm font-bold">FloCafe POS</div>
                          </div>
                          <div className="border-b-2 border-dashed border-neutral-400 px-0.5 py-1">
                            <ColumnLine
                              text={'1234567890'.repeat(5).slice(0, columns)}
                              columns={columns}
                            />
                          </div>
                          <div
                            className="border-b-2 border-dashed border-neutral-400 px-1 py-1"
                            style={{ fontSize: `${area.fontPx}px`, lineHeight: area.lineHeight }}
                          >
                            <div className="flex justify-between">
                              <span>Item A</span>
                              <span>150.00</span>
                            </div>
                            <div className="flex justify-between font-bold">
                              <span>TOTAL</span>
                              <span>150.00</span>
                            </div>
                          </div>
                          <div className="flex justify-center py-1.5">
                            <div
                              className="grid place-items-center border-2 border-neutral-800 text-[10px] font-semibold"
                              style={{ width: `${area.qrSizeMm}mm`, height: `${area.qrSizeMm}mm` }}
                              data-testid="printer-calibration-qr"
                            >
                              QR
                            </div>
                          </div>
                        </div>
                      </div>
                      <div className="mt-1 text-center text-xs text-foreground" dir="ltr">
                        |&larr; {paperMm} mm &rarr;|
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </section>

            <section className={groupClass} data-testid="calibration-group-appearance">
              <h3 className={groupTitle}>{t('calibrationGroupAppearance')}</h3>
              <div className="divide-y divide-border px-3">
                <SliderTile
                  id="printer-calibration-font-size"
                  label={t('printerCalibrationFontSize')}
                  value={fontSizePt}
                  unit="pt"
                  min={specs.fontSizePt.min}
                  max={specs.fontSizePt.max}
                  step={specs.fontSizePt.step}
                  precision={1}
                  disabled={!calibrationEditable}
                  onChange={(value) => onCalibrationChange({ fontSizePt: value })}
                  onReset={
                    calibration.fontSizePt > 0
                      ? () => onCalibrationChange({ fontSizePt: 0 })
                      : undefined
                  }
                  resetLabel={t('printerCalibrationAuto')}
                />
                <SliderTile
                  id="printer-calibration-logo-size"
                  label={t('logoWidth')}
                  note={
                    showLogo
                      ? t('logoSizeHint', { mm: formatMm(logoMaxWidthMm) })
                      : t('printerCalibrationLogoOffHint')
                  }
                  value={printedLogo?.widthMm ?? 0}
                  unit="mm"
                  min={RECEIPT_LOGO_DIMENSION_MIN_MM}
                  max={logoMaxWidthMm}
                  step={RECEIPT_LOGO_DIMENSION_STEP_MM}
                  disabled={!logoEditable || !printedLogo}
                  onChange={commitLogoWidth}
                  onReset={
                    logoCustomized
                      ? () => {
                          onLogoDimensionsChange(0, 0);
                          onLogoSizeChange(DEFAULT_RECEIPT_LOGO_SIZE);
                          setAspectLocked(true);
                        }
                      : undefined
                  }
                  resetLabel={t('logoSizeReset')}
                />
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    <SliderTile
                      id="printer-calibration-logo-height"
                      label={t('logoHeight')}
                      value={printedLogo?.heightMm ?? 0}
                      unit="mm"
                      min={RECEIPT_LOGO_DIMENSION_MIN_MM}
                      max={RECEIPT_LOGO_DIMENSION_MAX_MM}
                      step={RECEIPT_LOGO_DIMENSION_STEP_MM}
                      disabled={!logoEditable || !printedLogo}
                      onChange={commitLogoHeight}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={toggleAspectLock}
                    disabled={!logoEditable || !printedLogo}
                    aria-pressed={aspectLocked}
                    title={t('logoAspectLock')}
                    aria-label={t('logoAspectLock')}
                    className={`grid h-8 w-8 place-items-center rounded-md disabled:cursor-not-allowed disabled:opacity-50 ${
                      aspectLocked
                        ? 'bg-muted text-foreground'
                        : 'text-muted-foreground hover:bg-muted'
                    }`}
                  >
                    {aspectLocked ? <Link2 size={14} /> : <Link2Off size={14} />}
                  </button>
                </div>
                <SliderTile
                  id="printer-calibration-logo-offset"
                  label={t('logoOffset')}
                  value={logoOffsetMm}
                  unit="mm"
                  min={-RECEIPT_LOGO_OFFSET_LIMIT_MM}
                  max={RECEIPT_LOGO_OFFSET_LIMIT_MM}
                  step={RECEIPT_LOGO_OFFSET_STEP_MM}
                  precision={1}
                  disabled={!logoEditable}
                  onChange={onLogoOffsetChange}
                  onReset={logoOffsetMm !== 0 ? () => onLogoOffsetChange(0) : undefined}
                  resetLabel={t('logoOffsetCenter')}
                />
                <SliderTile
                  id="printer-calibration-qr-size"
                  label={t('printerCalibrationQrSize')}
                  value={area.qrSizeMm}
                  unit="mm"
                  min={specs.qrSizeMm.min}
                  max={Math.min(specs.qrSizeMm.max, clampedPrintWidth)}
                  step={specs.qrSizeMm.step}
                  disabled={!calibrationEditable}
                  onChange={(qrSizeMm) => onCalibrationChange({ qrSizeMm })}
                />
                <SliderTile
                  id="printer-calibration-line-spacing"
                  label={t('printerCalibrationLineSpacing')}
                  value={area.lineHeight}
                  min={specs.lineHeight.min}
                  max={specs.lineHeight.max}
                  step={specs.lineHeight.step}
                  precision={1}
                  disabled={!calibrationEditable}
                  onChange={(lineHeight) => onCalibrationChange({ lineHeight })}
                />
              </div>
            </section>
          </div>

          {onHeaderLayoutChange && (
            <ReceiptHeaderLayoutSection
              layout={headerLayout}
              onChange={onHeaderLayoutChange}
              editable={calibrationEditable}
              contentWidthMm={area.widthMm}
              shopName={shopName}
              tableLabel={headerTableLabel}
              dateText={headerDateText}
              printMethod={printMethod}
            />
          )}

          <details className={groupClass} data-testid="calibration-group-advanced">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted/40">
              {t('calibrationGroupAdvanced')}
              <ChevronDown size={14} className="text-muted-foreground" aria-hidden />
            </summary>
            <div className="grid gap-x-6 border-t border-border px-3 sm:grid-cols-2 lg:grid-cols-3">
              <SliderTile
                id="printer-calibration-scale"
                label={t('calibrationV2ScaleLabel')}
                value={calibration.scalePct || 100}
                unit="%"
                min={specs.scalePct.min}
                max={specs.scalePct.max}
                step={specs.scalePct.step}
                disabled={!calibrationEditable}
                onChange={(value) => onCalibrationChange({ scalePct: value === 100 ? 0 : value })}
              />
              <SliderTile
                id="printer-calibration-padding"
                label={t('calibrationV2PaddingLabel')}
                value={calibration.paddingMm}
                unit="mm"
                min={specs.paddingMm.min}
                max={specs.paddingMm.max}
                step={specs.paddingMm.step}
                disabled={!calibrationEditable}
                onChange={(paddingMm) => onCalibrationChange({ paddingMm })}
              />
              <SliderTile
                id="printer-calibration-top-offset"
                label={t('calibrationV2TopOffsetLabel')}
                value={calibration.topOffsetMm}
                unit="mm"
                min={specs.topOffsetMm.min}
                max={specs.topOffsetMm.max}
                step={specs.topOffsetMm.step}
                disabled={!calibrationEditable}
                onChange={(topOffsetMm) => onCalibrationChange({ topOffsetMm })}
              />
            </div>
          </details>

          <PrinterPaperCalibrationSection
            printerId={printerId}
            connectionType={connectionType}
            columns={columns}
            legacyOffsetMm={calibration.offsetMm}
            editable={calibrationEditable}
            printMethod={printMethod}
          />

          <div
            className="sticky bottom-0 -mx-3 -mb-3 flex flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-3 py-2"
            data-testid="calibration-action-bar"
          >
            <span
              className={`flex items-center gap-1.5 text-xs ${dirty ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}
              data-testid="calibration-dirty"
              data-dirty={dirty ? 'true' : 'false'}
            >
              <span className={`h-2 w-2 rounded-full ${dirty ? 'bg-amber-500' : 'bg-green-500'}`} />
              {dirty ? t('calibrationUnsaved') : t('calibrationAllSaved')}
            </span>
            <span className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={!calibrationEditable || !dirty}
                onClick={restoreBaseline}
                className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50"
              >
                <Undo2 size={13} /> {t('calibrationActionRestore')}
              </button>
              {browserPath && (
                <button
                  type="button"
                  onClick={() => void testPrint()}
                  className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted"
                >
                  <Printer size={13} /> {t('calibrationActionTestPrint')}
                </button>
              )}
              {onSaveProfile && (
                <button
                  type="button"
                  disabled={!calibrationEditable || saving}
                  onClick={() => void saveSettings()}
                  className="inline-flex h-8 items-center gap-1 rounded-md bg-brand px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  <Save size={13} /> {t('calibrationActionSave')}
                </button>
              )}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

function ColumnLine({ text, columns }: { text: string; columns: number }) {
  return (
    <svg viewBox={`0 0 ${columns * 6} 12`} className="block w-full" aria-label={text}>
      <text
        x={0}
        y={10}
        fontSize={10}
        fontFamily="ui-monospace, monospace"
        textLength={text.length * 6}
        lengthAdjust="spacingAndGlyphs"
        fill="currentColor"
      >
        {text}
      </text>
    </svg>
  );
}

'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Check, AlertTriangle, ScanSearch, Printer, RotateCcw, Wand2 } from 'lucide-react';
import { DEFAULT_BILL_PRINT_CALIBRATION, type BillPrintCalibration } from '@print/image-raster';
import type { ReceiptHeaderLayout } from '@print/receipt-header';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { usePosSettingsStore, type PaperSize } from '@/store/pos-settings';
import { resolveThermalPrintArea } from '@/lib/printer/web-print';
import {
  PATTERN_BOX_WIDTHS_MM,
  physicalMarginsMm,
  printCalibrationPattern,
  printSampleCalibrationBill,
  suggestOffsetMm,
  suggestScalePct,
} from '@/lib/printer/calibration-pattern';

export interface DriverGeometry {
  name: string;
  driver: string;
  port: string;
  isDefault: boolean;
  paperWidthMm: number;
  printableLeftMm: number;
  printableWidthMm: number;
  hardMarginLeftMm: number;
  hardMarginRightMm: number;
  dpiX: number | null;
  dpiY: number | null;
}

const HTML_FIELDS = ['widthMm', 'offsetMm', 'scalePct', 'paddingMm', 'topOffsetMm'] as const;

/** Fixed test profiles for the first physical comparison on the driver's 72 mm page. */
export const TEST_PROFILES = [
  { id: 'A', widthMm: 66, offsetMm: 0 },
  { id: 'B', widthMm: 68, offsetMm: -2 },
  { id: 'C', widthMm: 68, offsetMm: -1 },
] as const;

type Props = {
  printMethod?: 'escpos' | 'browser';
  printerName: string;
  driverQuery: { ip?: string | null; device?: string | null; name?: string | null };
  paperSize: PaperSize;
  paperMm: number;
  calibration: BillPrintCalibration;
  editable: boolean;
  onCalibrationChange: (patch: Partial<BillPrintCalibration>) => void;
};

/** Prints the made-up sample bill through the browser path with the given calibration. */
export async function printCalibrationSampleBill(
  paperSize: PaperSize,
  calibration: Partial<BillPrintCalibration>,
  headerLayout?: ReceiptHeaderLayout | null,
): Promise<void> {
  const tenant = useAuthStore.getState().currentTenant;
  if (!tenant) throw new Error();
  const pos = usePosSettingsStore.getState();
  await printSampleCalibrationBill(tenant, {
    paperSize,
    printCalibration: calibration,
    headerLayout: headerLayout === undefined ? pos.billHeaderLayout : headerLayout,
    trimDecimals: pos.printerTrimDecimals,
    footerNote: pos.billFooterMessage || undefined,
    businessName: tenant.business_name,
    showBusinessName: pos.billShowName,
    showLogo: pos.billShowLogo,
    receiptLogo: pos.billShowLogo ? pos.receiptLogo : undefined,
    receiptLogoRaster: pos.billShowLogo ? pos.receiptLogoRaster : undefined,
    receiptLogoSize: pos.billLogoSize,
    receiptLogoWidthMm: pos.billLogoWidthMm,
    receiptLogoHeightMm: pos.billLogoHeightMm,
    showTableNumber: true,
  });
}

function pick(calibration: BillPrintCalibration): Partial<BillPrintCalibration> {
  return Object.fromEntries(HTML_FIELDS.map((field) => [field, calibration[field]]));
}

export function PrinterCalibrationV2({
  printMethod,
  printerName,
  driverQuery,
  paperSize,
  paperMm,
  calibration,
  editable,
  onCalibrationChange,
}: Props) {
  const t = useTranslations('settings');
  const [driver, setDriver] = useState<DriverGeometry | null>(null);
  const [detecting, setDetecting] = useState(false);
  const [detected, setDetected] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const area = resolveThermalPrintArea(paperSize, { calibration });
  const printableMm = driver?.printableWidthMm || area.pageMm;
  const margins = physicalMarginsMm({
    paperMm,
    printableMm,
    leftMm: area.leftMm,
    widthMm: area.widthMm,
  });
  const dpi = driver?.dpiX ?? null;
  const effectiveOffsetMm = Math.round((area.leftMm - (area.pageMm - area.widthMm) / 2) * 10) / 10;
  const offsetClamped = effectiveOffsetMm !== calibration.offsetMm;

  const detect = async () => {
    setDetecting(true);
    try {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(driverQuery)) if (value) params.set(key, value);
      const { data } = await api.get<{ match: DriverGeometry | null }>(
        `/printers/driver-geometry?${params.toString()}`,
      );
      setDriver(data.match);
    } catch {
      setDriver(null);
    } finally {
      setDetected(true);
      setDetecting(false);
    }
  };

  useEffect(() => {
    void detect();
    // Detect once per printer; the query only changes when another printer is opened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [driverQuery.ip, driverQuery.device, driverQuery.name]);

  const patternInfo = (override?: Partial<BillPrintCalibration>, profile?: string) => {
    const printed = resolveThermalPrintArea(paperSize, {
      calibration: { ...calibration, ...override },
    });
    const offset = override?.offsetMm ?? calibration.offsetMm;
    return {
      title: profile
        ? `${t('calibrationV2PatternTitle')} · ${t('calibrationV2Profile', { id: profile })}`
        : t('calibrationV2PatternTitle'),
      printerLine: `${driver?.name ?? printerName} · ${dpi ? `${dpi} DPI` : '-'}`,
      methodLine: `${t('calibrationV2Method')}: ${printMethod === 'escpos' ? 'ESC/POS' : 'Windows / HTML'} · page ${printed.pageMm} mm · W ${printed.widthMm} mm · offset ${offset} mm · L ${printed.leftMm} mm · ${(printed.scale * 100).toFixed(0)}%`,
      referenceLabel: t('calibrationV2ReferenceLabel'),
      measureHint: t('calibrationV2MeasureHint'),
    };
  };

  const runPrint = async (job: () => Promise<void>) => {
    try {
      await job();
    } catch (error) {
      toast.error(
        error instanceof Error && error.message ? error.message : t('calibrationV2PrintFailed'),
      );
    }
  };
  const printPattern = (override?: Partial<BillPrintCalibration>, profile?: string) =>
    runPrint(() =>
      printCalibrationPattern({
        paperSize,
        calibration: { ...calibration, ...override },
        info: patternInfo(override, profile),
      }),
    );
  const printSample = (override?: Partial<BillPrintCalibration>) =>
    runPrint(() => printCalibrationSampleBill(paperSize, { ...calibration, ...override }));

  const pair = (label: string, value: string) => (
    <div className="flex justify-between gap-2">
      <span className="truncate text-muted-foreground">{label}</span>
      <span className="shrink-0 font-medium text-foreground tabular-nums">{value}</span>
    </div>
  );
  const chip =
    'inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 hover:bg-muted disabled:opacity-50';

  return (
    <section
      className="space-y-2 rounded-md border border-border p-2.5 text-xs"
      data-testid="printer-calibration-v2"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <span className="text-[13px] font-semibold text-foreground">
            {t('calibrationV2Title')}
          </span>
          <span className="rounded bg-brand/10 px-1.5 py-0.5 text-[11px] font-medium text-brand">
            {printMethod === 'escpos' ? 'ESC/POS' : 'Windows / HTML'}
          </span>
        </span>
        <button type="button" onClick={() => void detect()} disabled={detecting} className={chip}>
          <ScanSearch size={12} /> {t('calibrationV2Detect')}
        </button>
      </div>

      <div className="grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
        <div className="space-y-0.5" data-testid="calibration-v2-driver">
          {driver ? (
            <>
              {pair(t('calibrationV2Queue'), driver.isDefault ? `${driver.name} ★` : driver.name)}
              {pair(t('calibrationV2Driver'), driver.driver)}
              {pair(
                t('calibrationV2Printable'),
                `${driver.printableWidthMm} / ${driver.paperWidthMm} mm`,
              )}
              {pair(
                t('calibrationV2HardMargins'),
                `${driver.hardMarginLeftMm} / ${driver.hardMarginRightMm} mm`,
              )}
              {pair(
                t('calibrationV2Dpi'),
                driver.dpiX ? `${driver.dpiX} × ${driver.dpiY ?? driver.dpiX}` : '-',
              )}
            </>
          ) : (
            <p className="text-muted-foreground">
              {detecting || !detected ? t('calibrationV2Detecting') : t('calibrationV2NoDriver')}
            </p>
          )}
        </div>
        <div className="space-y-0.5" data-testid="calibration-v2-layout">
          {pair(t('calibrationV2PhysicalPaper'), `${paperMm} mm`)}
          {pair(t('calibrationV2Content'), `${area.widthMm} mm`)}
          {pair(t('calibrationV2EffectiveOffset'), `${effectiveOffsetMm} mm`)}
          {pair(
            `${t('calibrationV2MarginLeft')} / ${t('calibrationV2MarginRight')}`,
            `${margins.leftMm} / ${margins.rightMm} mm`,
          )}
          {pair(
            t('calibrationV2RasterWidth'),
            dpi ? `${Math.round((area.widthMm * dpi) / 25.4)} px @ ${dpi} DPI` : '-',
          )}
          {offsetClamped && (
            <p
              className="flex items-center gap-1 text-amber-700 dark:text-amber-300"
              data-testid="calibration-v2-offset-clamped"
            >
              <AlertTriangle size={12} className="shrink-0" />{' '}
              {t('calibrationV2OffsetClamped', {
                requested: calibration.offsetMm,
                effective: effectiveOffsetMm,
              })}
            </p>
          )}
          {margins.overflowMm > 0 ? (
            <p
              className="flex items-center gap-1 text-amber-700 dark:text-amber-300"
              data-testid="calibration-v2-overflow"
            >
              <AlertTriangle size={12} className="shrink-0" />{' '}
              {t('calibrationV2Overflow', { mm: margins.overflowMm })}
            </p>
          ) : (
            <p
              className="flex items-center gap-1 text-green-700 dark:text-green-400"
              data-testid="calibration-v2-fits"
            >
              <Check size={12} /> {t('calibrationV2Fits')}
            </p>
          )}
        </div>
      </div>

      <div
        className="flex flex-wrap items-center gap-1.5 border-t border-border pt-2"
        data-testid="calibration-v2-profiles"
      >
        <span className="text-muted-foreground">{t('calibrationV2TestProfiles')}</span>
        {TEST_PROFILES.map((profile) => (
          <span
            key={profile.id}
            className="inline-flex h-7 overflow-hidden rounded-md border border-border"
          >
            <button
              type="button"
              onClick={() =>
                void printPattern(
                  {
                    widthMm: profile.widthMm,
                    offsetMm: profile.offsetMm,
                    scalePct: 0,
                    paddingMm: 0,
                  },
                  profile.id,
                )
              }
              className="px-2 hover:bg-muted"
            >
              {t('calibrationV2Profile', { id: profile.id })} · {profile.widthMm} mm /{' '}
              {profile.offsetMm} mm
            </button>
            <button
              type="button"
              disabled={!editable}
              onClick={() =>
                onCalibrationChange({ widthMm: profile.widthMm, offsetMm: profile.offsetMm })
              }
              className="border-s border-border px-2 text-brand hover:bg-muted disabled:opacity-50"
            >
              {t('calibrationV2UseProfile', { id: profile.id })}
            </button>
          </span>
        ))}
      </div>

      <div className="flex flex-wrap gap-1.5">
        <button type="button" onClick={() => void printPattern()} className={chip}>
          <Printer size={12} /> {t('calibrationV2PrintPattern')}
        </button>
        <button
          type="button"
          disabled={!editable}
          onClick={() => setWizardOpen(true)}
          className={chip}
        >
          <Wand2 size={12} /> {t('calibrationV2Wizard')}
        </button>
        <button
          type="button"
          disabled={!editable}
          onClick={() => onCalibrationChange(pick(DEFAULT_BILL_PRINT_CALIBRATION))}
          className={chip}
        >
          <RotateCcw size={12} /> {t('calibrationV2Reset')}
        </button>
      </div>

      {wizardOpen && (
        <CalibrationWizard
          calibration={calibration}
          driver={driver}
          onDetect={detect}
          onPrintPattern={() => void printPattern({ scalePct: 0 })}
          onPrintSample={(override) => void printSample(override)}
          onApply={async (patch) => {
            onCalibrationChange(patch);
            setWizardOpen(false);
            toast.success(t('calibrationV2WizardApplied'));
          }}
          onClose={() => setWizardOpen(false)}
        />
      )}
    </section>
  );
}

function CalibrationWizard({
  calibration,
  driver,
  onDetect,
  onPrintPattern,
  onPrintSample,
  onApply,
  onClose,
}: {
  calibration: BillPrintCalibration;
  driver: DriverGeometry | null;
  onDetect: () => Promise<void>;
  onPrintPattern: () => void;
  onPrintSample: (override: Partial<BillPrintCalibration>) => void;
  onApply: (patch: Partial<BillPrintCalibration>) => Promise<void>;
  onClose: () => void;
}) {
  const t = useTranslations('settings');
  const [step, setStep] = useState(1);
  const [lineMm, setLineMm] = useState('');
  const [boxMm, setBoxMm] = useState<number>(68);
  const [leftMm, setLeftMm] = useState('');
  const [rightMm, setRightMm] = useState('');
  const scale = suggestScalePct(Number(lineMm), calibration.scalePct);
  const offset = suggestOffsetMm(Number(leftMm), Number(rightMm), calibration.offsetMm);
  const suggestion: Partial<BillPrintCalibration> = {
    widthMm: boxMm,
    ...(scale !== null ? { scalePct: scale === 100 ? 0 : scale } : {}),
    ...(offset !== null ? { offsetMm: offset } : {}),
  };
  const steps = 6;
  const input = (value: string, set: (v: string) => void, id: string) => (
    <input
      id={id}
      type="number"
      inputMode="decimal"
      step="0.5"
      min="0"
      value={value}
      onChange={(event) => set(event.target.value)}
      className="w-24 rounded-md border border-border bg-background px-2 py-1 text-sm"
    />
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t('calibrationV2Wizard')}
      data-testid="calibration-wizard"
      onKeyDown={(event) => event.key === 'Escape' && onClose()}
    >
      <div className="w-full max-w-md space-y-4 rounded-xl bg-card p-5 text-sm shadow-xl">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-foreground">{t('calibrationV2Wizard')}</span>
          <span className="text-xs text-muted-foreground">
            {t('calibrationV2WizardStep', { step, total: steps })}
          </span>
        </div>

        {step === 1 && (
          <div className="space-y-2">
            <p>{t('calibrationV2WizardDetect')}</p>
            <p className="rounded-lg bg-muted/50 p-2 text-xs">
              {driver
                ? `${driver.name} · ${driver.printableWidthMm} mm · ${driver.dpiX ?? '-'} DPI`
                : t('calibrationV2NoDriver')}
            </p>
            <button
              type="button"
              onClick={() => void onDetect()}
              className="rounded-md border border-border px-2 py-1 text-xs hover:bg-muted"
            >
              {t('calibrationV2Detect')}
            </button>
          </div>
        )}
        {step === 2 && (
          <div className="space-y-2">
            <p>{t('calibrationV2WizardPrint')}</p>
            <button
              type="button"
              onClick={onPrintPattern}
              className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t('calibrationV2PrintPattern')}
            </button>
          </div>
        )}
        {step === 3 && (
          <div className="space-y-2">
            <label htmlFor="wizard-line" className="block">
              {t('calibrationV2WizardLine')}
            </label>
            {input(lineMm, setLineMm, 'wizard-line')}
            <p className="text-xs text-muted-foreground" data-testid="wizard-scale">
              {scale === null
                ? t('calibrationV2WizardLineHint')
                : t('calibrationV2WizardScale', { pct: scale })}
            </p>
          </div>
        )}
        {step === 4 && (
          <div className="space-y-2">
            <span className="block">{t('calibrationV2WizardBox')}</span>
            <div className="flex flex-wrap gap-1">
              {PATTERN_BOX_WIDTHS_MM.map((width) => (
                <button
                  key={width}
                  type="button"
                  aria-pressed={boxMm === width}
                  onClick={() => setBoxMm(width)}
                  className={`rounded-md px-2 py-1 text-xs ${boxMm === width ? 'bg-brand text-white' : 'border border-border hover:bg-muted'}`}
                >
                  {width} mm
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label htmlFor="wizard-left">{t('calibrationV2MarginLeft')}</label>
              {input(leftMm, setLeftMm, 'wizard-left')}
              <label htmlFor="wizard-right">{t('calibrationV2MarginRight')}</label>
              {input(rightMm, setRightMm, 'wizard-right')}
            </div>
            <p className="text-xs text-muted-foreground" data-testid="wizard-offset">
              {offset === null
                ? t('calibrationV2WizardMarginHint')
                : t('calibrationV2WizardOffset', { mm: offset })}
            </p>
          </div>
        )}
        {step === 5 && (
          <div className="space-y-2">
            <p>{t('calibrationV2WizardSample')}</p>
            <button
              type="button"
              onClick={() => onPrintSample(suggestion)}
              className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
            >
              {t('calibrationV2PrintSample')}
            </button>
          </div>
        )}
        {step === 6 && (
          <div className="space-y-2" data-testid="wizard-summary">
            <p>{t('calibrationV2WizardConfirm')}</p>
            <ul className="rounded-lg bg-muted/50 p-2 text-xs">
              <li>
                {t('calibrationV2Content')}: {suggestion.widthMm} mm
              </li>
              <li>
                {t('calibrationV2OffsetLabel')}: {suggestion.offsetMm ?? calibration.offsetMm} mm
              </li>
              <li>
                {t('calibrationV2ScaleLabel')}: {suggestion.scalePct || 100}%
              </li>
            </ul>
          </div>
        )}

        <div className="flex justify-between gap-2">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-xs hover:bg-muted"
          >
            {t('calibrationV2WizardCancel')}
          </button>
          <div className="flex gap-2">
            {step > 1 && (
              <button
                type="button"
                onClick={() => setStep(step - 1)}
                className="rounded-lg border border-border px-3 py-1.5 text-xs hover:bg-muted"
              >
                {t('calibrationV2WizardBack')}
              </button>
            )}
            {step < steps ? (
              <button
                type="button"
                onClick={() => setStep(step + 1)}
                className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
              >
                {t('calibrationV2WizardNext')}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void onApply(suggestion)}
                className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
              >
                {t('calibrationV2WizardApply')}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

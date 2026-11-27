'use client';

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlignCenter,
  ArrowUpDown,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  FileText,
  Info,
  Loader2,
  PanelBottom,
  Printer,
  RotateCcw,
  Ruler,
  Save,
  Scissors,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import axios from 'axios';
import api from '@/lib/api';
import {
  DEFAULT_PRINTER_PAPER_CALIBRATION,
  isDefaultPaperCalibration,
  maxColumnsForDots,
  normalizePaperCalibrationValue,
  normalizePrinterPaperCalibration,
  PAPER_CALIBRATION_SPECS,
  PAPER_CALIBRATION_STEP_MM,
  PAPER_CONTENT_ALIGNMENTS,
  resolvePaperLayout,
  type PaperContentAlign,
  type PaperCutMode,
  type PaperLayout,
  type PrinterPaperCalibration,
} from '@print/paper-calibration';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { SliderTile } from '@/components/settings/PrinterCalibrationCard';
import { NumericStepper } from '@/components/settings/NumericStepper';
import type { PaperSize } from '@/store/pos-settings';

export type PrinterHeadInfo = {
  headDots: number;
  dotsPerMm: number;
  dpi: number;
  columns: number;
  profileId: string;
  profileLabel: string;
  raster: boolean;
  /** The cut the printer profile sends. */
  cutMode?: 'full' | 'partial';
};

type Props = {
  printerId: string | null;
  printerName: string;
  connectionType: string;
  columns: number;
  /** The store-wide bill offset this printer uses until it has its own calibration. */
  legacyOffsetMm: number;
  editable: boolean;
  /** Bills sent through the browser dialog leave feed and cut to the printer driver. */
  printMethod?: 'escpos' | 'browser';
  paperSize: PaperSize;
  onPaperSizeChange: (paperSize: PaperSize) => void;
  /** Persists the paper size, which is a store-wide printing setting. */
  onSavePaperSize?: () => Promise<void> | void;
};

const NUMERIC_TILES = [
  ['leftMarginMm', 'paperCalibrationLeftMargin'],
  ['rightMarginMm', 'paperCalibrationRightMargin'],
  ['topMarginMm', 'paperCalibrationTopMargin'],
  ['offsetMm', 'paperCalibrationOffset'],
] as const;

/** A full cut (GS V 0) cuts where the paper stands, so a short feed can cut the last lines. */
const SHORT_CUT_FEED_MM = 10;
const SPACING_STEP_MM = 1;
const PREVIEW_ITEM_COUNTS = [1, 3, 5, 10, 20] as const;

export const RECOMMENDED_FEED_CUT: Partial<PrinterPaperCalibration> = {
  bottomMarginMm: 0,
  cutFeedMode: 'custom',
  cutFeedMm: 5,
  feedAfterCutMm: 0,
  autoCut: true,
};

export function paperMmForHead(headDots: number): number {
  return headDots <= 384 ? 58 : 80;
}

/** Where the head and content sit on the paper, in mm from the paper's left edge. */
export function paperPreviewGeometry(head: PrinterHeadInfo, layout: PaperLayout) {
  const paperMm = paperMmForHead(head.headDots);
  const headMm = head.headDots / head.dotsPerMm;
  const headLeftMm = Math.max(0, (paperMm - headMm) / 2);
  return {
    paperMm,
    headMm,
    headLeftMm,
    contentLeftMm: headLeftMm + layout.leftDots / head.dotsPerMm,
    contentMm: layout.contentDots / head.dotsPerMm,
  };
}

type FeedCutRoute = 'escpos' | 'driver' | 'webusb';

export function PrinterPaperCalibrationSection({
  printerId,
  printerName,
  connectionType,
  columns,
  legacyOffsetMm,
  editable,
  printMethod,
  paperSize,
  onPaperSizeChange,
  onSavePaperSize,
}: Props) {
  const t = useTranslations('settings');
  const [head, setHead] = useState<PrinterHeadInfo | null>(null);
  const [values, setValues] = useState<PrinterPaperCalibration>(DEFAULT_PRINTER_PAPER_CALIBRATION);
  const [saved, setSaved] = useState<PrinterPaperCalibration | null>(null);
  const [savedPaperSize, setSavedPaperSize] = useState<PaperSize>(paperSize);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [itemCount, setItemCount] = useState<number>(1);

  useEffect(() => {
    if (!printerId) return;
    const controller = new AbortController();
    api
      .get(`/printer-calibration/${encodeURIComponent(printerId)}`, {
        signal: controller.signal,
      })
      .then((res) => {
        const stored = res.data?.calibration
          ? normalizePrinterPaperCalibration(res.data.calibration)
          : null;
        setHead(res.data?.head ?? null);
        // A printer without a stored calibration prints with the defaults, so they count as saved.
        setSaved(stored ?? normalizePrinterPaperCalibration(DEFAULT_PRINTER_PAPER_CALIBRATION));
        setValues(
          stored ?? {
            ...DEFAULT_PRINTER_PAPER_CALIBRATION,
            offsetMm: normalizePaperCalibrationValue('offsetMm', legacyOffsetMm),
          },
        );
        setLoaded(true);
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });
    return () => controller.abort();
    // The legacy offset only seeds the form when the printer has no calibration yet.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [printerId]);

  const layout = useMemo(
    () => (head ? resolvePaperLayout(head.headDots, head.dotsPerMm, values) : null),
    [head, values],
  );
  const paperDirty = paperSize !== savedPaperSize;
  const valuesDirty = saved !== null && JSON.stringify(values) !== JSON.stringify(saved);
  const dirty = valuesDirty || paperDirty;
  const maxColumns = layout ? maxColumnsForDots(layout.contentDots) : null;
  const disabled = !editable || !printerId || !loaded;
  const route: FeedCutRoute =
    connectionType === 'webusb' ? 'webusb' : printMethod === 'browser' ? 'driver' : 'escpos';
  const controlled = route !== 'escpos';
  const feedOff = disabled || controlled;
  const cutOff = feedOff || !values.autoCut;
  const profileCut = head?.cutMode ?? 'full';
  const shownCut: Exclude<PaperCutMode, 'profile'> =
    values.cutMode === 'profile' ? profileCut : values.cutMode;
  const customFeed = values.cutFeedMode === 'custom';
  const shortFeed =
    !controlled &&
    customFeed &&
    values.autoCut &&
    shownCut === 'full' &&
    values.bottomMarginMm + values.cutFeedMm < SHORT_CUT_FEED_MM;
  const paperMm = paperSize === 'thermal58' ? 58 : 80;

  if (!printerId) {
    return (
      <p className="mt-4 rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
        {t('paperCalibrationSaveFirst')}
      </p>
    );
  }

  const set = (patch: Partial<PrinterPaperCalibration>) =>
    setValues((previous) => normalizePrinterPaperCalibration({ ...previous, ...patch }));
  const nudge = (deltaMm: number) => set({ offsetMm: values.offsetMm + deltaMm });
  const autoCenter = () => {
    const margin = (values.leftMarginMm + values.rightMarginMm) / 2;
    set({
      offsetMm: 0,
      align: 'center',
      leftMarginMm: margin,
      rightMarginMm: margin,
    });
  };
  const resetRecommended = () => {
    set(RECOMMENDED_FEED_CUT);
    toast(t('paperRecommendedApplied'));
  };

  const errorText = (err: unknown, fallback: string) => {
    const apiError = axios.isAxiosError(err) ? err.response?.data?.error : null;
    return typeof apiError === 'string' && apiError ? `${fallback}: ${apiError}` : fallback;
  };

  const save = async () => {
    setBusy('save');
    try {
      if (valuesDirty) {
        const path = `/printer-calibration/${encodeURIComponent(printerId)}`;
        if (isDefaultPaperCalibration(values) && legacyOffsetMm === 0) {
          await api.delete(path);
          setSaved(normalizePrinterPaperCalibration(DEFAULT_PRINTER_PAPER_CALIBRATION));
        } else {
          const res = await api.put(path, values);
          setSaved(normalizePrinterPaperCalibration(res.data?.calibration ?? values));
        }
      }
      if (paperDirty && onSavePaperSize) {
        await onSavePaperSize();
        setSavedPaperSize(paperSize);
      }
      toast.success(t('paperCalibrationSaved'));
    } catch (err) {
      toast.error(errorText(err, t('paperCalibrationSaveFailed')));
    } finally {
      setBusy(null);
    }
  };

  const testPrint = async () => {
    if (connectionType === 'webusb') {
      toast(t('webusbTestHint'));
      return;
    }
    setBusy('test');
    try {
      await api.post(`/printer-calibration/${encodeURIComponent(printerId)}/test`, values);
      toast.success(t('testPrintSent'));
    } catch (err) {
      toast.error(errorText(err, t('testPrintFailed')));
    } finally {
      setBusy(null);
    }
  };

  const panelClass = 'min-w-0 rounded-xl border border-border bg-card px-4 py-4 shadow-sm';
  const subtitle = head
    ? t('paperSettingsSubtitle', { profile: head.profileLabel })
    : t('paperCalibrationHint');

  return (
    <section
      className="mt-4 min-w-0 rounded-2xl border border-border bg-background"
      data-testid="paper-calibration"
      aria-labelledby="paper-settings-title"
    >
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pb-2 pt-4">
        <div className="min-w-0">
          <h3
            id="paper-settings-title"
            className="text-lg font-bold leading-tight text-foreground"
            dir="auto"
          >
            {t('paperSettingsTitle', { name: printerName || t('paperSettingsUnnamed') })}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground" dir="auto">
            {subtitle}
          </p>
        </div>
        {dirty && loaded && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            {t('paperCalibrationNotSaved')}
          </span>
        )}
      </header>

      <div className="grid gap-4 px-4 pb-4 lg:grid-cols-[11fr_9fr]">
        <div className={panelClass} data-testid="paper-feed-cut" data-route={route}>
          <SettingRow icon={<Printer size={20} />} label={t('printerCalibrationPaperWidth')}>
            <div className="relative">
              <select
                aria-label={t('printerCalibrationPaperWidth')}
                value={paperSize}
                disabled={!editable}
                onChange={(event) => onPaperSizeChange(event.target.value as PaperSize)}
                className="h-10 appearance-none rounded-full bg-muted px-4 pe-8 text-sm font-medium text-foreground outline-none focus:ring-2 focus:ring-brand disabled:opacity-60"
                data-testid="paper-width-select"
                dir="ltr"
              >
                <option value="thermal58">58 mm</option>
                <option value="thermal80">80 mm</option>
              </select>
              <ChevronDown
                size={16}
                className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
            </div>
          </SettingRow>

          <div className="my-3 border-t border-border" />

          <div className="flex items-center gap-3 pb-1">
            <span className="text-muted-foreground">
              <Ruler size={20} />
            </span>
            <span className="text-sm font-semibold text-foreground">{t('paperSpacingTitle')}</span>
          </div>
          {controlled && (
            <p
              className="mb-1 ms-8 text-[11px] text-muted-foreground"
              data-testid="paper-feed-cut-controlled"
            >
              {t(route === 'driver' ? 'paperFeedCutDriver' : 'paperFeedCutWebUsb')}
            </p>
          )}
          <div className="space-y-2 ps-1">
            <SettingRow
              icon={<PanelBottom size={18} />}
              label={t('paperBottomMarginLabel')}
              labelFor="paper-calibration-bottomMarginMm"
            >
              <NumericStepper
                id="paper-calibration-bottomMarginMm"
                label={t('paperBottomMarginLabel')}
                value={values.bottomMarginMm}
                min={PAPER_CALIBRATION_SPECS.bottomMarginMm.min}
                max={PAPER_CALIBRATION_SPECS.bottomMarginMm.max}
                step={SPACING_STEP_MM}
                precision={values.bottomMarginMm % 1 ? 1 : 0}
                size="lg"
                disabled={disabled}
                onChange={(bottomMarginMm) => set({ bottomMarginMm })}
              />
            </SettingRow>
            <SettingRow
              icon={<Scissors size={18} />}
              label={t('paperFeedBeforeCutLabel')}
              labelFor="paper-calibration-cutFeedMm"
              note={customFeed ? undefined : t('paperFeedUsesPrinter')}
              highlight={customFeed && !cutOff}
            >
              <NumericStepper
                id="paper-calibration-cutFeedMm"
                label={t('paperFeedBeforeCutLabel')}
                value={values.cutFeedMm}
                min={PAPER_CALIBRATION_SPECS.cutFeedMm.min}
                max={PAPER_CALIBRATION_SPECS.cutFeedMm.max}
                step={SPACING_STEP_MM}
                precision={values.cutFeedMm % 1 ? 1 : 0}
                size="lg"
                disabled={cutOff}
                onChange={(cutFeedMm) => set({ cutFeedMm, cutFeedMode: 'custom' })}
              />
            </SettingRow>
            <SettingRow
              icon={<FileText size={18} />}
              label={t('paperFeedAfterCutLabel')}
              labelFor="paper-calibration-feedAfterCutMm"
            >
              <NumericStepper
                id="paper-calibration-feedAfterCutMm"
                label={t('paperFeedAfterCutLabel')}
                value={values.feedAfterCutMm}
                min={PAPER_CALIBRATION_SPECS.feedAfterCutMm.min}
                max={PAPER_CALIBRATION_SPECS.feedAfterCutMm.max}
                step={SPACING_STEP_MM}
                precision={values.feedAfterCutMm % 1 ? 1 : 0}
                size="lg"
                disabled={cutOff}
                onChange={(feedAfterCutMm) => set({ feedAfterCutMm })}
              />
            </SettingRow>
          </div>

          <div className="my-3 border-t border-border" />

          <SettingRow icon={<Scissors size={20} />} label={t('paperAutoCut')}>
            <button
              type="button"
              role="switch"
              aria-checked={values.autoCut}
              aria-label={t('paperAutoCut')}
              disabled={feedOff}
              onClick={() => set({ autoCut: !values.autoCut })}
              className={`relative h-8 w-14 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                values.autoCut ? 'bg-brand' : 'bg-muted-foreground/30'
              }`}
              data-testid="paper-auto-cut"
            >
              <span
                className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${
                  values.autoCut ? 'start-7' : 'start-1'
                }`}
              />
            </button>
          </SettingRow>

          {shortFeed && (
            <p
              className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
              data-testid="paper-feed-short"
            >
              {t('paperFeedShortWarning', { mm: SHORT_CUT_FEED_MM })}
            </p>
          )}

          <details className="mt-3 rounded-lg border border-border" data-testid="paper-advanced">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2 text-[13px] font-semibold text-foreground hover:bg-muted/40">
              {t('paperAdvancedTitle')}
              <ChevronDown size={14} className="text-muted-foreground" aria-hidden />
            </summary>
            <div className="space-y-2 border-t border-border p-3">
              <p className="text-[11px] text-muted-foreground" dir="auto">
                {head
                  ? t('paperCalibrationHead', {
                      profile: head.profileLabel,
                      dpi: head.dpi,
                      dots: head.headDots,
                      mm: Number((head.headDots / head.dotsPerMm).toFixed(1)),
                    })
                  : t('paperCalibrationHint')}
              </p>
              <div className="grid gap-x-6 sm:grid-cols-2">
                {NUMERIC_TILES.map(([field, labelKey]) => (
                  <SliderTile
                    key={field}
                    id={`paper-calibration-${field}`}
                    label={t(labelKey)}
                    value={values[field]}
                    unit="mm"
                    precision={1}
                    min={PAPER_CALIBRATION_SPECS[field].min}
                    max={PAPER_CALIBRATION_SPECS[field].max}
                    step={PAPER_CALIBRATION_STEP_MM}
                    disabled={disabled}
                    onChange={(value) => set({ [field]: value })}
                  />
                ))}
              </div>

              <AdvancedRow label={t('paperCalibrationAlign')}>
                <Segmented
                  label={t('paperCalibrationAlign')}
                  value={values.align}
                  options={PAPER_CONTENT_ALIGNMENTS.map((align: PaperContentAlign) => ({
                    value: align,
                    label: t(
                      align === 'left'
                        ? 'paperCalibrationAlignLeft'
                        : align === 'right'
                          ? 'paperCalibrationAlignRight'
                          : 'paperCalibrationAlignCenter',
                    ),
                  }))}
                  disabled={disabled}
                  onChange={(align) => set({ align })}
                  testId="paper-align"
                />
              </AdvancedRow>
              <AdvancedRow label={t('paperCalibrationCutFeed')} note={t('paperFeedDefaultHint')}>
                <Segmented
                  label={t('paperCalibrationCutFeed')}
                  value={values.cutFeedMode}
                  options={[
                    { value: 'default', label: t('paperFeedDefault') },
                    { value: 'custom', label: t('paperFeedCustom') },
                  ]}
                  disabled={cutOff}
                  onChange={(cutFeedMode) => set({ cutFeedMode })}
                  testId="paper-cut-feed-mode"
                />
              </AdvancedRow>
              <AdvancedRow
                label={t('paperCutMode')}
                note={values.cutMode === 'profile' ? t('paperCutProfileNote') : undefined}
              >
                <Segmented
                  label={t('paperCutMode')}
                  value={shownCut}
                  options={[
                    { value: 'full', label: t('paperCutFull') },
                    { value: 'partial', label: t('paperCutPartial') },
                  ]}
                  disabled={cutOff}
                  onChange={(cutMode) => set({ cutMode })}
                  testId="paper-cut-mode"
                />
              </AdvancedRow>

              {maxColumns !== null && columns > maxColumns && (
                <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  {t('paperCalibrationColumnsTooWide', { columns, max: maxColumns })}
                </p>
              )}
              {layout?.clipped && (
                <p className="rounded-md bg-red-50 px-3 py-2 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-200">
                  {t('paperCalibrationClipped')}
                </p>
              )}

              {head && layout && <PaperPreview head={head} layout={layout} />}

              <div className="flex flex-wrap gap-1.5">
                <ActionButton
                  icon={<ChevronLeft size={14} />}
                  label={t('paperCalibrationShiftLeft')}
                  disabled={disabled || values.offsetMm <= PAPER_CALIBRATION_SPECS.offsetMm.min}
                  onClick={() => nudge(-PAPER_CALIBRATION_STEP_MM)}
                />
                <ActionButton
                  icon={<ChevronRight size={14} />}
                  label={t('paperCalibrationShiftRight')}
                  disabled={disabled || values.offsetMm >= PAPER_CALIBRATION_SPECS.offsetMm.max}
                  onClick={() => nudge(PAPER_CALIBRATION_STEP_MM)}
                />
                <ActionButton
                  icon={<AlignCenter size={14} />}
                  label={t('paperCalibrationAutoCenter')}
                  disabled={disabled}
                  onClick={autoCenter}
                />
                <ActionButton
                  icon={<RotateCcw size={14} />}
                  label={t('paperCalibrationReset')}
                  disabled={disabled}
                  onClick={() => setValues(DEFAULT_PRINTER_PAPER_CALIBRATION)}
                />
                <ActionButton
                  icon={<Eye size={14} />}
                  label={t('paperCalibrationPreview')}
                  disabled={!head || !layout}
                  onClick={() => setPreviewOpen(true)}
                />
              </div>
              <p className="text-[11px] text-muted-foreground">{t('paperCalibrationTestHint')}</p>
            </div>
          </details>
        </div>

        <div className={`${panelClass} flex flex-col`} data-testid="paper-ticket-panel">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-semibold text-foreground">{t('paperPreviewTitle')}</span>
            <div className="relative">
              <select
                aria-label={t('paperPreviewItemsLabel')}
                value={itemCount}
                onChange={(event) => setItemCount(Number(event.target.value))}
                className="h-9 appearance-none rounded-lg border border-border bg-background px-3 pe-8 text-sm text-foreground outline-none focus:ring-2 focus:ring-brand"
                data-testid="paper-preview-count"
              >
                {PREVIEW_ITEM_COUNTS.map((count) => (
                  <option key={count} value={count}>
                    {t('paperPreviewItemCount', { count })}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={14}
                className="pointer-events-none absolute end-2.5 top-1/2 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
            </div>
          </div>
          <OrderTicketPreview
            paperMm={paperMm}
            values={values}
            cut={shownCut}
            itemCount={itemCount}
            stationName={printerName}
          />
        </div>
      </div>

      <div
        className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-b-2xl border-t border-border bg-background/95 px-4 py-3 backdrop-blur"
        data-testid="paper-settings-footer"
      >
        <p className="flex min-w-0 max-w-md items-start gap-2 text-xs text-muted-foreground">
          <Info size={16} className="mt-0.5 shrink-0" aria-hidden />
          <span>{t('paperSettingsHint')}</span>
        </p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={resetRecommended}
            disabled={disabled || busy !== null}
            className="h-11 rounded-xl border border-border bg-card px-5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
            data-testid="paper-reset-recommended"
          >
            {t('paperResetRecommended')}
          </button>
          <button
            type="button"
            onClick={() => void testPrint()}
            disabled={disabled || busy !== null}
            className="inline-flex h-11 items-center gap-2 rounded-xl border border-border bg-card px-5 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
            data-testid="paper-test-print"
          >
            {busy === 'test' ? (
              <Loader2 size={16} className="animate-spin" />
            ) : (
              <Printer size={16} />
            )}
            {busy === 'test' ? t('paperCalibrationPrinting') : t('paperTestPrint')}
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={disabled || busy !== null || !dirty}
            className="inline-flex h-11 min-w-28 items-center justify-center gap-2 rounded-xl bg-brand px-6 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50"
            data-testid="paper-calibration-save"
          >
            {busy === 'save' ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
            {busy === 'save' ? t('saving') : t('paperSave')}
          </button>
        </div>
      </div>

      {head && layout && (
        <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-md">
            <DialogHeader>
              <DialogTitle>{t('paperCalibrationPreviewTitle')}</DialogTitle>
              <DialogDescription>{t('paperCalibrationPreviewHint')}</DialogDescription>
            </DialogHeader>
            <CalibrationTestPreview head={head} layout={layout} values={values} />
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}

function SettingRow({
  icon,
  label,
  labelFor,
  note,
  highlight = false,
  children,
}: {
  icon: ReactNode;
  label: string;
  labelFor?: string;
  note?: string;
  highlight?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      className={`flex min-h-12 items-center justify-between gap-3 ${highlight ? '[&_input]:bg-brand/10' : ''}`}
    >
      <span className="flex min-w-0 items-center gap-3">
        <span className="shrink-0 text-muted-foreground">{icon}</span>
        <span className="min-w-0">
          <label htmlFor={labelFor} className="block text-sm text-foreground">
            {label}
          </label>
          {note && <span className="block text-[11px] text-muted-foreground">{note}</span>}
        </span>
      </span>
      {children}
    </div>
  );
}

function AdvancedRow({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 py-0.5">
      <span className="min-w-0">
        <span className="block text-[13px] text-foreground">{label}</span>
        {note && <span className="block text-[11px] text-muted-foreground">{note}</span>}
      </span>
      {children}
    </div>
  );
}

function ActionButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
    >
      {icon}
      {label}
    </button>
  );
}

function pct(mm: number, paperMm: number): string {
  return `${(mm / paperMm) * 100}%`;
}

/** Paper edges, the head's printable area, the content box, and the paper's centre line. */
function PaperPreview({ head, layout }: { head: PrinterHeadInfo; layout: PaperLayout }) {
  const t = useTranslations('settings');
  const g = paperPreviewGeometry(head, layout);
  return (
    <div className="rounded-md bg-muted/50 px-3 py-2" data-testid="paper-calibration-preview">
      <div className="mx-auto max-w-full" style={{ width: `${g.paperMm * 3}px` }} dir="ltr">
        <div className="relative h-14 border border-border bg-white shadow-sm">
          <div
            className="absolute inset-y-0 left-0 bg-red-100/80"
            style={{ width: pct(g.headLeftMm, g.paperMm) }}
            title={t('paperCalibrationUnprintable')}
          />
          <div
            className="absolute inset-y-0 right-0 bg-red-100/80"
            style={{
              width: pct(g.paperMm - g.headLeftMm - g.headMm, g.paperMm),
            }}
            title={t('paperCalibrationUnprintable')}
          />
          <div
            className="absolute inset-y-1 border border-dashed border-neutral-400"
            style={{
              left: pct(g.headLeftMm, g.paperMm),
              width: pct(g.headMm, g.paperMm),
            }}
          />
          <div
            className="absolute inset-y-3 rounded-sm bg-brand/20 ring-1 ring-brand transition-all"
            style={{
              left: pct(g.contentLeftMm, g.paperMm),
              width: pct(g.contentMm, g.paperMm),
            }}
            data-testid="paper-calibration-content"
          >
            <div className="absolute inset-y-0 left-1/2 w-px bg-brand" />
          </div>
          <div className="absolute inset-y-0 left-1/2 border-l border-dashed border-neutral-700" />
        </div>
        <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
          <span>0</span>
          <span>{t('paperCalibrationPaperCenter')}</span>
          <span>{g.paperMm} mm</span>
        </div>
      </div>
      <div className="mt-2 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span>
          {t('paperCalibrationPrintArea', {
            mm: Number(g.contentMm.toFixed(1)),
          })}
        </span>
        <span>
          {t('paperCalibrationBlankSides', {
            left: Number((layout.leftDots / head.dotsPerMm).toFixed(1)),
            right: Number((layout.rightDots / head.dotsPerMm).toFixed(1)),
          })}
        </span>
      </div>
    </div>
  );
}

/** On-screen version of the calibration test page, drawn at true millimetre scale. */
function CalibrationTestPreview({
  head,
  layout,
  values,
}: {
  head: PrinterHeadInfo;
  layout: PaperLayout;
  values: PrinterPaperCalibration;
}) {
  const g = paperPreviewGeometry(head, layout);
  const contentMm = g.contentMm;
  const ticks = Array.from({ length: Math.floor(contentMm) + 1 }, (_, i) => i);
  return (
    <div
      className="overflow-x-auto rounded-lg bg-muted/50 p-3"
      data-testid="calibration-test-preview"
    >
      <div
        className="relative mx-auto border border-border bg-white text-neutral-900 shadow-sm"
        style={{
          width: `${g.paperMm}mm`,
          paddingTop: `${values.topMarginMm + 2}mm`,
          paddingBottom: `${values.bottomMarginMm + 2}mm`,
        }}
        dir="ltr"
      >
        <div className="absolute inset-y-0 left-1/2 border-l border-dashed border-red-400/70" />
        <div
          style={{
            marginLeft: `${g.contentLeftMm}mm`,
            width: `${contentMm}mm`,
          }}
        >
          <div className="text-center text-[13px] font-bold">FLOCAFE CALIBRATION</div>
          <div className="text-center text-[11px]">
            {g.paperMm} mm / {head.dpi} DPI
          </div>
          <div className="relative mt-2 border-2 border-neutral-900 px-1 pb-2 pt-1">
            <div className="absolute inset-y-0 left-1/2 border-l border-dashed border-neutral-600" />
            <div className="flex justify-between text-[9px]">
              <span>LEFT</span>
              <span>CENTER</span>
              <span>RIGHT</span>
            </div>
            <svg viewBox={`0 0 ${contentMm} 8`} className="mt-1 block w-full" aria-hidden>
              <line x1={0} y1={6} x2={contentMm} y2={6} stroke="currentColor" strokeWidth={0.3} />
              {ticks.map((i) => (
                <line
                  key={i}
                  x1={i}
                  x2={i}
                  y1={6 - (i % 10 === 0 ? 4 : i % 5 === 0 ? 2.8 : 1.6)}
                  y2={6}
                  stroke="currentColor"
                  strokeWidth={0.25}
                />
              ))}
            </svg>
            <div className="relative h-3 text-[8px]">
              {ticks
                .filter((i) => i % 10 === 0)
                .map((i) => (
                  <span
                    key={i}
                    className="absolute -translate-x-1/2"
                    style={{ left: `${(i / contentMm) * 100}%` }}
                  >
                    {i}
                  </span>
                ))}
            </div>
            <div className="mt-2 text-center text-[11px]">Horizontal alignment test</div>
            <div className="text-center text-[11px]">ทดสอบตัวอักษรภาษาไทย</div>
            <div className="text-center font-mono text-[10px]">12345678901234567890</div>
            <div className="mt-2 flex h-8 justify-between">
              <span className="w-[2.5mm] bg-neutral-900" />
              <span className="w-[2.5mm] bg-neutral-900" />
              <span className="w-[2.5mm] bg-neutral-900" />
            </div>
          </div>
          <div className="mt-2 space-y-0.5 font-mono text-[9px]">
            <div>{head.profileLabel}</div>
            <div>
              L {values.leftMarginMm} / R {values.rightMarginMm} / T {values.topMarginMm} / B{' '}
              {values.bottomMarginMm} mm
            </div>
            <div>
              Offset {values.offsetMm} mm · {values.align} · Feed{' '}
              {values.cutFeedMode === 'custom' ? `${values.cutFeedMm} mm` : 'default'} ·{' '}
              {values.autoCut ? `Cut ${values.cutMode}` : 'No cut'}
            </div>
          </div>
        </div>
        <div
          className="mt-3 border-t border-dashed border-neutral-500 pt-0.5 text-center text-[9px]"
          style={{
            marginTop: `${(values.cutFeedMode === 'custom' ? values.cutFeedMm : 0) + 3}mm`,
          }}
        >
          CUT LINE
        </div>
      </div>
    </div>
  );
}

function Segmented<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
  testId,
}: {
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  disabled: boolean;
  onChange: (value: T) => void;
  testId: string;
}) {
  return (
    <div
      className="flex gap-0.5 rounded-md bg-muted/60 p-0.5"
      role="radiogroup"
      aria-label={label}
      data-testid={testId}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={`h-7 rounded px-2.5 text-xs font-medium disabled:opacity-50 ${
            value === option.value
              ? 'bg-card text-foreground shadow-sm'
              : 'text-muted-foreground hover:bg-muted'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

const TICKET_PX_PER_MM = 3.6;
const DEFAULT_FEED_PREVIEW_MM = 4;
const SAMPLE_QUANTITIES = [1, 2, 1, 1, 3];

/**
 * A kitchen order ticket at the chosen paper width, drawn at 3.6 px per mm: the bottom margin,
 * the feed before the cut with its size marked, the cut as a dashed line, and the feed after it.
 */
function OrderTicketPreview({
  paperMm,
  values,
  cut,
  itemCount,
  stationName,
}: {
  paperMm: number;
  values: PrinterPaperCalibration;
  cut: 'full' | 'partial';
  itemCount: number;
  stationName: string;
}) {
  const t = useTranslations('settings');
  const scrollRef = useRef<HTMLDivElement>(null);
  const [printedAt] = useState(() => new Date());
  const px = (mm: number) => `${mm * TICKET_PX_PER_MM}px`;
  const custom = values.cutFeedMode === 'custom';
  const feedMm = custom ? values.cutFeedMm : DEFAULT_FEED_PREVIEW_MM;
  const sampleNames = t('paperPreviewItems').split('|');
  const items = Array.from({ length: itemCount }, (_, i) => ({
    qty: SAMPLE_QUANTITIES[i % SAMPLE_QUANTITIES.length],
    name: sampleNames[i % sampleNames.length],
  }));
  const time = printedAt.toLocaleTimeString('en-GB', { hour12: false });
  const feedLabel = !values.autoCut
    ? t('paperPreviewNoCut')
    : custom
      ? t('paperPreviewFeedBefore', { mm: values.cutFeedMm })
      : t('paperPreviewFeedDefault');

  useEffect(() => {
    const node = scrollRef.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [itemCount, values]);

  return (
    <div className="mt-3 flex flex-1 flex-col items-center rounded-lg bg-muted/60 px-2 py-4 dark:bg-muted/30">
      <div
        ref={scrollRef}
        className="max-h-[440px] w-full overflow-auto"
        data-testid="paper-feed-cut-preview"
      >
        <div
          className="mx-auto text-neutral-900"
          style={{ width: px(paperMm) }}
          dir="ltr"
          aria-hidden
        >
          <div
            className="rounded-t-md bg-white shadow-[0_6px_20px_rgba(0,0,0,0.12)]"
            data-testid="paper-ticket"
            data-paper-mm={paperMm}
          >
            <div className="px-[6%] pb-2 pt-4">
              <div className="text-center text-2xl font-bold leading-tight" dir="auto">
                {t('paperPreviewTable')}
              </div>
              <div className="mt-1 text-center text-[11px] text-neutral-600" dir="auto">
                {t('paperPreviewStation', { name: stationName || '—' })}
                <span className="mx-1.5 text-neutral-300">|</span>
                {t('paperPreviewTime', { time })}
              </div>
              <div className="my-2 border-t border-dashed border-neutral-500" />
              <div className="space-y-1" data-testid="paper-ticket-items">
                {items.map((item, index) => (
                  <div key={index} className="text-lg font-semibold leading-snug" dir="auto">
                    {item.qty}x {item.name}
                  </div>
                ))}
              </div>
              <div className="mt-2 border-t border-dashed border-neutral-500" />
            </div>
            <div
              className="bg-sky-100/70"
              style={{ height: px(values.bottomMarginMm) }}
              data-testid="paper-feed-cut-preview-bottom"
              data-mm={values.bottomMarginMm}
            />
            <div
              className={`relative ${
                custom ? '' : 'bg-[repeating-linear-gradient(45deg,#f5f5f5_0_3px,#e5e5e5_3px_6px)]'
              }`}
              style={{ height: px(feedMm) }}
              data-testid="paper-feed-cut-preview-before"
              data-mode={values.cutFeedMode}
              data-mm={custom ? values.cutFeedMm : undefined}
            >
              {custom && values.autoCut && values.cutFeedMm > 0 && (
                <span className="absolute inset-y-0 end-2 flex w-2 flex-col items-center">
                  <span className="h-px w-2 bg-emerald-600" />
                  <span className="w-px flex-1 bg-emerald-600" />
                  <span className="h-px w-2 bg-emerald-600" />
                </span>
              )}
            </div>
          </div>
          <div
            className="flex items-center gap-1"
            data-testid="paper-feed-cut-preview-cut"
            data-cut={values.autoCut ? cut : 'off'}
          >
            {values.autoCut ? (
              <>
                <Scissors size={12} className="shrink-0 text-red-500" />
                <span
                  className={`h-0 flex-1 border-t-2 border-dashed ${
                    cut === 'partial' ? 'border-red-300' : 'border-red-500'
                  }`}
                />
              </>
            ) : (
              <span className="h-0 flex-1 border-t border-dotted border-neutral-400" />
            )}
          </div>
          <div
            className="bg-white/60 dark:bg-white/40"
            style={{ height: px(values.autoCut ? values.feedAfterCutMm : 0) }}
            data-testid="paper-feed-cut-preview-after"
            data-mm={values.autoCut ? values.feedAfterCutMm : 0}
          />
        </div>
      </div>
      <ArrowUpDown size={22} className="mt-3 text-emerald-600" aria-hidden />
      <span
        className="mt-2 rounded-full bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
        data-testid="paper-feed-label"
      >
        {feedLabel}
      </span>
    </div>
  );
}

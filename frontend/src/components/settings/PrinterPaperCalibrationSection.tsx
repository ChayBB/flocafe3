'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  AlignCenter,
  ChevronLeft,
  ChevronRight,
  Eye,
  Printer,
  RotateCcw,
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
  connectionType: string;
  columns: number;
  /** The store-wide bill offset this printer uses until it has its own calibration. */
  legacyOffsetMm: number;
  editable: boolean;
  /** Bills sent through the browser dialog leave feed and cut to the printer driver. */
  printMethod?: 'escpos' | 'browser';
};

const NUMERIC_TILES = [
  ['leftMarginMm', 'paperCalibrationLeftMargin'],
  ['rightMarginMm', 'paperCalibrationRightMargin'],
  ['topMarginMm', 'paperCalibrationTopMargin'],
  ['offsetMm', 'paperCalibrationOffset'],
] as const;

/** Feeds shorter than this before a cut risk cutting into the last lines or the payment QR. */
const SHORT_CUT_FEED_MM = 10;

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

export function PrinterPaperCalibrationSection({
  printerId,
  connectionType,
  columns,
  legacyOffsetMm,
  editable,
  printMethod,
}: Props) {
  const t = useTranslations('settings');
  const [head, setHead] = useState<PrinterHeadInfo | null>(null);
  const [values, setValues] = useState<PrinterPaperCalibration>(DEFAULT_PRINTER_PAPER_CALIBRATION);
  const [saved, setSaved] = useState<PrinterPaperCalibration | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState<'save' | 'test' | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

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
  const dirty = saved !== null && JSON.stringify(values) !== JSON.stringify(saved);
  const maxColumns = layout ? maxColumnsForDots(layout.contentDots) : null;
  const disabled = !editable || !printerId || !loaded;

  if (!printerId) {
    return (
      <p className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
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

  const errorText = (err: unknown, fallback: string) => {
    const apiError = axios.isAxiosError(err) ? err.response?.data?.error : null;
    return typeof apiError === 'string' && apiError ? `${fallback}: ${apiError}` : fallback;
  };

  const save = async () => {
    setBusy('save');
    try {
      const path = `/printer-calibration/${encodeURIComponent(printerId)}`;
      if (isDefaultPaperCalibration(values) && legacyOffsetMm === 0) {
        await api.delete(path);
        setSaved(normalizePrinterPaperCalibration(DEFAULT_PRINTER_PAPER_CALIBRATION));
      } else {
        const res = await api.put(path, values);
        setSaved(normalizePrinterPaperCalibration(res.data?.calibration ?? values));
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

  return (
    <div
      className="space-y-2 rounded-md border border-border p-2.5"
      data-testid="paper-calibration"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <span className="flex flex-col">
          <span className="text-[13px] font-semibold text-foreground">
            {t('paperCalibrationTitle')}
          </span>
          <span className="text-[11px] text-muted-foreground" dir="auto">
            {head
              ? t('paperCalibrationHead', {
                  profile: head.profileLabel,
                  dpi: head.dpi,
                  dots: head.headDots,
                  mm: Number((head.headDots / head.dotsPerMm).toFixed(1)),
                })
              : t('paperCalibrationHint')}
          </span>
        </span>
        {dirty && loaded && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            {t('paperCalibrationNotSaved')}
          </span>
        )}
      </div>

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

      <div className="flex min-h-9 flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-foreground">{t('paperCalibrationAlign')}</span>
        <div
          className="flex gap-0.5 rounded-md bg-muted/60 p-0.5"
          role="radiogroup"
          aria-label={t('paperCalibrationAlign')}
        >
          {PAPER_CONTENT_ALIGNMENTS.map((align: PaperContentAlign) => (
            <button
              key={align}
              type="button"
              role="radio"
              aria-checked={values.align === align}
              disabled={disabled}
              onClick={() => set({ align })}
              className={`h-7 rounded px-2.5 text-xs font-medium ${
                values.align === align
                  ? 'bg-card text-foreground shadow-sm'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {t(
                align === 'left'
                  ? 'paperCalibrationAlignLeft'
                  : align === 'right'
                    ? 'paperCalibrationAlignRight'
                    : 'paperCalibrationAlignCenter',
              )}
            </button>
          ))}
        </div>
      </div>

      <PaperFeedCutGroup
        values={values}
        head={head}
        disabled={disabled}
        route={
          connectionType === 'webusb' ? 'webusb' : printMethod === 'browser' ? 'driver' : 'escpos'
        }
        set={set}
      />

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
        <ActionButton
          icon={<Printer size={14} />}
          label={busy === 'test' ? t('paperCalibrationPrinting') : t('paperCalibrationTestPrint')}
          disabled={disabled || busy !== null}
          onClick={() => void testPrint()}
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={disabled || busy !== null || !dirty}
          className="flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
          data-testid="paper-calibration-save"
        >
          <Save size={14} />
          {busy === 'save' ? t('saving') : t('paperCalibrationSave')}
        </button>
      </div>
      <p className="text-[11px] text-muted-foreground">{t('paperCalibrationTestHint')}</p>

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

type FeedCutRoute = 'escpos' | 'driver' | 'webusb';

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

/**
 * Bottom margin, the feed before and after the cut, and the cut itself. Only direct ESC/POS
 * printing can apply them; the browser dialog and WebUSB leave feed and cut to the printer.
 */
function PaperFeedCutGroup({
  values,
  head,
  disabled,
  route,
  set,
}: {
  values: PrinterPaperCalibration;
  head: PrinterHeadInfo | null;
  disabled: boolean;
  route: FeedCutRoute;
  set: (patch: Partial<PrinterPaperCalibration>) => void;
}) {
  const t = useTranslations('settings');
  const controlled = route !== 'escpos';
  const off = disabled || controlled;
  const profileCut = head?.cutMode ?? 'full';
  const shownCut: Exclude<PaperCutMode, 'profile'> =
    values.cutMode === 'profile' ? profileCut : values.cutMode;
  const custom = values.cutFeedMode === 'custom';
  const shortFeed =
    !controlled &&
    custom &&
    values.autoCut &&
    values.bottomMarginMm + values.cutFeedMm < SHORT_CUT_FEED_MM;
  const step = PAPER_CALIBRATION_STEP_MM;
  return (
    <section
      className="space-y-0.5 rounded-md bg-muted/30 px-2.5 py-2"
      aria-label={t('paperFeedCutTitle')}
      data-testid="paper-feed-cut"
      data-route={route}
    >
      <span className="block text-[13px] font-semibold text-foreground">
        {t('paperFeedCutTitle')}
      </span>
      {controlled && (
        <p className="text-[11px] text-muted-foreground" data-testid="paper-feed-cut-controlled">
          {t(route === 'driver' ? 'paperFeedCutDriver' : 'paperFeedCutWebUsb')}
        </p>
      )}
      <div className="grid gap-x-6 sm:grid-cols-[minmax(0,1fr)_auto]">
        <div>
          <SliderTile
            id="paper-calibration-bottomMarginMm"
            label={t('paperCalibrationBottomMargin')}
            value={values.bottomMarginMm}
            unit="mm"
            precision={1}
            min={PAPER_CALIBRATION_SPECS.bottomMarginMm.min}
            max={PAPER_CALIBRATION_SPECS.bottomMarginMm.max}
            step={step}
            disabled={disabled}
            onChange={(value) => set({ bottomMarginMm: value })}
          />
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 py-0.5">
            <span className="text-[13px] text-foreground">{t('paperCalibrationCutFeed')}</span>
            <Segmented
              label={t('paperCalibrationCutFeed')}
              value={values.cutFeedMode}
              options={[
                { value: 'default', label: t('paperFeedDefault') },
                { value: 'custom', label: t('paperFeedCustom') },
              ]}
              disabled={off}
              onChange={(cutFeedMode) => set({ cutFeedMode })}
              testId="paper-cut-feed-mode"
            />
          </div>
          {custom ? (
            <SliderTile
              id="paper-calibration-cutFeedMm"
              label={t('paperFeedCustomAmount')}
              value={values.cutFeedMm}
              unit="mm"
              precision={1}
              note={values.cutFeedMm === 0 ? t('paperFeedNone') : undefined}
              min={PAPER_CALIBRATION_SPECS.cutFeedMm.min}
              max={PAPER_CALIBRATION_SPECS.cutFeedMm.max}
              step={step}
              disabled={off}
              onChange={(value) => set({ cutFeedMm: value })}
            />
          ) : (
            <p className="pb-1 text-[11px] text-muted-foreground">{t('paperFeedDefaultHint')}</p>
          )}
          <SliderTile
            id="paper-calibration-feedAfterCutMm"
            label={t('paperFeedAfterCut')}
            value={values.feedAfterCutMm}
            unit="mm"
            precision={1}
            min={PAPER_CALIBRATION_SPECS.feedAfterCutMm.min}
            max={PAPER_CALIBRATION_SPECS.feedAfterCutMm.max}
            step={step}
            disabled={off || !values.autoCut}
            onChange={(value) => set({ feedAfterCutMm: value })}
          />
          <label className="flex min-h-9 items-center justify-between gap-3 py-0.5">
            <span className="text-[13px] text-foreground">{t('paperAutoCut')}</span>
            <input
              type="checkbox"
              className="h-4 w-4 accent-brand"
              checked={values.autoCut}
              disabled={off}
              onChange={(event) => set({ autoCut: event.target.checked })}
              data-testid="paper-auto-cut"
            />
          </label>
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-2 py-0.5">
            <span className="min-w-0">
              <span className="block text-[13px] text-foreground">{t('paperCutMode')}</span>
              {values.cutMode === 'profile' && (
                <span className="block text-[11px] text-muted-foreground">
                  {t('paperCutProfileNote')}
                </span>
              )}
            </span>
            <Segmented
              label={t('paperCutMode')}
              value={shownCut}
              options={[
                { value: 'full', label: t('paperCutFull') },
                { value: 'partial', label: t('paperCutPartial') },
              ]}
              disabled={off || !values.autoCut}
              onChange={(cutMode) => set({ cutMode })}
              testId="paper-cut-mode"
            />
          </div>
        </div>
        <FeedCutPreview values={values} cut={shownCut} />
      </div>
      {shortFeed && (
        <p
          className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          data-testid="paper-feed-short"
        >
          {t('paperFeedShortWarning', { mm: SHORT_CUT_FEED_MM })}
        </p>
      )}
    </section>
  );
}

const PREVIEW_PX_PER_MM = 3;

/** End of one receipt and the start of the next, at 3 px per mm, with the cut as a dashed line. */
function FeedCutPreview({
  values,
  cut,
}: {
  values: PrinterPaperCalibration;
  cut: 'full' | 'partial';
}) {
  const t = useTranslations('settings');
  const px = (mm: number) => `${mm * PREVIEW_PX_PER_MM}px`;
  const custom = values.cutFeedMode === 'custom';
  return (
    <div
      className="mx-auto mt-1 w-36 self-start rounded-md bg-muted/50 p-2 sm:mt-0"
      data-testid="paper-feed-cut-preview"
      aria-hidden
    >
      <div className="border-x border-border bg-white text-[9px] leading-none text-neutral-500">
        <div className="space-y-1 px-2 pt-2">
          <div className="h-1 w-3/4 rounded bg-neutral-300" />
          <div className="h-1 w-1/2 rounded bg-neutral-300" />
          <div className="mx-auto h-5 w-5 bg-neutral-800" title="QR" />
        </div>
        <div
          className="mt-1 bg-sky-100/80"
          style={{ height: px(values.bottomMarginMm) }}
          data-testid="paper-feed-cut-preview-bottom"
          data-mm={values.bottomMarginMm}
        />
        <div
          className={
            custom
              ? 'bg-amber-100/80'
              : 'bg-[repeating-linear-gradient(45deg,#f5f5f5_0_3px,#e5e5e5_3px_6px)]'
          }
          style={{ height: custom ? px(values.cutFeedMm) : px(4) }}
          data-testid="paper-feed-cut-preview-before"
          data-mode={values.cutFeedMode}
          data-mm={custom ? values.cutFeedMm : undefined}
        />
        <div
          className="relative flex items-center gap-1 px-1"
          data-testid="paper-feed-cut-preview-cut"
          data-cut={values.autoCut ? cut : 'off'}
        >
          {values.autoCut ? (
            <>
              <Scissors size={10} className="shrink-0 text-red-500" />
              <span
                className={`h-0 flex-1 border-t-2 border-dashed ${
                  cut === 'partial' ? 'border-red-300' : 'border-red-500'
                }`}
              />
              <span className="text-red-600">
                {cut === 'partial' ? t('paperCutPartial') : t('paperCutFull')}
              </span>
            </>
          ) : (
            <>
              <span className="h-0 flex-1 border-t border-dotted border-neutral-400" />
              <span>{t('paperCutOff')}</span>
            </>
          )}
        </div>
        <div
          className="bg-emerald-100/80"
          style={{ height: px(values.autoCut ? values.feedAfterCutMm : 0) }}
          data-testid="paper-feed-cut-preview-after"
          data-mm={values.autoCut ? values.feedAfterCutMm : 0}
        />
        <div className="px-2 pb-2 pt-1" style={{ paddingTop: px(values.topMarginMm) }}>
          <div className="h-1 w-2/3 rounded bg-neutral-200" />
        </div>
      </div>
      <div className="mt-1 space-y-0.5 text-[10px] text-muted-foreground">
        <div>
          {t('paperFeedPreviewBefore', {
            bottom: values.bottomMarginMm,
            feed: custom ? `${values.cutFeedMm} mm` : t('paperFeedDefault'),
          })}
        </div>
      </div>
    </div>
  );
}

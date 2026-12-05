'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ChevronDown,
  Copy,
  Download,
  Printer,
  RotateCcw,
  Ruler,
  Save,
  Undo2,
  Upload,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { NumericStepper } from '@/components/settings/NumericStepper';
import {
  applyKotLayoutPreset,
  detectKotLayoutPreset,
  KOT_FONT_RANGES,
  KOT_LAYOUT_PRESETS,
  KOT_NOTE_INDENT_RANGE,
  KOT_SPACING_RANGE,
  kotLayoutExport,
  kotLayoutPreset,
  kotLayoutWarnings,
  parseKotLayoutImport,
  type KotItemOptions,
  type KotLayoutConfig,
  type KotLayoutWarning,
  type KotTypography,
  type KotVisibility,
} from '@shared/print/kot-layout';
import { KOT_LAYOUT_SAMPLES, type KotLayoutSample } from '@shared/print/kot-layout-samples';
import { paintRasterRequest, type RasterCanvas } from '@shared/print/raster-canvas';
import type { RasterRenderRequest } from '@shared/print/raster';

type PreviewUnit =
  | { kind: 'raster'; request: RasterRenderRequest }
  | { kind: 'text'; text: string; bold: boolean; doubleHeight: boolean; center: boolean }
  | { kind: 'feed'; dots: number }
  | { kind: 'cut' };

interface PreviewResponse {
  units: PreviewUnit[];
  columns: number;
  raster: boolean;
  head: {
    headDots: number;
    dotsPerMm: number;
    leftDots: number;
    rightDots: number;
    contentDots: number;
  };
}

type SectionId = 'presets' | 'typography' | 'layout' | 'visibility' | 'buzzer' | 'paper';

const TOGGLEABLE: readonly (keyof KotVisibility)[] = [
  'table',
  'station',
  'orderTime',
  'printTime',
  'staff',
  'orderNumber',
  'orderType',
  'customer',
  'round',
  'reprint',
];

const sameLayout = (a: KotLayoutConfig | null, b: KotLayoutConfig | null) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Paints the preview units onto a white paper strip the width of the print head. */
function paintPreview(canvas: HTMLCanvasElement, preview: PreviewResponse): number {
  const { head } = preview;
  const width = Math.max(1, head.headDots);
  const pieces: { height: number; draw: (ctx: CanvasRenderingContext2D, y: number) => void }[] = [];
  const cellDots = head.contentDots / Math.max(1, preview.columns);
  for (const unit of preview.units) {
    if (unit.kind === 'feed') {
      pieces.push({ height: unit.dots, draw: () => undefined });
    } else if (unit.kind === 'cut') {
      pieces.push({
        height: 24,
        draw: (ctx, y) => {
          ctx.save();
          ctx.strokeStyle = '#f97316';
          ctx.setLineDash([8, 6]);
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(0, y + 12);
          ctx.lineTo(width, y + 12);
          ctx.stroke();
          ctx.restore();
        },
      });
    } else if (unit.kind === 'text') {
      const height = unit.doubleHeight ? 64 : 32;
      pieces.push({
        height,
        draw: (ctx, y) => {
          ctx.save();
          ctx.fillStyle = '#000';
          ctx.font = `${unit.bold ? 700 : 400} 24px ui-monospace, monospace`;
          ctx.textBaseline = 'top';
          const x = unit.center ? head.leftDots + head.contentDots / 2 : head.leftDots;
          ctx.textAlign = unit.center ? 'center' : 'left';
          ctx.translate(x, y + 4);
          ctx.scale(cellDots / (ctx.measureText('0').width || 14.4), unit.doubleHeight ? 2 : 1);
          ctx.fillText(unit.text, 0, 0);
          ctx.restore();
        },
      });
    } else {
      const result = paintRasterRequest(
        unit.request,
        () => document.createElement('canvas') as unknown as RasterCanvas,
      );
      if (!result.ok) continue;
      for (const band of result.unit.bands) {
        pieces.push({
          height: band.heightDots,
          draw: (ctx, y) => {
            const image = ctx.createImageData(band.widthDots, band.heightDots);
            for (let i = 0; i < band.pixels.length; i += 1) {
              const value = band.pixels[i] ? 0 : 255;
              image.data[i * 4] = value;
              image.data[i * 4 + 1] = value;
              image.data[i * 4 + 2] = value;
              image.data[i * 4 + 3] = 255;
            }
            ctx.putImageData(image, head.leftDots, y);
          },
        });
      }
    }
  }
  const height = Math.max(1, pieces.reduce((sum, piece) => sum + piece.height, 0) + 16);
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return height;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgba(249, 115, 22, 0.08)';
  ctx.fillRect(0, 0, head.leftDots, height);
  ctx.fillRect(width - head.rightDots, 0, head.rightDots, height);
  let y = 8;
  for (const piece of pieces) {
    piece.draw(ctx, y);
    y += piece.height;
  }
  return height;
}

/** Paper a preview would use, in millimetres, painted off screen. */
function previewLengthMm(preview: PreviewResponse): number {
  const height = paintPreview(document.createElement('canvas'), preview);
  return Math.round(height / preview.head.dotsPerMm);
}

export function KotTicketSettings({
  printerId,
  printerName,
  editable,
  otherPrinters,
  layoutUnsupported,
  ticketMode,
  buzzer,
  paper,
}: {
  printerId: string | null;
  printerName: string;
  editable: boolean;
  /** Other saved KOT printers whose layout can be copied. */
  otherPrinters: readonly { id: string; name: string }[];
  /** Kitchen tickets for this printer go through the browser or WebUSB, which keep the built-in ticket. */
  layoutUnsupported: boolean;
  /** The existing combined / one-per-item ticket choice. */
  ticketMode: ReactNode;
  /** The existing buzzer settings. */
  buzzer: ReactNode;
  /** The existing paper, margin, and cutter settings. */
  paper: ReactNode;
}) {
  const t = useTranslations('settings');
  const [open, setOpen] = useState<Set<SectionId>>(() => new Set(['presets']));
  const [saved, setSaved] = useState<KotLayoutConfig | null>(null);
  const [draft, setDraft] = useState<KotLayoutConfig | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [sample, setSample] = useState<KotLayoutSample>('basic');
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [paperMm, setPaperMm] = useState<number | null>(null);
  const [busy, setBusy] = useState<'save' | 'test' | 'compare' | null>(null);
  const [comparison, setComparison] = useState<{
    key: string;
    rows: { preset: string; mm: number }[];
  } | null>(null);
  const [copySource, setCopySource] = useState('');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const importRef = useRef<HTMLInputElement | null>(null);
  const comparisonKey = `${sample}:${JSON.stringify(draft)}`;
  const [mode, setMode] = useState<'general' | 'advanced'>('general');
  const dirty = loaded && mode === 'advanced' && !sameLayout(saved, draft);
  const disabled = !editable || !printerId;

  useEffect(() => {
    if (!printerId) return;
    let cancelled = false;
    api
      .get<{ layout: KotLayoutConfig | null }>(`/printer-kot-layout/${printerId}`)
      .then(({ data }) => {
        if (cancelled) return;
        setSaved(data.layout);
        setDraft(data.layout);
        setMode(data.layout?.active ? 'advanced' : 'general');
        setLoaded(true);
      })
      .catch(() => !cancelled && setLoaded(true));
    return () => {
      cancelled = true;
    };
  }, [printerId]);

  useEffect(() => {
    if (!printerId || !loaded || mode !== 'advanced' || !draft) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api
        .post<PreviewResponse>(`/printer-kot-layout/${printerId}/preview`, {
          layout: draft,
          sample,
        })
        .then(({ data }) => {
          if (cancelled) return;
          setPreview(data);
          setPreviewFailed(false);
        })
        .catch(() => !cancelled && setPreviewFailed(true));
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [printerId, loaded, mode, draft, sample]);

  useEffect(() => {
    if (!preview || !canvasRef.current) return;
    const height = paintPreview(canvasRef.current, preview);
    setPaperMm(Math.round(height / preview.head.dotsPerMm));
  }, [preview]);

  const warnings = useMemo<KotLayoutWarning[]>(() => {
    if (!draft || !preview) return [];
    return kotLayoutWarnings(
      draft,
      {
        widthDots: preview.head.contentDots,
        dotsPerMm: preview.head.dotsPerMm,
        raster: preview.raster,
      },
      { tableName: `${t('kotLayoutSampleTable')} 12` },
    );
  }, [draft, preview, t]);

  const toggle = (id: SectionId) =>
    setOpen((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const update = useCallback((change: (layout: KotLayoutConfig) => KotLayoutConfig) => {
    setDraft((current) => {
      const next = change(current ?? kotLayoutPreset('B'));
      return { ...next, preset: detectKotLayoutPreset(next) };
    });
  }, []);

  const setTypography = <K extends keyof KotTypography>(
    key: K,
    change: Partial<KotTypography[K]>,
  ) =>
    update((layout) => ({
      ...layout,
      typography: { ...layout.typography, [key]: { ...layout.typography[key], ...change } },
    }));

  const choosePreset = (value: string) => {
    if (value === 'custom') return setDraft((current) => current ?? kotLayoutPreset('B'));
    setDraft((current) => applyKotLayoutPreset(current, value as 'A' | 'B' | 'C'));
  };

  const putLayout = async (layout: KotLayoutConfig) => {
    const { data } = await api.put<{ layout: KotLayoutConfig }>(
      `/printer-kot-layout/${printerId}`,
      layout,
    );
    setSaved(data.layout);
    setDraft(data.layout);
    return data.layout;
  };

  /** Switching mode never deletes a saved layout; general mode only switches it off. */
  const chooseMode = async (next: 'general' | 'advanced') => {
    if (next === mode || !printerId) return;
    try {
      if (next === 'advanced') {
        if (saved) await putLayout({ ...saved, active: true });
        else setDraft(kotLayoutPreset('B'));
      } else {
        if (saved?.active) await putLayout({ ...saved, active: false });
        else setDraft(saved);
      }
      setMode(next);
      toast.success(next === 'advanced' ? t('kotModeAdvancedOn') : t('kotModeGeneralOn'));
    } catch {
      toast.error(t('kotLayoutSaveFailed'));
    }
  };

  const save = async () => {
    if (!printerId || !draft) return;
    setBusy('save');
    try {
      await putLayout({ ...draft, active: true });
      toast.success(t('kotLayoutSaved'));
    } catch {
      toast.error(t('kotLayoutSaveFailed'));
    } finally {
      setBusy(null);
    }
  };

  const testPrint = async () => {
    if (!printerId) return;
    setBusy('test');
    try {
      await api.post(`/printer-kot-layout/${printerId}/test`, { layout: draft, sample });
      toast.success(t('testPrintSent'));
    } catch {
      toast.error(t('testPrintFailed'));
    } finally {
      setBusy(null);
    }
  };

  const exportLayout = () => {
    if (!draft) return;
    const blob = new Blob([JSON.stringify(kotLayoutExport(draft), null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `kot-layout-${(printerName || 'printer').replace(/[^\p{L}\p{N}_-]+/gu, '-')}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const importLayout = async (file: File | undefined) => {
    if (!file) return;
    const result = parseKotLayoutImport(await file.text());
    if (typeof result === 'string') {
      toast.error(t('kotLayoutImportFailed'));
      return;
    }
    setDraft({ ...result, active: true });
    toast.success(t('kotLayoutImported'));
  };

  const copyFromPrinter = async () => {
    if (!copySource) return;
    try {
      const { data } = await api.get<{ layout: KotLayoutConfig | null }>(
        `/printer-kot-layout/${copySource}`,
      );
      if (!data.layout) {
        toast.error(t('kotLayoutCopyNone'));
        return;
      }
      setDraft({ ...data.layout, active: true });
      toast.success(t('kotLayoutCopied'));
    } catch {
      toast.error(t('kotLayoutCopyFailed'));
    }
  };

  const comparePresets = async () => {
    if (!printerId) return;
    setBusy('compare');
    const key = comparisonKey;
    try {
      const rows: { preset: string; mm: number }[] = [];
      for (const preset of [null, ...KOT_LAYOUT_PRESETS] as const) {
        const { data } = await api.post<PreviewResponse>(
          `/printer-kot-layout/${printerId}/preview`,
          { layout: preset ? applyKotLayoutPreset(draft, preset) : null, sample },
        );
        rows.push({ preset: preset ?? 'legacy', mm: previewLengthMm(data) });
      }
      setComparison({ key, rows });
    } catch {
      toast.error(t('kotLayoutPreviewFailed'));
    } finally {
      setBusy(null);
    }
  };

  const setItems = (change: Partial<KotItemOptions>) =>
    update((layout) => ({ ...layout, items: { ...layout.items, ...change } }));

  const presetValue = draft?.preset ?? 'B';
  const ty = draft?.typography;

  const section = (id: SectionId, title: string, body: ReactNode, hint?: string) => (
    <div className="border-b border-border last:border-b-0" data-testid={`kot-section-${id}`}>
      <button
        type="button"
        onClick={() => toggle(id)}
        aria-expanded={open.has(id)}
        className="flex w-full items-center justify-between gap-3 py-3 text-start"
      >
        <span className="min-w-0">
          <span className="block text-sm font-semibold text-foreground">{title}</span>
          {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
        </span>
        <ChevronDown
          size={16}
          className={`shrink-0 text-muted-foreground transition-transform ${
            open.has(id) ? 'rotate-180' : ''
          }`}
        />
      </button>
      {open.has(id) && <div className="space-y-3 pb-4">{body}</div>}
    </div>
  );

  const row = (label: string, control: ReactNode, note?: string) => (
    <div className="flex min-h-9 flex-wrap items-center justify-between gap-2">
      <span className="min-w-0">
        <span className="block text-[13px] text-foreground">{label}</span>
        {note && <span className="block text-[11px] text-muted-foreground">{note}</span>}
      </span>
      {control}
    </div>
  );

  const stepper = (
    id: string,
    label: string,
    value: number,
    range: { min: number; max: number },
    onChange: (value: number) => void,
  ) => (
    <NumericStepper
      id={id}
      label={label}
      value={value}
      min={range.min}
      max={range.max}
      step={1}
      unit="px"
      disabled={disabled}
      onChange={onChange}
    />
  );

  const choice = <T extends string>(
    label: string,
    value: T,
    options: readonly { value: T; label: string }[],
    onChange: (value: T) => void,
    testId: string,
  ) => (
    <div
      className="flex flex-wrap gap-0.5 rounded-md bg-muted/60 p-0.5"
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
              ? 'bg-card text-brand shadow-sm'
              : 'text-muted-foreground hover:bg-muted'
          }`}
        >
          {option.label}
        </button>
      ))}
    </div>
  );

  const boldToggle = (label: string, value: boolean, onChange: (value: boolean) => void) =>
    choice(
      label,
      value ? 'bold' : 'normal',
      [
        { value: 'normal', label: t('kotLayoutWeightNormal') },
        { value: 'bold', label: t('kotLayoutWeightBold') },
      ] as const,
      (next) => onChange(next === 'bold'),
      `kot-bold-${label}`,
    );

  const needsLayout = !draft && (
    <p className="text-xs text-muted-foreground">{t('kotLayoutLegacyHint')}</p>
  );

  const warningText = (warning: KotLayoutWarning) => {
    switch (warning.code) {
      case 'item-too-large':
        return t('kotLayoutWarnItemTooLarge', { count: warning.charactersPerLine });
      case 'table-wraps':
        return t('kotLayoutWarnTableWraps', { count: warning.charactersPerLine });
      case 'quantity-crowds-name':
        return t('kotLayoutWarnQuantityLarge');
      default:
        return t('kotLayoutWarnTextMode');
    }
  };

  return (
    <section
      className="mt-4 rounded-2xl border border-border bg-background px-4 pt-3"
      data-testid="kot-ticket-settings"
      aria-labelledby="kot-ticket-settings-title"
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id="kot-ticket-settings-title" className="text-lg font-bold text-foreground">
            {t('kotLayoutTitle')}
          </h3>
          <p className="text-xs text-muted-foreground">
            {!printerId
              ? t('kotLayoutSaveFirst')
              : mode === 'advanced'
                ? t('kotLayoutSubtitle')
                : t('kotModeGeneralSubtitle')}
          </p>
        </div>
        <div
          role="radiogroup"
          aria-label={t('kotModeLabel')}
          data-testid="kot-mode"
          className="ms-auto flex gap-0.5 rounded-lg bg-muted/60 p-0.5"
        >
          {(['general', 'advanced'] as const).map((value) => (
            <button
              key={value}
              type="button"
              role="radio"
              aria-checked={mode === value}
              disabled={!loaded || (value === 'advanced' && disabled)}
              onClick={() => void chooseMode(value)}
              className={`h-8 rounded-md px-3 text-sm font-medium disabled:opacity-50 ${
                mode === value
                  ? 'bg-card text-brand shadow-sm'
                  : 'text-muted-foreground hover:bg-muted'
              }`}
            >
              {value === 'general' ? t('kotModeGeneral') : t('kotModeAdvanced')}
            </button>
          ))}
        </div>
        {dirty && (
          <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            {t('kotLayoutNotSaved')}
          </span>
        )}
      </header>
      {mode === 'general' && (
        <div className="space-y-4 pb-4" data-testid="kot-general">
          {buzzer}
          {ticketMode}
          {paper}
        </div>
      )}
      {mode === 'advanced' && layoutUnsupported && (
        <p
          role="note"
          data-testid="kot-layout-unsupported"
          className="mt-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-100"
        >
          {t('kotLayoutUnsupportedPath')}
        </p>
      )}

      {mode === 'advanced' && (
        <div className="grid gap-6 pb-4 lg:grid-cols-[minmax(0,11fr)_minmax(0,9fr)]">
          <div className="min-w-0">
            {section(
              'presets',
              t('kotLayoutSectionPresets'),
              <div
                className="space-y-2"
                role="radiogroup"
                aria-label={t('kotLayoutSectionPresets')}
              >
                {([...KOT_LAYOUT_PRESETS, 'custom'] as const).map((value) => (
                  <label
                    key={value}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2 ${
                      presetValue === value ? 'border-brand bg-brand/5' : 'border-border'
                    } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
                  >
                    <input
                      type="radio"
                      name="kot-layout-preset"
                      value={value}
                      checked={presetValue === value}
                      disabled={disabled}
                      onChange={() => choosePreset(value)}
                      className="mt-1 h-4 w-4 text-brand focus:ring-brand"
                    />
                    <span>
                      <span className="block text-sm font-medium text-foreground">
                        {t(`kotLayoutPreset_${value}` as 'kotLayoutPreset_legacy')}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {t(`kotLayoutPresetHint_${value}` as 'kotLayoutPresetHint_legacy')}
                      </span>
                    </span>
                  </label>
                ))}
                <div className="space-y-2 pt-2" data-testid="kot-layout-template">
                  <p className="text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutTemplate')}
                  </p>
                  {otherPrinters.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={t('kotLayoutCopyFrom')}
                        value={copySource}
                        disabled={disabled}
                        onChange={(event) => setCopySource(event.target.value)}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-card px-2 py-1.5 text-xs text-foreground"
                      >
                        <option value="">{t('kotLayoutCopyFrom')}</option>
                        {otherPrinters.map((printer) => (
                          <option key={printer.id} value={printer.id}>
                            {printer.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void copyFromPrinter()}
                        disabled={disabled || !copySource}
                        className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                      >
                        <Copy size={14} />
                        {t('kotLayoutCopy')}
                      </button>
                    </div>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={exportLayout}
                      disabled={!draft}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      <Download size={14} />
                      {t('kotLayoutExport')}
                    </button>
                    <button
                      type="button"
                      onClick={() => importRef.current?.click()}
                      disabled={disabled}
                      className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
                    >
                      <Upload size={14} />
                      {t('kotLayoutImport')}
                    </button>
                    <input
                      ref={importRef}
                      type="file"
                      accept="application/json,.json"
                      className="hidden"
                      data-testid="kot-layout-import-file"
                      onChange={(event) => {
                        void importLayout(event.target.files?.[0]);
                        event.target.value = '';
                      }}
                    />
                  </div>
                  <p className="text-[11px] text-muted-foreground">{t('kotLayoutTemplateNote')}</p>
                </div>
              </div>,
            )}

            {section(
              'typography',
              t('kotLayoutSectionTypography'),
              ty ? (
                <>
                  <p className="text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutTable')}
                  </p>
                  {row(
                    t('kotLayoutFontSize'),
                    stepper(
                      'kot-table-size',
                      t('kotLayoutTable'),
                      ty.table.fontSize,
                      KOT_FONT_RANGES.table,
                      (fontSize) => setTypography('table', { fontSize }),
                    ),
                  )}
                  {row(
                    t('kotLayoutWeight'),
                    boldToggle(t('kotLayoutTable'), ty.table.bold, (bold) =>
                      setTypography('table', { bold }),
                    ),
                  )}
                  {row(
                    t('kotLayoutAlignment'),
                    choice(
                      t('kotLayoutAlignment'),
                      ty.table.alignment,
                      [
                        { value: 'left', label: t('kotLayoutAlignLeft') },
                        { value: 'center', label: t('kotLayoutAlignCenter') },
                        { value: 'right', label: t('kotLayoutAlignRight') },
                      ] as const,
                      (alignment) => setTypography('table', { alignment }),
                      'kot-table-align',
                    ),
                  )}

                  <p className="pt-2 text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutItem')}
                  </p>
                  {row(
                    t('kotLayoutFontSize'),
                    stepper(
                      'kot-item-size',
                      t('kotLayoutItem'),
                      ty.item.fontSize,
                      KOT_FONT_RANGES.item,
                      (fontSize) => setTypography('item', { fontSize }),
                    ),
                    t('kotLayoutItemWrapNote'),
                  )}
                  {row(
                    t('kotLayoutWeight'),
                    boldToggle(t('kotLayoutItem'), ty.item.bold, (bold) =>
                      setTypography('item', { bold }),
                    ),
                  )}

                  <p className="pt-2 text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutQuantity')}
                  </p>
                  {row(
                    t('kotLayoutFontSize'),
                    stepper(
                      'kot-quantity-size',
                      t('kotLayoutQuantity'),
                      ty.quantity.fontSize,
                      KOT_FONT_RANGES.quantity,
                      (fontSize) => setTypography('quantity', { fontSize }),
                    ),
                  )}
                  {row(
                    t('kotLayoutWeight'),
                    boldToggle(t('kotLayoutQuantity'), ty.quantity.bold, (bold) =>
                      setTypography('quantity', { bold }),
                    ),
                  )}
                  {row(
                    t('kotLayoutQuantityPosition'),
                    choice(
                      t('kotLayoutQuantityPosition'),
                      ty.quantity.position,
                      [
                        { value: 'left', label: t('kotLayoutQuantityBefore') },
                        { value: 'right', label: t('kotLayoutQuantityRight') },
                      ] as const,
                      (position) => setTypography('quantity', { position }),
                      'kot-quantity-position',
                    ),
                  )}
                  {row(
                    t('kotLayoutQuantityFormat'),
                    choice(
                      t('kotLayoutQuantityFormat'),
                      ty.quantity.format,
                      [
                        { value: 'prefix', label: '2x' },
                        { value: 'suffix', label: 'x2' },
                        { value: 'times', label: '2 ×' },
                      ] as const,
                      (format) => setTypography('quantity', { format }),
                      'kot-quantity-format',
                    ),
                  )}

                  <p className="pt-2 text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutNote')}
                  </p>
                  {row(
                    t('kotLayoutFontSize'),
                    stepper(
                      'kot-note-size',
                      t('kotLayoutNote'),
                      ty.note.fontSize,
                      KOT_FONT_RANGES.note,
                      (fontSize) => setTypography('note', { fontSize }),
                    ),
                  )}
                  {row(
                    t('kotLayoutWeight'),
                    boldToggle(t('kotLayoutNote'), ty.note.bold, (bold) =>
                      setTypography('note', { bold }),
                    ),
                  )}
                  {row(
                    t('kotLayoutNoteStyle'),
                    choice(
                      t('kotLayoutNoteStyle'),
                      ty.note.style,
                      [
                        { value: 'normal', label: t('kotLayoutNoteNormal') },
                        { value: 'bold', label: t('kotLayoutWeightBold') },
                        { value: 'border', label: t('kotLayoutNoteBorder') },
                        { value: 'inverse', label: t('kotLayoutNoteInverse') },
                      ] as const,
                      (style) => setTypography('note', { style }),
                      'kot-note-style',
                    ),
                    preview && !preview.raster ? t('kotLayoutNoteStyleTextMode') : undefined,
                  )}
                  {row(
                    t('kotLayoutNoteIndent'),
                    <NumericStepper
                      id="kot-note-indent"
                      label={t('kotLayoutNoteIndent')}
                      value={ty.note.indent}
                      min={KOT_NOTE_INDENT_RANGE.min}
                      max={KOT_NOTE_INDENT_RANGE.max}
                      step={1}
                      unit={t('kotLayoutCharacters')}
                      disabled={disabled}
                      onChange={(indent) => setTypography('note', { indent })}
                    />,
                  )}

                  <p className="pt-2 text-xs font-semibold text-muted-foreground">
                    {t('kotLayoutMetadata')}
                  </p>
                  {row(
                    t('kotLayoutFontSize'),
                    stepper(
                      'kot-metadata-size',
                      t('kotLayoutMetadata'),
                      ty.metadata.fontSize,
                      KOT_FONT_RANGES.metadata,
                      (fontSize) => setTypography('metadata', { fontSize }),
                    ),
                    t('kotLayoutMetadataNote'),
                  )}
                  {row(
                    t('kotLayoutWeight'),
                    boldToggle(t('kotLayoutMetadata'), ty.metadata.bold, (bold) =>
                      setTypography('metadata', { bold }),
                    ),
                  )}
                  <p className="text-[11px] text-muted-foreground">{t('kotLayoutFontNote')}</p>
                </>
              ) : (
                needsLayout
              ),
            )}

            {section(
              'layout',
              t('kotLayoutSectionLayout'),
              <>
                {ticketMode}
                {draft ? (
                  <>
                    {(
                      [
                        ['lineSpacing', t('kotLayoutLineSpacing')],
                        ['itemSpacing', t('kotLayoutItemSpacing')],
                        ['headerSpacing', t('kotLayoutHeaderSpacing')],
                        ['footerSpacing', t('kotLayoutFooterSpacing')],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key}>
                        {row(
                          label,
                          stepper(
                            `kot-${key}`,
                            label,
                            draft.layout[key],
                            KOT_SPACING_RANGE,
                            (value) =>
                              update((layout) => ({
                                ...layout,
                                layout: { ...layout.layout, [key]: value },
                              })),
                          ),
                        )}
                      </div>
                    ))}
                    {row(
                      t('kotLayoutSeparator'),
                      choice(
                        t('kotLayoutSeparator'),
                        draft.layout.separator,
                        [
                          { value: 'none', label: t('kotLayoutSeparatorNone') },
                          { value: 'dashed', label: t('kotLayoutSeparatorDashed') },
                          { value: 'solid', label: t('kotLayoutSeparatorSolid') },
                        ] as const,
                        (separator) =>
                          update((layout) => ({
                            ...layout,
                            layout: { ...layout.layout, separator },
                          })),
                        'kot-separator',
                      ),
                    )}
                    <p className="pt-1 text-xs font-semibold text-muted-foreground">
                      {t('kotLayoutFooter')}
                    </p>
                    {(
                      [
                        ['itemCount', t('kotLayoutFooterItemCount')],
                        ['totalQuantity', t('kotLayoutFooterTotalQuantity')],
                        ['repeatTable', t('kotLayoutFooterRepeatTable')],
                        ['endLine', t('kotLayoutFooterEndLine')],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key} className="flex items-center gap-2 text-sm text-foreground">
                        <input
                          type="checkbox"
                          checked={draft.footer[key]}
                          disabled={disabled}
                          onChange={(event) =>
                            update((layout) => ({
                              ...layout,
                              footer: { ...layout.footer, [key]: event.target.checked },
                            }))
                          }
                          className="h-4 w-4 rounded border-border text-brand focus:ring-brand"
                        />
                        {label}
                      </label>
                    ))}
                    <p className="pt-1 text-xs font-semibold text-muted-foreground">
                      {t('kotLayoutItems')}
                    </p>
                    {(
                      [
                        ['merge', t('kotLayoutItemsMerge'), false],
                        ['sortByCategory', t('kotLayoutItemsSort'), false],
                        [
                          'categoryHeaders',
                          t('kotLayoutItemsHeaders'),
                          !draft.items.sortByCategory,
                        ],
                      ] as const
                    ).map(([key, label, locked]) => (
                      <label
                        key={key}
                        className={`flex items-center gap-2 text-sm ${
                          locked ? 'text-muted-foreground' : 'text-foreground'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={draft.items[key]}
                          disabled={disabled || locked}
                          onChange={(event) => setItems({ [key]: event.target.checked })}
                          className="h-4 w-4 rounded border-border text-brand focus:ring-brand"
                        />
                        {label}
                      </label>
                    ))}
                    <p className="text-[11px] text-muted-foreground">{t('kotLayoutItemsNote')}</p>
                  </>
                ) : (
                  needsLayout
                )}
              </>,
            )}

            {section(
              'visibility',
              t('kotLayoutSectionVisibility'),
              draft ? (
                <>
                  {TOGGLEABLE.map((key) => (
                    <label key={key} className="flex items-center gap-2 text-sm text-foreground">
                      <input
                        type="checkbox"
                        checked={draft.visibility[key]}
                        disabled={disabled}
                        onChange={(event) =>
                          update((layout) => ({
                            ...layout,
                            visibility: { ...layout.visibility, [key]: event.target.checked },
                          }))
                        }
                        className="h-4 w-4 rounded border-border text-brand focus:ring-brand"
                      />
                      {t(`kotLayoutShow_${key}` as 'kotLayoutShow_table')}
                    </label>
                  ))}
                  {(['itemNotes', 'modifiers', 'orderNotes'] as const).map((key) => (
                    <label
                      key={key}
                      className="flex items-center gap-2 text-sm text-muted-foreground"
                    >
                      <input
                        type="checkbox"
                        checked
                        disabled
                        className="h-4 w-4 rounded border-border"
                      />
                      {t(`kotLayoutShow_${key}` as 'kotLayoutShow_itemNotes')}
                    </label>
                  ))}
                  <p className="text-[11px] text-muted-foreground">{t('kotLayoutLockedNote')}</p>
                  <p className="text-[11px] text-muted-foreground">
                    {t('kotLayoutUnavailableNote')}
                  </p>
                </>
              ) : (
                needsLayout
              ),
            )}

            {section('buzzer', t('kotLayoutSectionBuzzer'), buzzer)}
            {section('paper', t('kotLayoutSectionPaper'), paper)}
          </div>

          <aside
            className="min-w-0 lg:sticky lg:top-4 lg:self-start"
            data-testid="kot-layout-preview"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-2">
              <span className="text-sm font-semibold text-foreground">{t('kotLayoutPreview')}</span>
              <select
                aria-label={t('kotLayoutSample')}
                value={sample}
                onChange={(event) => setSample(event.target.value as KotLayoutSample)}
                className="rounded-lg border border-border bg-card px-2 py-1 text-xs text-foreground"
                data-testid="kot-layout-sample"
              >
                {KOT_LAYOUT_SAMPLES.map((value) => (
                  <option key={value} value={value}>
                    {t(`kotLayoutSample_${value}` as 'kotLayoutSample_basic')}
                  </option>
                ))}
              </select>
            </div>
            <div className="max-h-[70vh] overflow-auto rounded-lg bg-muted/50 p-3">
              {printerId ? (
                <canvas
                  ref={canvasRef}
                  className="mx-auto block w-full max-w-[320px] shadow-sm"
                  role="img"
                  aria-label={t('kotLayoutPreview')}
                />
              ) : (
                <p className="py-10 text-center text-xs text-muted-foreground">
                  {t('kotLayoutSaveFirst')}
                </p>
              )}
            </div>
            <div className="mt-2 space-y-1 text-xs text-muted-foreground">
              {preview && (
                <p data-testid="kot-layout-paper">
                  {t('kotLayoutPaperInfo', {
                    width:
                      Math.round((preview.head.contentDots / preview.head.dotsPerMm) * 10) / 10,
                    dots: preview.head.contentDots,
                    dpi: Math.round(preview.head.dotsPerMm * 25.4),
                    length: paperMm ?? 0,
                  })}
                </p>
              )}
              {previewFailed && <p className="text-destructive">{t('kotLayoutPreviewFailed')}</p>}
              {comparison?.key === comparisonKey && (
                <ul className="space-y-0.5" data-testid="kot-layout-comparison">
                  {comparison.rows.map((row) => (
                    <li key={row.preset}>
                      {t('kotLayoutCompareRow', {
                        preset: t(`kotLayoutPreset_${row.preset}` as 'kotLayoutPreset_legacy'),
                        length: row.mm,
                      })}
                    </li>
                  ))}
                </ul>
              )}
              {warnings.map((warning) => (
                <p key={warning.code} role="alert" className="text-amber-700 dark:text-amber-300">
                  {warningText(warning)}
                </p>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void comparePresets()}
                disabled={!printerId || busy !== null}
                className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Ruler size={14} />
                {t('kotLayoutCompare')}
              </button>
              <button
                type="button"
                onClick={() => void testPrint()}
                disabled={disabled || busy !== null}
                className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Printer size={14} />
                {t('kotLayoutTestPrint')}
              </button>
              <button
                type="button"
                onClick={() => setDraft(kotLayoutPreset('B'))}
                disabled={disabled}
                className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <RotateCcw size={14} />
                {t('kotLayoutReset')}
              </button>
              <button
                type="button"
                onClick={() => setDraft(saved ?? kotLayoutPreset('B'))}
                disabled={disabled || !dirty}
                className="flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium text-foreground hover:bg-muted disabled:opacity-50"
              >
                <Undo2 size={14} />
                {t('kotLayoutUndo')}
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={disabled || !dirty || busy !== null}
                className="flex h-8 items-center gap-1.5 rounded-md bg-brand px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
              >
                <Save size={14} />
                {busy === 'save' ? t('saving') : t('kotLayoutSave')}
              </button>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}

import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { asyncHandler } from '../middleware/async-handler';
import { requirePermission } from '../services/authorization';
import { getHttpRequestSignal } from '../shutdown';
import { previewKotLayout, printerHeadInfo, printKotLayoutTest } from '../printers/thermal';
import { resolveTenantKotLanguage } from './printers';
import {
  kotLayoutError,
  normalizeKotLayout,
  parsePrinterKotLayoutMap,
  PRINTER_KOT_LAYOUT_SETTING,
  type KotLayoutConfig,
} from '../../shared/print/kot-layout';
import { isKotLayoutSample, type KotLayoutSample } from '../../shared/print/kot-layout-samples';

const router = Router();

type Db = ReturnType<typeof getDatabase>;

/** The stored map as saved, so entries for other printers and unknown fields stay untouched. */
function readRawMap(db: Db): Record<string, unknown> {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(PRINTER_KOT_LAYOUT_SETTING) as { value?: string } | undefined;
  try {
    const parsed = row?.value ? JSON.parse(row.value) : {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function writeRawMap(db: Db, map: Record<string, unknown>): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(PRINTER_KOT_LAYOUT_SETTING, JSON.stringify(map));
}

function findPrinter(db: Db, id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM printers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
}

/** The layout a preview or test print uses: the submitted one, or null for the built-in ticket. */
function submittedLayout(body: Record<string, unknown>): KotLayoutConfig | null | string {
  if (body.layout === null || body.layout === undefined) return null;
  const error = kotLayoutError(body.layout);
  return error ?? normalizeKotLayout(body.layout);
}

function submittedSample(body: Record<string, unknown>): KotLayoutSample {
  return isKotLayoutSample(body.sample) ? body.sample : 'basic';
}

// GET /api/printer-kot-layout/:printerId — the saved layout (null = built-in ticket) and the head
router.get('/:printerId', requirePermission('printers.manage'), (req: Request, res: Response) => {
  const db = getDatabase();
  const printerId = String(req.params.printerId);
  const printer = findPrinter(db, printerId);
  if (!printer) return res.status(404).json({ error: 'Printer not found' });
  const saved = parsePrinterKotLayoutMap(readRawMap(db))[printerId] ?? null;
  res.json({ layout: saved, head: printerHeadInfo(printer) });
});

// PUT /api/printer-kot-layout/:printerId — save one printer's layout; other printers are untouched
router.put('/:printerId', requirePermission('printers.manage'), (req: Request, res: Response) => {
  const db = getDatabase();
  const printerId = String(req.params.printerId);
  if (!findPrinter(db, printerId)) return res.status(404).json({ error: 'Printer not found' });
  const error = kotLayoutError(req.body);
  if (error) return res.status(400).json({ error });
  const layout = normalizeKotLayout(req.body);
  db.transaction(() => {
    const map = readRawMap(db);
    map[printerId] = layout;
    writeRawMap(db, map);
  })();
  res.json({ layout });
});

// DELETE /api/printer-kot-layout/:printerId — back to the built-in ticket
router.delete(
  '/:printerId',
  requirePermission('printers.manage'),
  (req: Request, res: Response) => {
    const db = getDatabase();
    const printerId = String(req.params.printerId);
    db.transaction(() => {
      const map = readRawMap(db);
      if (printerId in map) {
        delete map[printerId];
        writeRawMap(db, map);
      }
    })();
    res.json({ success: true });
  },
);

// POST /api/printer-kot-layout/:printerId/preview — what a sample ticket would print; prints nothing
router.post(
  '/:printerId/preview',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDatabase();
    const printer = findPrinter(db, String(req.params.printerId));
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const layout = submittedLayout(body);
    if (typeof layout === 'string') return res.status(400).json({ error: layout });
    res.json(
      await previewKotLayout(printer, layout, submittedSample(body), resolveTenantKotLanguage(db)),
    );
  }),
);

// POST /api/printer-kot-layout/:printerId/test — print a sample ticket; no order is created
router.post(
  '/:printerId/test',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDatabase();
    const printer = findPrinter(db, String(req.params.printerId));
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const layout = submittedLayout(body);
    if (typeof layout === 'string') return res.status(400).json({ error: layout });
    const result = await printKotLayoutTest(
      printer,
      layout,
      submittedSample(body),
      resolveTenantKotLanguage(db),
      getHttpRequestSignal(req),
    );
    if (result.ok) return res.json({ success: true });
    res.status(502).json({ error: result.detail || 'Printer did not respond or print failed' });
  }),
);

export { router as printerKotLayoutRoutes };

import { Router, type Request, type Response } from 'express';
import { getDatabase } from '../db';
import { asyncHandler } from '../middleware/async-handler';
import { requirePermission } from '../services/authorization';
import { getHttpRequestSignal } from '../shutdown';
import { printCalibrationTestPage, printerHeadInfo } from '../printers/thermal';
import { tenantLanguage } from './printers';
import {
  normalizePrinterPaperCalibration,
  parsePrinterPaperCalibrationMap,
  PRINTER_PAPER_CALIBRATION_SETTING,
  printerPaperCalibrationError,
  type PrinterPaperCalibrationMap,
} from '../../shared/print/paper-calibration';

const router = Router();

type Db = ReturnType<typeof getDatabase>;

function readMap(db: Db): PrinterPaperCalibrationMap {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(PRINTER_PAPER_CALIBRATION_SETTING) as { value?: string } | undefined;
  return parsePrinterPaperCalibrationMap(row?.value);
}

function writeMap(db: Db, map: PrinterPaperCalibrationMap): void {
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(PRINTER_PAPER_CALIBRATION_SETTING, JSON.stringify(map));
}

function findPrinter(db: Db, id: string): Record<string, unknown> | undefined {
  return db.prepare('SELECT * FROM printers WHERE id = ?').get(id) as
    | Record<string, unknown>
    | undefined;
}

// GET /api/printer-calibration — every printer's saved paper calibration, keyed by printer id
router.get('/', requirePermission('printers.manage'), (_req: Request, res: Response) => {
  res.json({ calibrations: readMap(getDatabase()) });
});

// GET /api/printer-calibration/:printerId — the printer's calibration (null if none) and its head
router.get('/:printerId', requirePermission('printers.manage'), (req: Request, res: Response) => {
  const db = getDatabase();
  const printerId = String(req.params.printerId);
  const printer = findPrinter(db, printerId);
  if (!printer) return res.status(404).json({ error: 'Printer not found' });
  res.json({
    calibration: readMap(db)[printerId] ?? null,
    head: printerHeadInfo(printer),
  });
});

// PUT /api/printer-calibration/:printerId — save one printer's calibration; others are untouched
router.put('/:printerId', requirePermission('printers.manage'), (req: Request, res: Response) => {
  const db = getDatabase();
  const printerId = String(req.params.printerId);
  if (!findPrinter(db, printerId)) return res.status(404).json({ error: 'Printer not found' });
  const error = printerPaperCalibrationError(req.body);
  if (error) return res.status(400).json({ error });
  const calibration = normalizePrinterPaperCalibration(req.body);
  db.transaction(() => {
    const map = readMap(db);
    map[printerId] = calibration;
    writeMap(db, map);
  })();
  res.json({ calibration });
});

// DELETE /api/printer-calibration/:printerId — back to the printer's uncalibrated defaults
router.delete(
  '/:printerId',
  requirePermission('printers.manage'),
  (req: Request, res: Response) => {
    const db = getDatabase();
    const printerId = String(req.params.printerId);
    db.transaction(() => {
      const map = readMap(db);
      if (printerId in map) {
        delete map[printerId];
        writeMap(db, map);
      }
    })();
    res.json({ success: true });
  },
);

// POST /api/printer-calibration/:printerId/test — print the calibration page with the given values
router.post(
  '/:printerId/test',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const db = getDatabase();
    const printer = findPrinter(db, String(req.params.printerId));
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const error = printerPaperCalibrationError(body);
    if (error) return res.status(400).json({ error });
    const result = await printCalibrationTestPage(
      printer,
      normalizePrinterPaperCalibration(body),
      tenantLanguage(db),
      getHttpRequestSignal(req),
    );
    if (printer.connection_type === 'webusb' && result.ok && result.bytes) {
      return res.json({
        success: true,
        webusb: true,
        bytes: Array.from(result.bytes),
      });
    }
    if (result.ok) return res.json({ success: true });
    res.status(502).json({
      error: result.detail || 'Printer did not respond or print failed',
      detail: result.detail,
    });
  }),
);

export { router as printerCalibrationRoutes };

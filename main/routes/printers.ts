import type { KotTicketKind } from '../../shared/print/document';
import { translateOrderMenuItems } from '../services/menu-translations';
import { formatPhoneLocal } from '../lib/phone';
import {
  PRINTER_BEEP_COUNTS,
  PRINTER_BEEP_MODES,
  formatVariantItemHeading,
  parseVariantSelection,
} from '../printers/formatting-helpers';
import { buildPromptPayPayload } from '../lib/promptpay';
import {
  missingQrAccountCode,
  parsePaymentQrKind,
  resolvePaymentQr,
} from '../lib/payment-qr-target';
import {
  billHasWeightPending,
  orderHasWeightPending,
  sendWeightPendingError,
} from '../lib/weight-pending';
import { Router, Request, Response } from 'express';
import {
  getDatabase,
  now,
  attachEffectiveAddons,
  isKotPrintingEnabled,
  printerKotLayout,
  isServerBillPrintingEnabled,
  parseItemJson,
  getSettingValue,
  withTxn,
} from '../db';
import { claimStaffBillPrint, isStaffBillPrintLocked } from '../services/receipt';
import { createOrSyncBillForOrder, getOrderWithItems } from './bills';
import { loadProductRelationsBatch } from './products';
import { randomUUID } from 'node:crypto';
import {
  printViaNetwork,
  printViaUSB,
  osPrinterName,
  renderTestPage,
  printReceiptDetailed,
  printKOTDetailed,
  announceKotOnPrinter,
  testPrinterBuzzer,
  stopPrinterBuzzer,
  printDeliverySlipDetailed,
  printPaymentRequestSlip,
  buildPaymentRequestSlipHtml,
  WINDOWS_DOCUMENT_PRINTER_MARKER,
  readWindowsDriverGeometry,
  matchWindowsDriver,
  printPaymentTicketDetailed,
  detectConnectedPrinters,
  prepareReceipt,
  escPosToText,
  printMenuDocument,
  validateNetworkPrinterTarget,
  soundPrinterBeep,
} from '../printers/thermal';
import {
  discoverHandler,
  invalidatePrinterDetectCache,
  printerStatusHandler,
  testPrintCause,
  testPrintFailureClass,
  isPhysicalFault,
} from './printer-diagnostics';
import {
  buildDeliverySlipPrintData,
  type DeliverySlipOrderRow,
} from '../printers/document-delivery-slip';
import { buildMenuDocument } from '../printers/document-menu';
import { detectPrintLanguageDirection } from '../printers/document-classic';
import type { DeliverySlipPaymentBill } from '../../shared/print';
import { PRINTER_TEXT_SIZES, normalizePrinterTextSize } from '../../shared/print/text-size';
import { isKitchenItem, isTerminalItemStatus } from '../../shared/order-item-status';
import { buzzerPatternDurationMs, findBuzzerPattern } from '../../shared/buzzer-patterns';
import {
  BILL_LANGUAGE_POLICY_KEY,
  KOT_LANGUAGE_POLICY_KEY,
  parseStoredLanguagePolicy,
} from '../lib/print-language-settings';
import {
  resolveKotLanguage,
  resolveReceiptLanguages,
  shouldShowCustomerNumber,
  type KotLanguagePolicy,
  type ReceiptLanguagePolicy,
  isKotItemPending,
} from '../../shared/print';
import {
  getSupportedPrinterProfiles,
  resolvePrinterProfile,
  capabilitiesForPrinter,
  isValidPrinterProfileId,
} from '../printers/profiles';
import { findDbProfileById } from '../printers/capability-db';
import { hasPermission, requirePermission, requireAnyPermission } from '../services/authorization';
import { getOrderServeConfirmation } from '../services/orders';
import { getOpenSession, listOpenSessions } from '../services/shift-session-gate';
import {
  readOwnerCashOverride,
  recordOwnerCashOverrideUse,
  verifyOwnerCashOverride,
  type VerifiedOwnerCashOverride,
} from '../services/owner-cash-override';
import {
  formatCurrencyForTenant,
  formatDateForTenant,
  getCountryByCode,
  getCurrencySymbol,
  resolveRegionalSnapshot,
  resolveTenantCurrency,
  RegionalNotConfiguredError,
} from '../countries';
import { asyncHandler } from '../middleware/async-handler';
import { getHttpRequestSignal } from '../shutdown';
import {
  clearUnprintedKot,
  dismissUnprintedKot,
  findUnprintedKot,
  listUnprintedKots,
  recordUnprintedKot,
} from '../services/unprinted-kots';
import { recordPrintedKot } from '../services/printed-kots';
import { clockNow } from '../lib/clock';

const router = Router();

const BILL_PRINT_CLOSED_ORDER_STATUSES = new Set(['cancelled', 'voided', 'refunded']);

// Allows standard OS printer queue characters while rejecting control characters.
const PRINTER_NAME_REGEX = /^[^\x00-\x1f\x7f]{1,128}$/;
const CONNECTION_TYPES = ['network', 'usb', 'webusb'] as const;
const PRINTER_COLUMN_WIDTHS = [
  'cols-32',
  'cols-36',
  'cols-40',
  'cols-42',
  'cols-44',
  'cols-48',
] as const;

function isValidPort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535;
}

function validatePrinterFields(body: any, existing?: any): string | null {
  if (
    body.name !== undefined &&
    (typeof body.name !== 'string' || body.name.length === 0 || !PRINTER_NAME_REGEX.test(body.name))
  ) {
    return 'name must be 1-128 characters and cannot contain control characters.';
  }
  if (
    body.device_name !== undefined &&
    body.device_name !== null &&
    (typeof body.device_name !== 'string' ||
      (body.device_name.trim() !== '' && !PRINTER_NAME_REGEX.test(body.device_name.trim())))
  ) {
    return 'device_name must be 1-128 characters and cannot contain control characters.';
  }
  if (body.connection_type !== undefined && !CONNECTION_TYPES.includes(body.connection_type)) {
    return 'connection_type must be network | usb | webusb';
  }
  if (body.port !== undefined && !isValidPort(body.port)) {
    return 'port must be an integer between 1 and 65535';
  }
  if (body.is_default !== undefined && typeof body.is_default !== 'boolean') {
    return 'is_default must be a boolean';
  }
  if (
    body.cash_drawer_pulse_enabled !== undefined &&
    typeof body.cash_drawer_pulse_enabled !== 'boolean'
  ) {
    return 'cash_drawer_pulse_enabled must be a boolean';
  }
  if (
    body.beep_before_print !== undefined &&
    !(PRINTER_BEEP_MODES as readonly unknown[]).includes(body.beep_before_print)
  ) {
    return 'beep_before_print must be off, buzzer, drawer_pin2, or drawer_pin5';
  }
  if (
    body.beep_count !== undefined &&
    !(PRINTER_BEEP_COUNTS as readonly unknown[]).includes(body.beep_count)
  ) {
    return 'beep_count must be 1 or 2';
  }
  if (
    body.beep_pattern !== undefined &&
    body.beep_pattern !== null &&
    !findBuzzerPattern(body.beep_pattern)
  ) {
    return 'beep_pattern must be null or a known buzzer pattern id';
  }
  if (body.paper_width !== undefined && !PRINTER_COLUMN_WIDTHS.includes(body.paper_width)) {
    return 'paper_width must be cols-32, cols-36, cols-40, cols-42, cols-44, or cols-48';
  }
  if (body.text_size !== undefined && !PRINTER_TEXT_SIZES.includes(body.text_size)) {
    return 'text_size must be normal, large, or extra_large';
  }
  if (
    body.kot_print_layout !== undefined &&
    !['separate', 'combined', 'both'].includes(body.kot_print_layout)
  ) {
    return 'kot_print_layout must be separate, combined, or both';
  }
  for (const role of ['prints_kot', 'prints_bill'] as const) {
    if (body[role] !== undefined && typeof body[role] !== 'boolean') {
      return `${role} must be a boolean`;
    }
  }
  const printsKot = body.prints_kot ?? (existing ? existing.prints_kot !== 0 : true);
  const printsBill = body.prints_bill ?? (existing ? existing.prints_bill !== 0 : true);
  if (!printsKot && !printsBill) return 'a printer must print KOT, bills, or both';
  if (
    body.profile_id !== undefined &&
    body.profile_id !== null &&
    body.profile_id !== '' &&
    !isValidPrinterProfileId(body.profile_id) &&
    !(
      existing?.profile_id &&
      body.profile_id === existing.profile_id &&
      Boolean(findDbProfileById(body.profile_id))
    )
  ) {
    return 'profile_id must be a supported printer profile ID';
  }

  const connectionType =
    body.connection_type !== undefined ? body.connection_type : existing?.connection_type;
  const ipAddress = body.ip_address !== undefined ? body.ip_address : existing?.ip_address;
  const effectivePort = body.port !== undefined ? body.port : (existing?.port ?? 9100);
  if (
    connectionType === 'network' &&
    (typeof ipAddress !== 'string' || ipAddress.trim().length === 0)
  ) {
    return 'ip_address is required for network printers';
  }
  if (
    connectionType === 'network' &&
    typeof ipAddress === 'string' &&
    ipAddress.trim().length > 0 &&
    isValidPort(effectivePort)
  ) {
    const targetError = validateNetworkPrinterTarget(ipAddress, effectivePort);
    if (targetError) return targetError;
  }
  return null;
}

function ensureDefaultPrinter(db: any): void {
  const defaultPrinter = db.prepare('SELECT id FROM printers WHERE is_default = 1 LIMIT 1').get();
  if (!defaultPrinter) {
    const replacement = db
      .prepare('SELECT id FROM printers ORDER BY created_at, name LIMIT 1')
      .get() as any;
    if (replacement)
      db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(
        now(),
        replacement.id,
      );
  }
}

function getDeliverySlipBills(
  db: ReturnType<typeof getDatabase>,
  orderId: number,
): DeliverySlipPaymentBill[] {
  const latestBill = db
    .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id DESC LIMIT 1')
    .get(orderId) as DeliverySlipPaymentBill | undefined;
  if (!latestBill) return [];
  return typeof latestBill.split_group_id === 'string' && latestBill.split_group_id.length > 0
    ? (db
        .prepare('SELECT * FROM bills WHERE order_id = ? AND split_group_id = ? ORDER BY id')
        .all(orderId, latestBill.split_group_id) as DeliverySlipPaymentBill[])
    : [latestBill];
}

export function printerShape(printer: any) {
  if (!printer) return printer;
  const profile = resolvePrinterProfile(printer);
  const textSize = normalizePrinterTextSize(printer.text_size);
  const capabilities = {
    ...capabilitiesForPrinter(profile, printer.paper_width || profile.defaultPaperWidth),
    textSize,
  };
  return {
    id: printer.id,
    name: printer.name,
    device_name: printer.device_name ?? null,
    connection_type: printer.connection_type,
    ip_address: printer.ip_address,
    port: printer.port,
    is_default: printer.is_default,
    cash_drawer_pulse_enabled: printer.cash_drawer_pulse_enabled,
    beep_before_print: printer.beep_before_print ?? 'off',
    beep_count: printer.beep_count === 2 ? 2 : 1,
    beep_pattern: findBuzzerPattern(printer.beep_pattern)?.id ?? null,
    paper_width: printer.paper_width,
    text_size: textSize,
    kot_print_layout: printerKotLayout(printer),
    prints_kot: printer.prints_kot !== 0,
    prints_bill: printer.prints_bill !== 0,
    created_at: printer.created_at,
    updated_at: printer.updated_at,
    configured_profile_id: printer.profile_id ?? null,
    profile_id: profile.id,
    profile_name: `${profile.make} ${profile.model}`,
    capabilities,
  };
}

interface DefaultPrinter {
  id: string;
  name: string;
  connection_type: (typeof CONNECTION_TYPES)[number];
  ip_address: string | null;
  port: number | null;
  is_default: number;
  paper_width: string | null;
  text_size?: string | null;
  kot_print_layout?: string | null;
  beep_before_print?: string | null;
  beep_count?: number | null;
  beep_pattern?: string | null;
}

function printerReadinessShape(printer: DefaultPrinter) {
  return {
    id: printer.id,
    name: printer.name,
    connection_type: printer.connection_type,
    is_default: printer.is_default,
    text_size: normalizePrinterTextSize(printer.text_size),
    kot_print_layout: printerKotLayout(printer),
    readiness_state: 'configured',
  };
}

function getDefaultPrinter(db: ReturnType<typeof getDatabase>): DefaultPrinter | undefined {
  return db.prepare('SELECT * FROM printers WHERE is_default = 1').get() as
    | DefaultPrinter
    | undefined;
}

// Hydrates order items with add-ons from normalized order_item_addons.
export function getEffectiveOrderItems(db: any, orderId: string): any[] {
  return attachEffectiveAddons(
    db,
    (db.prepare('SELECT * FROM order_items WHERE order_id = ?').all(orderId) as any[]).map(
      parseItemJson,
    ),
  );
}

// GET /api/printers
router.get(
  '/',
  requireAnyPermission('printers.manage', 'printing.execute'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const userId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      const canManagePrinters = hasPermission(userId, 'printers.manage');
      if (canManagePrinters) {
        const printers = db.prepare('SELECT * FROM printers ORDER BY is_default DESC, name').all();
        res.json({ printers: printers.map(printerShape) });
        return;
      }

      const defaultPrinter = getDefaultPrinter(db);
      res.json({ printers: defaultPrinter ? [printerReadinessShape(defaultPrinter)] : [] });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// GET /api/printers/detect — detect connected USB/network printers
router.get(
  '/detect',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      invalidatePrinterDetectCache();
      const printers = await detectConnectedPrinters(getHttpRequestSignal(req));
      console.log('[Printer] Detected printers:', printers);
      res.json({ printers });
    } catch (error: any) {
      res.locals.postHogError = error;
      if (getHttpRequestSignal(req)?.aborted) {
        if (!res.headersSent) res.status(503).end();
        else if (!res.writableEnded) res.destroy();
        return;
      }
      console.error('[Printer] Detection error:', error);
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// GET /api/printers/supported — list known printer profiles
router.get('/supported', requirePermission('printers.manage'), (_req: Request, res: Response) => {
  res.json({ printers: getSupportedPrinterProfiles() });
});

// GET /api/printers/discover — LAN scan; must stay above /:id
router.get('/discover', requirePermission('printers.manage'), asyncHandler(discoverHandler));

// GET /api/printers/:id/status
router.get('/:id/status', requirePermission('printers.manage'), asyncHandler(printerStatusHandler));

// GET /api/printers/:id
// GET /api/printers/unprinted-kots — kitchen tickets that failed to print and still need attention.
router.get(
  '/unprinted-kots',
  requirePermission('printing.execute'),
  (_req: Request, res: Response) => {
    res.json({ unprinted: listUnprintedKots() });
  },
);

// GET /api/printers/driver-geometry — page size, printable area, margins and DPI each Windows driver reports
router.get(
  '/driver-geometry',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const text = (value: unknown) => (typeof value === 'string' ? value : null);
    try {
      const drivers = await readWindowsDriverGeometry();
      const match = matchWindowsDriver(
        {
          device_name: text(req.query.device),
          name: text(req.query.name),
          ip_address: text(req.query.ip),
        },
        drivers,
      );
      res.json({ drivers, match });
    } catch (error: any) {
      console.warn('[Printers] Reading Windows driver geometry failed:', error?.message || error);
      res.json({ drivers: [], match: null, error: 'driver geometry unavailable' });
    }
  }),
);

router.get('/:id', requirePermission('printers.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id) as any;
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    res.json({ printer: printerShape(printer) });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/printers — create
router.post('/', requirePermission('printers.manage'), (req: Request, res: Response) => {
  try {
    const {
      connection_type,
      ip_address,
      port,
      paper_width,
      text_size,
      kot_print_layout,
      profile_id,
      is_default,
      cash_drawer_pulse_enabled,
    } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : req.body.name;
    const deviceName = typeof req.body.device_name === 'string' ? req.body.device_name.trim() : '';

    if (!name) return res.status(400).json({ error: 'name is required' });
    if (typeof name !== 'string' || !PRINTER_NAME_REGEX.test(name)) {
      return res
        .status(400)
        .json({ error: 'name must be 1-128 characters and cannot contain control characters.' });
    }
    if (!connection_type) return res.status(400).json({ error: 'connection_type is required' });
    if (!CONNECTION_TYPES.includes(connection_type)) {
      return res.status(400).json({ error: 'connection_type must be network | usb | webusb' });
    }
    const fieldError = validatePrinterFields(req.body);
    if (fieldError) return res.status(400).json({ error: fieldError });
    if (port !== undefined && !isValidPort(port)) {
      return res.status(400).json({ error: 'port must be an integer between 1 and 65535' });
    }
    if (is_default !== undefined && typeof is_default !== 'boolean') {
      return res.status(400).json({ error: 'is_default must be a boolean' });
    }

    const db = getDatabase();
    const id = randomUUID();
    const model =
      typeof req.body.model === 'string' && req.body.model.trim().length > 0
        ? req.body.model.trim()
        : undefined;
    const normalizedProfileId =
      typeof profile_id === 'string' && profile_id.trim().length > 0 ? profile_id.trim() : null;
    const resolvedProfile = resolvePrinterProfile({
      name,
      model,
      profile_id: normalizedProfileId,
    });
    let persistedProfileId = normalizedProfileId;
    if (
      !persistedProfileId &&
      model &&
      resolvedProfile.id !== 'generic-escpos-80' &&
      resolvedProfile.id !== 'generic-escpos-58'
    ) {
      const nameOnlyProfile = resolvePrinterProfile({ name });
      if (nameOnlyProfile.id !== resolvedProfile.id) {
        persistedProfileId = resolvedProfile.id;
      }
    }
    const resolvedPaperWidth = paper_width ?? resolvedProfile.defaultPaperWidth ?? 'cols-42';
    const normalizedIp =
      connection_type === 'network' &&
      typeof ip_address === 'string' &&
      ip_address.trim().length > 0
        ? ip_address.trim()
        : null;

    db.transaction(() => {
      const existingPrinters = db.prepare('SELECT COUNT(*) as count FROM printers').get() as any;
      const isFirstPrinter = existingPrinters?.count === 0;
      const shouldBeDefault = Boolean(is_default) || isFirstPrinter;
      if (shouldBeDefault) db.prepare('UPDATE printers SET is_default = 0').run();
      db.prepare(`
        INSERT INTO printers (id, name, device_name, connection_type, ip_address, port, paper_width, text_size, kot_print_layout, prints_kot, prints_bill, profile_id, is_default, cash_drawer_pulse_enabled, beep_before_print, beep_count, beep_pattern, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        name,
        deviceName || null,
        connection_type,
        normalizedIp,
        port ?? 9100,
        resolvedPaperWidth,
        text_size ?? 'normal',
        kot_print_layout ?? 'combined',
        req.body.prints_kot === false ? 0 : 1,
        req.body.prints_bill === false ? 0 : 1,
        persistedProfileId,
        shouldBeDefault ? 1 : 0,
        cash_drawer_pulse_enabled === true ? 1 : 0,
        req.body.beep_before_print ?? 'off',
        req.body.beep_count ?? 1,
        req.body.beep_pattern ?? null,
        now(),
        now(),
      );
      ensureDefaultPrinter(db);
    })();

    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(id);
    res.status(201).json({ printer: printerShape(printer) });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/printers/:id — update
router.put('/:id', requirePermission('printers.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const existing = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id) as any;
    if (!existing) return res.status(404).json({ error: 'Printer not found' });

    const {
      connection_type,
      ip_address,
      port,
      paper_width,
      text_size,
      kot_print_layout,
      profile_id,
      is_default,
      cash_drawer_pulse_enabled,
    } = req.body;
    const name = typeof req.body.name === 'string' ? req.body.name.trim() : req.body.name;
    const deviceName =
      req.body.device_name === undefined
        ? existing.device_name
        : typeof req.body.device_name === 'string' && req.body.device_name.trim()
          ? req.body.device_name.trim()
          : null;

    const fieldError = validatePrinterFields({ ...req.body, name }, existing);
    if (fieldError) return res.status(400).json({ error: fieldError });

    db.transaction(() => {
      const updatedConnectionType =
        connection_type !== undefined ? connection_type : existing.connection_type;
      const rawUpdatedIp = ip_address !== undefined ? ip_address : existing.ip_address;
      const trimmedUpdatedIp =
        typeof rawUpdatedIp === 'string' && rawUpdatedIp.trim().length > 0
          ? rawUpdatedIp.trim()
          : null;
      const updatedIpAddress = updatedConnectionType === 'network' ? trimmedUpdatedIp : null;
      const updatedProfileId =
        profile_id !== undefined
          ? typeof profile_id === 'string' && profile_id.trim().length > 0
            ? profile_id.trim()
            : null
          : (existing.profile_id ?? null);
      const becameDefault = is_default === true;
      db.prepare(`
        UPDATE printers SET
          name = ?, device_name = ?, connection_type = ?, ip_address = ?, port = ?,
          paper_width = ?, text_size = ?, kot_print_layout = ?, prints_kot = ?, prints_bill = ?, profile_id = ?, is_default = ?, cash_drawer_pulse_enabled = ?, beep_before_print = ?, beep_count = ?, beep_pattern = ?, updated_at = ?
        WHERE id = ?
      `).run(
        name !== undefined ? name : existing.name,
        deviceName ?? null,
        updatedConnectionType,
        updatedIpAddress,
        port !== undefined ? port : existing.port,
        paper_width !== undefined ? paper_width : existing.paper_width,
        text_size !== undefined ? text_size : existing.text_size,
        kot_print_layout !== undefined ? kot_print_layout : existing.kot_print_layout,
        typeof req.body.prints_kot === 'boolean'
          ? Number(req.body.prints_kot)
          : existing.prints_kot,
        typeof req.body.prints_bill === 'boolean'
          ? Number(req.body.prints_bill)
          : existing.prints_bill,
        updatedProfileId,
        becameDefault ? 1 : is_default === false ? 0 : existing.is_default,
        cash_drawer_pulse_enabled !== undefined
          ? cash_drawer_pulse_enabled
            ? 1
            : 0
          : existing.cash_drawer_pulse_enabled,
        req.body.beep_before_print ?? existing.beep_before_print ?? 'off',
        req.body.beep_count ?? existing.beep_count ?? 1,
        req.body.beep_pattern !== undefined
          ? req.body.beep_pattern
          : (existing.beep_pattern ?? null),
        now(),
        req.params.id,
      );
      if (becameDefault)
        db.prepare('UPDATE printers SET is_default = 0 WHERE id != ?').run(req.params.id);
      if (is_default === false && existing.is_default) {
        const replacement = db
          .prepare('SELECT id FROM printers WHERE id != ? ORDER BY created_at, name LIMIT 1')
          .get(req.params.id) as any;
        if (!replacement)
          throw Object.assign(new Error('At least one printer must remain default'), {
            statusCode: 409,
          });
        db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(
          now(),
          replacement.id,
        );
      }
      ensureDefaultPrinter(db);
    })();

    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id);
    res.json({ printer: printerShape(printer) });
  } catch (error: any) {
    if (error?.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    if (error?.statusCode) return res.status(error.statusCode).json({ error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// DELETE /api/printers/:id
router.delete('/:id', requirePermission('printers.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id) as any;
    if (!printer) return res.status(404).json({ error: 'Printer not found' });

    db.transaction(() => {
      const count = (db.prepare('SELECT COUNT(*) as count FROM printers').get() as any).count;
      if (printer.is_default && count === 1) {
        throw Object.assign(new Error('Cannot delete the only default printer'), {
          statusCode: 409,
        });
      }
      db.prepare('DELETE FROM printers WHERE id = ?').run(req.params.id);
      if (printer.is_default) {
        const replacement = db
          .prepare('SELECT id FROM printers ORDER BY created_at, name LIMIT 1')
          .get() as any;
        if (replacement)
          db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(
            now(),
            replacement.id,
          );
      }
    })();
    res.json({ message: 'Printer deleted' });
  } catch (error: any) {
    if (error?.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return res.status(error.statusCode).json({ error: error.message });
    }
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    if (error?.statusCode) return res.status(error.statusCode).json({ error: error.message });
    res.status(500).json({ error: 'Internal server error' });
  }
});

// POST /api/printers/:id/set-default
router.post(
  '/:id/set-default',
  requirePermission('printers.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id);
      if (!printer) return res.status(404).json({ error: 'Printer not found' });

      db.transaction(() => {
        db.prepare('UPDATE printers SET is_default = 0').run();
        db.prepare('UPDATE printers SET is_default = 1, updated_at = ? WHERE id = ?').run(
          now(),
          req.params.id,
        );
      })();

      res.json({ message: 'Default printer set' });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// POST /api/printers/:id/test — send a test print job
router.post(
  '/:id/test',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(req.params.id) as any;
      if (!printer) return res.status(404).json({ error: 'Printer not found' });

      // buildTestPage silently omits the timeZone option (server-local time)
      // rather than throwing when timezone is missing — reject explicitly so
      // the printed test page never shows the wrong instant.
      const timezone = tenantSettingValue(db, 'timezone');
      if (!timezone) return res.status(409).json({ error: 'regional_not_configured' });

      const profile = resolvePrinterProfile(printer);
      const capabilities = capabilitiesForPrinter(
        profile,
        printer.paper_width || profile.defaultPaperWidth,
      );
      const testData = await renderTestPage(
        printer.paper_width || profile.defaultPaperWidth,
        profile.cutMode,
        tenantLanguage(db),
        timezone,
        capabilities,
        { rasterProbe: req.body?.rasterProbe === true },
      );
      let result: { ok: boolean; detail?: string; failureClass?: string } = { ok: false };

      switch (printer.connection_type) {
        case 'network':
          if (!printer.ip_address)
            return res.status(400).json({ error: 'No IP address configured' });
          await soundPrinterBeep(printer, getHttpRequestSignal(req));
          result = await printViaNetwork(
            printer.ip_address,
            printer.port || 9100,
            testData,
            getHttpRequestSignal(req),
          );
          break;
        case 'usb':
          await soundPrinterBeep(printer, getHttpRequestSignal(req));
          result = await printViaUSB(testData, osPrinterName(printer), getHttpRequestSignal(req));
          invalidatePrinterDetectCache();
          break;
        case 'webusb':
          // WebUSB is handled entirely in the browser; return the bytes for the frontend to send
          return res.json({
            success: true,
            webusb: true,
            printerName: printer.name,
            bytes: Array.from(testData),
          });
      }

      // A network printer that answers with a fault that drops bytes did not print.
      const cause = await testPrintCause(printer, getHttpRequestSignal(req));

      if (result.ok && !isPhysicalFault(cause)) {
        res.json({ success: true });
      } else {
        // Surface the specific printer failure reason rather than a generic message.
        res.status(502).json({
          error: result.detail || 'Printer did not respond or print failed',
          detail: result.detail,
          failure_class: testPrintFailureClass(result, cause),
          cause,
        });
      }
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// POST /api/printers/:id/test-buzzer — sound the buzzer without paper; unsaved form values may override
router.post(
  '/:id/test-buzzer',
  requirePermission('printers.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    const printer = getDatabase()
      .prepare('SELECT * FROM printers WHERE id = ?')
      .get(req.params.id) as any;
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    const body = req.body ?? {};
    if (
      body.beep_before_print !== undefined &&
      !(PRINTER_BEEP_MODES as readonly unknown[]).includes(body.beep_before_print)
    )
      return res.status(400).json({ error: 'Unknown beep_before_print' });
    if (body.beep_count !== undefined && ![1, 2].includes(body.beep_count))
      return res.status(400).json({ error: 'Unknown beep_count' });
    const patternId = body.beep_pattern ?? null;
    if (patternId !== null && !findBuzzerPattern(patternId))
      return res.status(400).json({ error: 'Unknown beep_pattern' });
    const target = {
      ...printer,
      beep_before_print: body.beep_before_print ?? printer.beep_before_print,
      beep_count: body.beep_count ?? printer.beep_count,
      beep_pattern: patternId,
    };
    const result = await testPrinterBuzzer(target, patternId);
    const durationMs = patternId ? buzzerPatternDurationMs(findBuzzerPattern(patternId)!) : 0;
    if (!result.ok)
      return res
        .status(result.support === 'none' ? 409 : 502)
        .json({ error: result.detail, support: result.support });
    res.json({
      success: true,
      support: result.support,
      duration_ms: result.support === 'pattern' ? durationMs : 0,
    });
  }),
);

// POST /api/printers/:id/test-buzzer/stop — stop a rhythm that is still playing
router.post(
  '/:id/test-buzzer/stop',
  requirePermission('printers.manage'),
  (req: Request, res: Response) => {
    const printer = getDatabase()
      .prepare('SELECT * FROM printers WHERE id = ?')
      .get(req.params.id) as any;
    if (!printer) return res.status(404).json({ error: 'Printer not found' });
    res.json({ success: true, stopped: stopPrinterBuzzer(printer) });
  },
);

// POST /api/printers/kick-drawer — send a cash drawer pulse to the default/active printer
router.post(
  '/kick-drawer',
  requirePermission('cash.movements.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const actorUser = (req as Request & { user?: { userId?: string; role?: string } }).user;
      const actorUserId = String(actorUser?.userId || '');
      const actorRole = String(actorUser?.role || '');
      const hasOpenShift =
        Boolean(getOpenSession(db, actorUserId)) ||
        ((actorRole === 'owner' || actorRole === 'manager') && listOpenSessions(db).length > 0);
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      let ownerOverride: VerifiedOwnerCashOverride | null = null;
      if (!hasOpenShift) {
        const overrideRequest = readOwnerCashOverride(req.body);
        if (!overrideRequest) {
          return res.status(409).json({ error: 'open_cash_shift_required' });
        }
        try {
          ownerOverride = await verifyOwnerCashOverride(db, overrideRequest, {
            clientIp,
            actorUserId,
            action: 'drawer_kick',
          });
        } catch (error: any) {
          return res
            .status(error.statusCode || 500)
            .json({ error: error.diagnosticCode || 'Internal server error' });
        }
      }
      const recordOverride = () => {
        if (!ownerOverride) return;
        recordOwnerCashOverrideUse(db, ownerOverride, {
          action: 'drawer_kick',
          actorUserId,
          clientIp,
          blockedBy: 'open_cash_shift_required',
        });
      };
      const printer = getDefaultPrinter(db);

      const drawerPulseBytes = Buffer.from([0x1b, 0x70, 0x00, 0x19, 0xfa]);

      if (!printer) {
        return res.status(404).json({ error: 'No printer configured for cash drawer kick' });
      }

      let result: { ok: boolean; detail?: string } = { ok: false };

      switch (printer.connection_type) {
        case 'network':
          if (!printer.ip_address)
            return res.status(400).json({ error: 'No IP address configured' });
          result = await printViaNetwork(
            printer.ip_address,
            printer.port || 9100,
            drawerPulseBytes,
            getHttpRequestSignal(req),
          );
          break;
        case 'usb':
          result = await printViaUSB(
            drawerPulseBytes,
            osPrinterName(printer),
            getHttpRequestSignal(req),
          );
          break;
        case 'webusb':
          recordOverride();
          return res.json({
            success: true,
            webusb: true,
            bytes: Array.from(drawerPulseBytes),
            printerName: printer.name,
          });
        default:
          return res.status(400).json({ error: 'Unsupported printer connection type' });
      }

      if (result.ok) {
        recordOverride();
        res.json({ success: true });
      } else {
        console.error(
          '[Printer] Cash drawer kick failed:',
          result.detail || 'Printer did not respond',
        );
        res.status(502).json({ error: 'Cash drawer kick failed' });
      }
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// POST /api/printers/test-active — send a test print job to the default/active printer
router.post(
  '/test-active',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const printer = getDefaultPrinter(db);

      if (!printer) return res.status(404).json({ error: 'No default printer configured' });

      const timezone = tenantSettingValue(db, 'timezone');
      if (!timezone) return res.status(409).json({ error: 'regional_not_configured' });

      const profile = resolvePrinterProfile(printer);
      const capabilities = capabilitiesForPrinter(
        profile,
        printer.paper_width || profile.defaultPaperWidth,
      );
      const testData = await renderTestPage(
        printer.paper_width || profile.defaultPaperWidth,
        profile.cutMode,
        tenantLanguage(db),
        timezone,
        capabilities,
      );
      let result: { ok: boolean; detail?: string; failureClass?: string } = { ok: false };

      switch (printer.connection_type) {
        case 'network':
          if (!printer.ip_address)
            return res.status(400).json({ error: 'No IP address configured' });
          await soundPrinterBeep(printer, getHttpRequestSignal(req));
          result = await printViaNetwork(
            printer.ip_address,
            printer.port || 9100,
            testData,
            getHttpRequestSignal(req),
          );
          break;
        case 'usb':
          await soundPrinterBeep(printer, getHttpRequestSignal(req));
          result = await printViaUSB(testData, osPrinterName(printer), getHttpRequestSignal(req));
          invalidatePrinterDetectCache();
          break;
        case 'webusb':
          return res.json({
            success: true,
            webusb: true,
            bytes: Array.from(testData),
            printerName: printer.name,
          });
        default:
          return res.status(400).json({ error: 'Unsupported printer connection type' });
      }

      const cause = await testPrintCause(printer, getHttpRequestSignal(req));

      if (result.ok && !isPhysicalFault(cause)) {
        res.json({ success: true });
      } else {
        console.error(
          '[Printer] Active test print failed:',
          result.detail || cause || 'Printer did not respond or print failed',
        );
        res.status(502).json({
          error: 'Test print failed',
          failure_class: testPrintFailureClass(result, cause),
          cause,
        });
      }
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// POST /api/printers/print-menu — print a filtered catalog using the configured printer.
router.post(
  '/print-menu',
  requirePermission('catalog.view'),
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: 'Request body must be an object' });
      }
      const body = req.body;
      for (const key of [
        'includeInactive',
        'includeOutOfStock',
        'includeHidden',
        'includeDescriptions',
        'includeModifiers',
      ] as const) {
        if (body[key] !== undefined && typeof body[key] !== 'boolean') {
          return res.status(400).json({ error: `${key} must be a boolean` });
        }
      }
      if (body.paperWidth !== undefined && body.paperWidth !== 58 && body.paperWidth !== 80) {
        return res.status(400).json({ error: 'paperWidth must be 58 or 80' });
      }
      if (body.printerId !== undefined && typeof body.printerId !== 'string') {
        return res.status(400).json({ error: 'printerId must be a string' });
      }

      const db = getDatabase();
      const categories = (
        db
          .prepare(`
      SELECT id, name, parent_id, is_active, sort_order
      FROM categories
      WHERE deleted_at IS NULL
      ORDER BY sort_order, name
    `)
          .all() as Array<{
          id: string | number;
          name: string | null;
          parent_id: string | number | null;
          is_active: number;
          sort_order: number | null;
        }>
      ).map((category) => ({
        id: String(category.id),
        name: String(category.name ?? ''),
        parentId:
          category.parent_id !== null && category.parent_id !== undefined
            ? String(category.parent_id)
            : null,
        isActive: category.is_active === 1,
        sortOrder: Number(category.sort_order) || 0,
      }));
      const productRows = db
        .prepare(`
      SELECT p.id, p.description, p.category_id, p.name, p.price, p.is_active, p.track_inventory, p.stock_quantity, p.sort_order
      FROM products p
      WHERE p.deleted_at IS NULL
      ORDER BY p.sort_order, p.name
    `)
        .all() as Array<{
        id: string;
        description: string | null;
        category_id: string | number | null;
        name: string | null;
        price: number | null;
        is_active: number;
        track_inventory: number;
        stock_quantity: number | null;
        sort_order: number | null;
      }>;
      // Sale rows need active variants even when add-on modifiers are off, so the
      // relation loader always runs.
      const relations = loadProductRelationsBatch(db, productRows);
      const products = productRows.flatMap((product) => {
        const base = {
          description: product.description,
          modifiers: (relations.get(product.id)?.addon_groups || []).map(
            (group: { name: string; addons: { name: string; price: number }[] }) => ({
              name: group.name,
              options: group.addons.map((addon) => ({ name: addon.name, price: addon.price })),
            }),
          ),
          categoryId: typeof product.category_id === 'string' ? product.category_id : null,
          name: String(product.name ?? ''),
          price: Number(product.price),
          isActive: product.is_active === 1,
          trackInventory: product.track_inventory === 1,
          stockQuantity: Number(product.stock_quantity) || 0,
          sortOrder: Number(product.sort_order) || 0,
        };
        // The relation loader returns only active variants, so an empty list means
        // the parent row is the only sellable form the backend offers.
        const variants = (relations.get(product.id)?.variants || []) as Array<
          Record<string, unknown>
        >;
        if (variants.length === 0) return [base];
        return variants.map((variant, variantIndex) => ({
          ...base,
          name: `${base.name} (${String(variant.name ?? '')})`,
          // The loader returns variants in catalog order; the minor key keeps that
          // order inside the parent's slot in the document's flat, sorted row list.
          sortOrder: base.sortOrder + (variantIndex + 1) / (variants.length + 1),
          price: Number(variant.price),
          isActive: base.isActive && variant.is_active === 1,
          // Mirrors POS gating: a variant that links to a recipe ingredient never
          // sells from its own pool, so that pool cannot advertise it as sold out.
          trackInventory: variant.inventory_product_id ? false : variant.track_inventory === 1,
          stockQuantity: Number(variant.stock_quantity) || 0,
        }));
      });
      const settings = Object.fromEntries(
        (
          db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
        ).map((row) => [row.key, row.value]),
      ) as Record<string, string>;
      const regional = resolveRegionalSnapshot(settings);
      const menu = buildMenuDocument(categories, products, {
        includeInactive: body.includeInactive,
        includeOutOfStock: body.includeOutOfStock,
        includeHidden: body.includeHidden,
        includeDescriptions: body.includeDescriptions,
        includeModifiers: body.includeModifiers,
        businessName: settings.business_name || 'Store',
        printedAt: formatDateForTenant(
          clockNow(),
          regional.country,
          regional.timezone,
          regional.preferences,
          {
            dateStyle: 'medium',
            timeStyle: 'short',
          },
        ),
        baseDirection: detectPrintLanguageDirection(settings.language || 'en'),
        formatPrice: (price) =>
          formatCurrencyForTenant(price, regional.country, regional.currency, regional.preferences),
      });
      if (menu.itemCount === 0) {
        return res
          .status(422)
          .json({ error: 'No products match the selected criteria', code: 'no_products_to_print' });
      }

      // An explicit printerId comes from the print dialog's printer picker;
      // without one the configured default keeps deciding.
      let printer: { name?: string; paper_width?: string; connection_type?: string } | undefined;
      if (body.printerId !== undefined) {
        printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(String(body.printerId)) as
          | { name?: string; paper_width?: string; connection_type?: string }
          | undefined;
        if (!printer) {
          return res.status(404).json({ error: 'Printer not found', code: 'printer_not_found' });
        }
      } else {
        const defaultPrinter = db
          .prepare(`
        SELECT * FROM printers
        WHERE is_default = 1
        ORDER BY name
        LIMIT 1
      `)
          .get() as { name?: string; paper_width?: string; connection_type?: string } | undefined;
        printer = (defaultPrinter ||
          db
            .prepare(`
        SELECT * FROM printers
        WHERE connection_type != 'webusb'
        ORDER BY name
        LIMIT 1
      `)
            .get() ||
          db
            .prepare(`
        SELECT * FROM printers
        WHERE connection_type = 'webusb'
        ORDER BY name
        LIMIT 1
      `)
            .get()) as
          | { name?: string; paper_width?: string; connection_type?: string }
          | undefined;
      }
      if (!printer) {
        return res
          .status(400)
          .json({ error: 'No default printer configured', code: 'printer_not_configured' });
      }
      const targetPrinter =
        body.paperWidth === undefined
          ? printer
          : { ...printer, paper_width: body.paperWidth === 58 ? 'cols-32' : 'cols-42' };
      const result = await printMenuDocument(
        menu,
        getHttpRequestSignal(req),
        targetPrinter,
        settings.language || 'en',
      );
      if (!result.ok) {
        return res.status(502).json({
          error: result.detail || 'Menu print failed',
          detail: result.detail,
          warnings: result.warnings,
        });
      }
      if (result.connection_type === 'webusb') {
        return res.json({
          success: true,
          webusb: true,
          bytes: Array.from(result.bytes || []),
          printerName: printer.name,
          warnings: result.warnings || [],
        });
      }
      return res.json({
        success: true,
        printerName: printer.name,
        warnings: result.warnings || [],
      });
    } catch (error) {
      res.locals.postHogError = error;
      if (error instanceof RegionalNotConfiguredError) {
        return res.status(409).json({ error: 'regional_not_configured' });
      }
      console.error('[Print Menu] Error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// POST /api/printers/print-bill — print bill via backend (desktop app).
// `sales` gets the server role past this gate; the setting check below decides if it's actually allowed.
router.post(
  '/print-bill',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    const authUser = (req as any).user;
    if (authUser?.role === 'server' && !isServerBillPrintingEnabled()) {
      return res.status(403).json({
        error:
          'Bill printing is disabled for the server role. An owner or manager can enable it in Settings.',
        code: 'BILL_PRINTING_DISABLED',
      });
    }
    let staffPrintLocked = false;
    try {
      const { billId, orderId, useUnicode = false, isReprint = false, preview = false } = req.body;
      // Renderer's global "Arabic/Persian shaping" setting (#437). Only an
      // explicit boolean overrides the printer profile's declared capability.
      const arabicShapingOverride =
        typeof req.body?.arabicShaping === 'boolean' ? req.body.arabicShaping : undefined;
      console.log('[Print Bill] Request received', { useUnicode, isReprint, preview });

      if (!billId && !orderId) {
        console.log('[Print Bill] Rejected: missing bill or order reference');
        return res.status(400).json({ error: 'billId or orderId is required' });
      }
      if (billId && orderId) {
        console.log('[Print Bill] Rejected: conflicting bill and order references');
        return res.status(400).json({ error: 'Provide either billId or orderId, not both' });
      }

      const db = getDatabase();
      const staffPrintOnce =
        preview !== true && (req.body.staffPrintOnce === true || authUser?.role === 'server');
      const staffOrderId = staffPrintOnce
        ? Number(
            orderId ??
              (
                db.prepare('SELECT order_id FROM bills WHERE id = ?').get(billId) as
                  | { order_id: number }
                  | undefined
              )?.order_id,
          )
        : null;
      if (staffOrderId !== null) {
        if (!Number.isSafeInteger(staffOrderId) || staffOrderId <= 0) {
          return res.status(400).json({ error: 'A valid order reference is required' });
        }
        if (isStaffBillPrintLocked(db, staffOrderId)) {
          return res.status(409).json({ code: 'BILL_ALREADY_PRINTED' });
        }
      }
      if (billId ? billHasWeightPending(db, billId) : orderHasWeightPending(db, orderId)) {
        return sendWeightPendingError(res);
      }
      if (req.body.requireServedConfirmation === true) {
        const target = (
          billId
            ? db.prepare('SELECT order_id AS id FROM bills WHERE id = ?').get(billId)
            : db.prepare('SELECT id FROM orders WHERE id = ?').get(orderId)
        ) as { id: number } | undefined;
        if (!target) {
          return res.status(404).json({ error: billId ? 'Bill not found' : 'Order not found' });
        }
        const { hasLiveItems, hasUnconfirmedItems } = getOrderServeConfirmation(db, target.id);
        if (!hasLiveItems || hasUnconfirmedItems) {
          return res.status(409).json({
            error: 'Confirm every item is served before printing the bill',
            code: 'served_unconfirmed',
          });
        }
      }
      let printer = (resolveStaffBillPrinter(db, authUser?.userId) ??
        db
          .prepare(
            `SELECT * FROM printers
       WHERE connection_type != 'webusb'
       ORDER BY is_default DESC, name
       LIMIT 1`,
          )
          .get()) as { id?: unknown; name?: unknown; paper_width?: unknown } | undefined;
      console.log(
        '[Print Bill] Resolved printer:',
        printer ? { id: printer.id, name: printer.name } : undefined,
      );

      if (!printer && preview === true) {
        printer = { id: 0, name: 'Default 80mm Preview', paper_width: '80mm' };
      }

      if (!printer) {
        console.log('[Print Bill] Error: No default printer');
        return res
          .status(400)
          .json({ error: 'No default printer configured. Add a printer in Settings.' });
      }

      // A printed bill carries its real bill number, so printing an order without one opens its
      // unpaid bill; payment then settles that same bill. A preview only synthesizes one.
      let bill: any;
      if (billId) {
        bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId);
        if (!bill) {
          console.log('[Print Bill] Error: Bill not found');
          return res.status(404).json({ error: 'Bill not found' });
        }
      } else {
        bill = db.prepare('SELECT b.* FROM bills b WHERE b.order_id = ?').get(orderId);
        if (!bill && preview !== true) {
          const status = (
            db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId) as
              | { status?: string }
              | undefined
          )?.status;
          if (status && !BILL_PRINT_CLOSED_ORDER_STATUSES.has(status)) {
            bill = withTxn(() => createOrSyncBillForOrder(db, Number(orderId)));
          }
        }
      }

      let order: any;
      if (bill) {
        order = db.prepare('SELECT * FROM orders WHERE id = ?').get(bill.order_id);
        if (!order) {
          console.log('[Print Bill] Rejected: order not found');
          return res.status(404).json({ error: 'Order not found' });
        }
        order.items = getOrderWithItems(db, Number(bill.order_id), Number(bill.id))?.items || [];
      } else {
        order = getOrderWithItems(db, Number(orderId));
        if (!order) {
          console.log('[Print Bill] Rejected: order not found');
          return res.status(404).json({ error: 'Order not found' });
        }
        bill = {
          id: 0,
          bill_number: order.order_number,
          order_id: order.id,
          customer_id: order.customer_id,
          subtotal: order.subtotal,
          tax_amount: order.tax_amount,
          tax_breakdown: order.tax_breakdown,
          tax_snapshot: order.tax_snapshot,
          discount_amount: order.discount_amount || 0,
          discount_type: order.discount_type || null,
          discount_value: order.discount_value || null,
          discount_reason: order.discount_reason || null,
          service_charge: order.service_charge || 0,
          delivery_charge: order.delivery_charge || 0,
          packaging_charge: order.packaging_charge || 0,
          round_off: order.round_off || 0,
          total: order.total,
          paid_amount: 0,
          balance: order.total,
          payment_status: 'unpaid',
          payment_details: null,
        };
      }

      // Fetch table info
      if (order.table_id && !order.table) {
        const table: any = db.prepare('SELECT * FROM tables WHERE id = ?').get(order.table_id);
        if (table) {
          order.table = { name: table.number };
        }
      }

      // Fetch business settings for bill template
      const settingsRows = db.prepare('SELECT key, value FROM settings').all() as {
        key: string;
        value: string;
      }[];
      const settings: Record<string, string> = Object.fromEntries(
        settingsRows.map((r) => [r.key, r.value]),
      );

      // Customer + loyalty context, only relevant when the bill is tied to a customer
      let customer: any = null;
      let pointsEarned = 0;
      let pointsRedeemed = 0;
      let pointsBalance: number | null = null;
      if (bill.customer_id) {
        customer = db
          .prepare('SELECT name, phone, country_code FROM customers WHERE id = ?')
          .get(bill.customer_id);

        const earned = db
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE bill_id = ? AND type = 'credit'`,
          )
          .get(bill.id) as { total: number };
        pointsEarned = earned.total;

        const redeemed = db
          .prepare(
            `SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE bill_id = ? AND type = 'debit'`,
          )
          .get(bill.id) as { total: number };
        pointsRedeemed = redeemed.total;

        if (['true', '1'].includes(settings.loyalty_enabled || '')) {
          const credits = db
            .prepare(
              `SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE customer_id = ? AND type = 'credit'`,
            )
            .get(bill.customer_id) as { total: number };
          const debits = db
            .prepare(
              `SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger WHERE customer_id = ? AND type = 'debit'`,
            )
            .get(bill.customer_id) as { total: number };
          pointsBalance = Math.max(0, credits.total - debits.total);
        }
      }

      const country = settings.country || '';
      const currency = resolveTenantCurrency(settings.currency, country);
      const business = {
        name: settings.business_name || '',
        address: settings.business_address || '',
        phone: formatPhoneLocal(settings.business_phone, country),
        taxRegistrationNumber: settings.tax_registration_number || '',
        currency,
        // CLDR-derived only — a stored currency_symbol setting is not an input
        // (docs/reference/product-invariants.md: no per-store override of a snapshot value).
        currency_symbol: getCurrencySymbol(currency, getCountryByCode(country)?.locale) || currency,
        country,
        instagram_handle: settings.instagram_handle || '',
        customer_name: customer?.name || '',
        customer_phone: customer?.phone
          ? customer.country_code && !customer.phone.startsWith(customer.country_code)
            ? `${customer.country_code} ${customer.phone}`
            : customer.phone
          : '',
        // One shared rule, so the receipt and the slip cannot disagree.
        show_customer_phone: shouldShowCustomerNumber({
          showOnReceipts: settings.bill_show_customer_phone !== 'false',
          alwaysForDeliveryOrders: settings.bill_delivery_show_customer_phone_always !== 'false',
          orderType: String(order?.type ?? ''),
        }),
        points_earned: pointsEarned,
        points_redeemed: pointsRedeemed,
        points_balance: pointsBalance,
        trim_decimals: settings.printer_trim_decimals === 'true',
        hide_currency_symbol: Number(settings.bill_hide_currency_symbol) > 0,
        header_layout: settings.bill_header_layout || '',
        timezone: settings.timezone || '',
        show_name: settings.bill_show_name !== 'false',
        show_address: settings.bill_show_address !== 'false',
        show_phone: settings.bill_show_phone !== 'false',
        show_tax_id: settings.bill_show_tax_id === 'true',
        show_tax_breakdown: settings.bill_show_tax_breakdown !== 'false',
        show_customer_name: settings.bill_show_customer_name !== 'false',
        show_table_number: settings.bill_show_table_number !== 'false',
        show_large_order_number: settings.bill_show_large_order_number !== 'false',
        show_logo: settings.bill_show_logo === 'true',
        receipt_logo: settings.receipt_logo || '',
        receipt_logo_raster: settings.receipt_logo_raster || '',
        receipt_logo_size: settings.bill_logo_size || '',
        receipt_logo_offset_mm: settings.bill_logo_offset_mm || '',
        receipt_logo_width_mm: settings.bill_logo_width_mm || '',
        receipt_logo_height_mm: settings.bill_logo_height_mm || '',
        footer_note: settings.bill_footer_message || '',
      };
      const billTemplate = settings.bill_template;
      // Resolves primary and optional secondary receipt languages from tenant policy.
      const receiptLanguages =
        req.body.receiptLanguage === 'en'
          ? { primary: 'en' as const, additional: undefined }
          : resolveTenantReceiptLanguages(db);
      if (req.body.receiptLanguage === 'en') {
        order.items = translateOrderMenuItems(db, order.items || [], 'en').items;
      }
      console.log('[Print Bill] Preparing receipt', { template: billTemplate || 'classic' });

      if (preview === true) {
        // Previews and prints share the same document formatting pipeline.
        const prepared = prepareReceipt(
          order,
          bill,
          business,
          billTemplate || 'classic',
          useUnicode,
          isReprint,
          arabicShapingOverride,
          receiptLanguages.primary,
          receiptLanguages.additional,
        );
        return res.json({
          success: true,
          preview: true,
          columns: prepared.columns,
          printer: { id: prepared.printer.id, name: prepared.printer.name },
          text: escPosToText(prepared.data),
          escpos_base64: prepared.data.toString('base64'),
          warnings: prepared.warnings,
        });
      }

      if (staffOrderId !== null) {
        if (!bill.id) return res.status(409).json({ error: 'No invoice to print for this order' });
        if (!claimStaffBillPrint(db, staffOrderId, bill.id, authUser.userId)) {
          return res.status(409).json({ code: 'BILL_ALREADY_PRINTED' });
        }
        staffPrintLocked = true;
      }

      // Use existing printReceipt function with template support
      console.log('[Print Bill] Calling printReceipt...');
      const result = await printReceiptDetailed(
        order,
        bill,
        business,
        billTemplate || 'classic',
        useUnicode,
        isReprint,
        getHttpRequestSignal(req),
        arabicShapingOverride,
        receiptLanguages.primary,
        receiptLanguages.additional,
      );
      console.log('[Print Bill] Print completed', {
        ok: result.ok,
        code: result.code,
        correlation_id: result.correlationId,
        stage: result.stage,
        failure_class: result.failureClass,
        warning_count: result.warnings?.length || 0,
      });

      if (result.ok) {
        if (orderId && bill.id) {
          const printedAt = now();
          db.prepare('UPDATE bills SET printed_at = ?, updated_at = ? WHERE id = ?').run(
            printedAt,
            printedAt,
            bill.id,
          );
        }
        res.json({
          success: true,
          ...(bill.id && { bill_number: bill.bill_number }),
          warnings: result.warnings || [],
        });
      } else {
        const rawConnectionType = (printer as { connection_type?: unknown } | null | undefined)
          ?.connection_type;
        const connectionType =
          rawConnectionType === 'network' ||
          rawConnectionType === 'usb' ||
          rawConnectionType === 'webusb'
            ? rawConnectionType
            : 'unknown';
        res.status(502).json({
          ...(staffPrintLocked && { staff_print_locked: true }),
          error: result.detail || 'Print failed. Check printer connection and settings.',
          detail: result.detail,
          failure_class: result.failureClass,
          connection_type: connectionType,
          code: result.code,
          correlation_id: result.correlationId,
          stage: result.stage,
          warnings: result.warnings || [],
        });
      }
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[Print Bill] Error:', error);
      console.error('[API] Internal error:', error);
      res.status(500).json({
        error: 'Internal server error',
        ...(staffPrintLocked && { staff_print_locked: true }),
      });
    }
  }),
);

/** Bills and receipts print at the bills station the staff member is assigned to, if any. */
export function resolveStaffBillPrinter(db: any, userId: unknown): unknown {
  if (typeof userId !== 'string' || !userId) return undefined;
  return db
    .prepare(
      `SELECT p.* FROM station_users su
       JOIN kitchen_stations ks ON ks.id = su.station_id
       JOIN printers p ON p.id = ks.printer_id
       WHERE su.user_id = ? AND ks.is_active = 1 AND ks.prints_bills = 1
         AND p.connection_type != 'webusb'
       ORDER BY ks.sort_order, ks.name
       LIMIT 1`,
    )
    .get(userId);
}

// Routes items to kitchen stations by category, falling back to default kitchen.
// A KDS-only station keeps its items (kdsOnly) so callers print no ticket for them.
export function routeItemsToStations(
  db: any,
  orderItems: any[],
): { stationName: string; printer: any; items: any[]; kdsOnly?: boolean }[] {
  const rawStations = db
    .prepare(
      `SELECT * FROM kitchen_stations WHERE is_active = 1 AND (printer_id IS NOT NULL OR kds_only = 1)`,
    )
    .all() as any[];

  const stations = rawStations
    .map((s) => {
      let categoryIds: string[] = [];
      let validCategories = true;
      if (s.category_ids != null && String(s.category_ids).trim() !== '') {
        try {
          const parsed = JSON.parse(s.category_ids);
          if (Array.isArray(parsed)) {
            categoryIds = parsed.filter((id) => id != null && String(id).trim() !== '').map(String);
          } else {
            validCategories = false;
          }
        } catch {
          validCategories = false;
        }
      }
      const kdsOnly = s.kds_only === 1;
      const printer = kdsOnly
        ? null
        : db
            .prepare(
              `SELECT * FROM printers
         WHERE id = ? AND connection_type != 'webusb'`,
            )
            .get(s.printer_id);
      return { ...s, categoryIds, validCategories, printer, kdsOnly };
    })
    .filter((s) => s.validCategories && (s.kdsOnly || s.printer));

  if (stations.length === 0) {
    return [{ stationName: 'Kitchen', printer: null, items: orderItems }];
  }

  const restrictedStations = stations.filter((s) => s.categoryIds.length > 0);
  const unrestrictedStation = stations.find(
    (s) => s.categoryIds.length === 0 && s.all_categories !== 0,
  );

  const groups = new Map<
    string,
    { stationName: string; printer: any; items: any[]; kdsOnly?: boolean }
  >();
  const unrouted: any[] = [];

  for (const item of orderItems) {
    const product: any = item.product_id
      ? db
          .prepare(
            'SELECT p.category_id, c.parent_id FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?',
          )
          .get(item.product_id)
      : null;
    const categoryId = product?.category_id != null ? String(product.category_id) : null;
    const parentId = product?.parent_id != null ? String(product.parent_id) : null;
    const matched =
      (categoryId
        ? restrictedStations.find((s) => s.categoryIds.includes(categoryId))
        : undefined) ??
      (parentId ? restrictedStations.find((s) => s.categoryIds.includes(parentId)) : undefined) ??
      unrestrictedStation;
    if (matched) {
      if (!groups.has(matched.id)) {
        groups.set(matched.id, {
          stationName: matched.name,
          printer: matched.printer,
          items: [],
          ...(matched.kdsOnly ? { kdsOnly: true } : {}),
        });
      }
      groups.get(matched.id)!.items.push(item);
    } else {
      unrouted.push(item);
    }
  }

  const result = Array.from(groups.values());
  if (unrouted.length > 0) {
    result.push({ stationName: 'Kitchen', printer: null, items: unrouted });
  }
  return result;
}

// DELETE /api/printers/unprinted-kots/:id — staff handled the missing ticket another way.
router.delete(
  '/unprinted-kots/:id',
  requirePermission('printing.execute'),
  (req: Request, res: Response) => {
    if (!dismissUnprintedKot(String(req.params.id))) {
      return res.status(404).json({ error: 'Unprinted ticket not found' });
    }
    res.json({ success: true });
  },
);

// POST /api/printers/print-kot — print KOT via backend (desktop app).
// Uses `sales` so the waiter terminal's "server" role can print its own orders.
router.post(
  '/print-kot',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    const outcome = await printOrderKot(req.body ?? {}, getHttpRequestSignal(req));
    if (outcome.error !== undefined) res.locals.postHogError = outcome.error;
    res.status(outcome.status).json(outcome.body);
  }),
);

/** Prints an order's kitchen tickets and keeps track of any station whose ticket failed. */
export async function printOrderKot(
  body: Record<string, any>,
  signal?: AbortSignal,
): Promise<{ status: number; body: Record<string, unknown>; error?: unknown }> {
  // Enforce master KOT printing toggle for all automatic and manual print requests.
  if (!isKotPrintingEnabled()) {
    return {
      status: 403,
      body: {
        error: 'KOT printing is disabled for this business',
        code: 'KOT_PRINTING_DISABLED',
      },
    };
  }
  try {
    const { orderId, stationName, items, useUnicode = false } = body;
    // Global text shaping setting; explicit boolean overrides printer profile capability.
    const arabicShapingOverride =
      typeof body.arabicShaping === 'boolean' ? body.arabicShaping : undefined;

    if (!orderId) {
      return { status: 400, body: { error: 'orderId is required' } };
    }

    const db = getDatabase();
    const order: any = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId);
    if (order?.release_status && order.release_status !== 'released') {
      return {
        status: 409,
        body: {
          error: 'Cannot print KOT for a scheduled order before it is released to the kitchen',
        },
      };
    }

    if (!order) {
      return { status: 404, body: { error: 'Order not found' } };
    }

    const kotLanguage = resolveTenantKotLanguage(db);

    // Fetch order items from database
    const orderItems: any[] = getEffectiveOrderItems(db, orderId);

    // Fetch table/customer info if available so backend KOT metadata matches
    // the browser and WebUSB paths.
    if (order.table_id) {
      const table: any = db.prepare('SELECT * FROM tables WHERE id = ?').get(order.table_id);
      if (table) {
        order.table = { name: table.number };
      }
    }
    if (order.customer_id) {
      const customer = db
        .prepare('SELECT name FROM customers WHERE id = ?')
        .get(order.customer_id) as { name: string } | null;
      if (customer) order.customer = { name: customer.name };
    }

    // Specific station prints one ticket; unassigned item overrides route by station.
    let success = true;
    const warnings: NonNullable<Awaited<ReturnType<typeof printKOTDetailed>>['warnings']> = [];
    let failure: Awaited<ReturnType<typeof printKOTDetailed>> | null = null;
    const retryStation = typeof body.retryStation === 'string' ? body.retryStation : null;
    // A reprint covers only the items whose ticket failed; the rest already came out.
    const retryEntry = retryStation ? findUnprintedKot(order.id, retryStation) : undefined;
    const retryIds = retryEntry?.item_ids.length ? new Set(retryEntry.item_ids) : null;
    // Stored rows carry the chosen size and options, so a caller's slimmer copy of an item prints the same.
    const storedById = new Map(orderItems.map((item: any) => [String(item?.id), item]));
    const requestedItems = Array.isArray(items)
      ? items.map((item: any) => storedById.get(String(item?.id)) ?? item)
      : orderItems;
    const kotSourceItems = requestedItems.filter(
      (item: any) =>
        isKitchenItem(item) &&
        isKotItemPending(item?.status) &&
        (!retryIds || retryIds.has(Number(item?.id))),
    );

    if (kotSourceItems.length === 0) {
      return { status: 200, body: { success: true, skipped: true, warnings: [] } };
    }
    const printer = db
      .prepare(
        `SELECT * FROM printers
       WHERE connection_type != 'webusb'
       ORDER BY is_default DESC, name
       LIMIT 1`,
      )
      .get();

    if (!printer) {
      return {
        status: 400,
        body: { error: 'No default printer configured. Add a printer in Settings.' },
      };
    }

    order.show_large_order_number =
      tenantSettingValue(db, 'bill_show_large_order_number') !== 'false';

    const tickets = (ticketItems: any[], ticketPrinter: any) => {
      const layout = printerKotLayout(ticketPrinter);
      if (layout === 'combined' || ticketItems.length < 2) return [ticketItems];
      const singles = ticketItems.map((item) => [item]);
      return layout === 'both' ? [...singles, ticketItems] : singles;
    };
    type StationOutcome = {
      failure: Awaited<ReturnType<typeof printKOTDetailed>> | null;
      failedIds: number[];
      printedIds: number[];
      printer: any;
    };
    const stationOutcomes = new Map<string, StationOutcome>();
    const noteTicket = (
      station: string,
      ticketItems: any[],
      ticketPrinter: any,
      result: Awaited<ReturnType<typeof printKOTDetailed>>,
    ) => {
      const outcome = stationOutcomes.get(station) ?? {
        failure: null,
        failedIds: [],
        printedIds: [],
        printer: ticketPrinter,
      };
      const ids = ticketItems.map((item) => Number(item?.id)).filter(Number.isFinite);
      if (result.ok) {
        outcome.printedIds.push(...ids);
        recordPrintedKot(Number(order.id), station, ids);
      } else {
        outcome.failure ??= result;
        outcome.failedIds.push(...ids);
      }
      stationOutcomes.set(station, outcome);
    };

    if (stationName) {
      const station = stationName || 'Kitchen';
      for (const ticket of kotSourceItems.length > 0 ? tickets(kotSourceItems, printer) : []) {
        const result = await printKOTDetailed(
          order,
          ticket,
          station,
          useUnicode,
          undefined,
          signal,
          arabicShapingOverride,
          kotLanguage,
        );
        noteTicket(station, ticket, printer, result);
        success = success && result.ok;
        warnings.push(...(result.warnings || []));
        if (!result.ok && !failure) failure = result;
      }
    } else {
      const groups = routeItemsToStations(db, kotSourceItems).filter(
        (g) =>
          g.items.length > 0 && !g.kdsOnly && (!retryStation || g.stationName === retryStation),
      );
      for (const group of groups.flatMap((g) =>
        tickets(g.items, g.printer || printer).map((items) => ({ ...g, items })),
      )) {
        const result = await printKOTDetailed(
          order,
          group.items,
          group.stationName,
          useUnicode,
          group.printer || undefined,
          signal,
          arabicShapingOverride,
          kotLanguage,
        );
        noteTicket(group.stationName, group.items, group.printer || printer, result);
        success = success && result.ok;
        warnings.push(...(result.warnings || []));
        if (!result.ok && !failure) failure = result;
      }
    }

    for (const [station, outcome] of stationOutcomes) {
      if (outcome.printedIds.length > 0) {
        clearUnprintedKot(order.id, station, outcome.printedIds);
        if (!retryStation) {
          const printedKey = [...outcome.printedIds].sort((a, b) => a - b).join(',');
          announceKotOnPrinter(outcome.printer, `kot:${order.id}:${station}:${printedKey}`);
        }
      }
      if (outcome.failure) {
        recordUnprintedKot({
          orderId: order.id,
          orderNumber: order.order_number,
          table: order.table?.name ?? null,
          station,
          detail: outcome.failure.detail ?? null,
          failureClass: outcome.failure.failureClass ?? null,
          itemIds: outcome.failedIds,
          printer:
            outcome.printer?.connection_type === 'network' && outcome.printer.ip_address
              ? {
                  ip: String(outcome.printer.ip_address),
                  port: Number(outcome.printer.port) || 9100,
                }
              : null,
        });
      }
    }
    // Nothing left to print for a reprinted entry (the kitchen started those items) settles it.
    if (retryEntry && success && kotSourceItems.length === 0) {
      clearUnprintedKot(order.id, retryEntry.station);
    }

    if (success) {
      return { status: 200, body: { success: true, warnings } };
    } else {
      const failedPrinter = [...stationOutcomes.values()].find(
        (outcome) => outcome.failure,
      )?.printer;
      const connectionType =
        failedPrinter?.connection_type === 'network' ||
        failedPrinter?.connection_type === 'usb' ||
        failedPrinter?.connection_type === 'webusb'
          ? failedPrinter.connection_type
          : 'unknown';
      return {
        status: 502,
        body: {
          error: failure?.detail || 'KOT print failed. Check printer connection.',
          detail: failure?.detail,
          failure_class: failure?.failureClass,
          connection_type: connectionType,
          code: failure?.code,
          correlation_id: failure?.correlationId,
          stage: failure?.stage,
        },
      };
    }
  } catch (error: any) {
    console.error('[Print KOT] Error:', error);
    console.error('[API] Internal error:', error);
    return { status: 500, body: { error: 'Internal server error' }, error };
  }
}

/**
 * Prints a change ticket (cancelled, or changed to takeaway) at each kitchen printer that already
 * holds a ticket for these items. A cancelled item whose ticket never printed leaves the unprinted
 * list instead.
 */
export async function printKitchenChangeKot(
  orderId: number | string,
  itemIds: readonly (number | string)[],
  kind: KotTicketKind,
  signal?: AbortSignal,
): Promise<{ printed: number; failed: number }> {
  const outcome = { printed: 0, failed: 0 };
  if (itemIds.length === 0 || !isKotPrintingEnabled()) return outcome;
  const db = getDatabase();
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
    | Record<string, unknown>
    | undefined;
  if (!order || (order.release_status && order.release_status !== 'released')) return outcome;
  const wanted = new Set(itemIds.map(String));
  const items = getEffectiveOrderItems(db, String(orderId)).filter(
    (item: { id?: unknown; requires_kitchen?: unknown }) =>
      wanted.has(String(item?.id)) && isKitchenItem(item),
  );
  if (items.length === 0) return outcome;
  if (order.table_id) {
    const table = db.prepare('SELECT number FROM tables WHERE id = ?').get(order.table_id) as
      | { number: string }
      | undefined;
    if (table) order.table = { name: table.number };
  }
  order.kot_ticket_kind = kind;
  order.show_large_order_number =
    tenantSettingValue(db, 'bill_show_large_order_number') !== 'false';
  const fallbackPrinter = db
    .prepare(
      `SELECT * FROM printers WHERE connection_type != 'webusb' ORDER BY is_default DESC, name LIMIT 1`,
    )
    .get();
  const kotLanguage = resolveTenantKotLanguage(db);

  const numericOrderId = Number(order.id);
  for (const group of routeItemsToStations(db, items)) {
    if (group.kdsOnly || group.items.length === 0) continue;
    const pending = findUnprintedKot(numericOrderId, group.stationName);
    const neverPrinted = new Set(pending?.item_ids ?? []);
    const ids = group.items.map((item) => Number(item?.id)).filter(Number.isFinite);
    if (kind === 'cancel' && neverPrinted.size > 0) {
      clearUnprintedKot(numericOrderId, group.stationName, ids);
    }
    const ticket = group.items.filter((item) => !neverPrinted.has(Number(item?.id)));
    const printer = group.printer || fallbackPrinter;
    if (ticket.length === 0 || !printer) continue;
    const result = await printKOTDetailed(
      order,
      ticket,
      group.stationName,
      false,
      printer,
      signal,
      undefined,
      kotLanguage,
    );
    if (result.ok) {
      outcome.printed++;
      const key = ticket
        .map((item) => Number(item?.id))
        .sort((a, b) => a - b)
        .join(',');
      announceKotOnPrinter(printer, `kot-${kind}:${order.id}:${group.stationName}:${key}`);
    } else {
      outcome.failed++;
      console.warn(
        `[Print KOT] ${kind} ticket for order ${order.id} at ${group.stationName} failed:`,
        result.detail,
      );
    }
  }
  return outcome;
}

router.get(
  '/delivery-slip-payment/:orderId',
  requirePermission('printing.execute'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.orderId) as
        | (DeliverySlipOrderRow & { id: number })
        | undefined;
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      const bills = getDeliverySlipBills(db, order.id);
      const settings = Object.fromEntries(
        (
          db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
        ).map(({ key, value }) => [key, value]),
      );
      const regional = resolveRegionalSnapshot(settings);
      const { payment } = buildDeliverySlipPrintData(
        { ...order, bills },
        [],
        {},
        {
          locale: regional.locale,
          currency: regional.currency,
          currencyDisplay: regional.preferences.currencyDisplay,
          digits: regional.preferences.digits,
        },
      );
      return res.json({ payment });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[Delivery Slip Payment] Error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// POST /api/printers/print-delivery-slip. No bill is required, so a slip can be
// handed over before the customer pays. See docs/reference/product-invariants.md.
router.post(
  '/print-delivery-slip',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const { orderId, useUnicode = false } = req.body;
      const arabicShapingOverride =
        typeof req.body?.arabicShaping === 'boolean' ? req.body.arabicShaping : undefined;

      if (!orderId) {
        return res.status(400).json({ error: 'orderId is required' });
      }

      const db = getDatabase();
      const printer = db
        .prepare(
          `SELECT * FROM printers
       WHERE connection_type != 'webusb'
       ORDER BY is_default DESC, name
       LIMIT 1`,
        )
        .get();
      if (!printer) {
        return res
          .status(400)
          .json({ error: 'No default printer configured. Add a printer in Settings.' });
      }

      const order = getOrderWithItems(db, Number(orderId));
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      const bills = getDeliverySlipBills(db, order.id);
      const deliverySlipOrder = { ...order, bills };

      const items = getEffectiveOrderItems(db, orderId);

      // The slip prints the address in full, so it reads the column the receipt
      // route deliberately omits.
      const customer:
        | { name?: string; phone?: string; country_code?: string; address?: string }
        | undefined = order.customer_id
        ? (db
            .prepare('SELECT name, phone, country_code, address FROM customers WHERE id = ?')
            .get(order.customer_id) as {
            name?: string;
            phone?: string;
            country_code?: string;
            address?: string;
          })
        : undefined;
      const phone = customer?.phone
        ? customer.country_code && !customer.phone.startsWith(customer.country_code)
          ? `${customer.country_code} ${customer.phone}`
          : customer.phone
        : '';

      const language = resolveTenantReceiptLanguages(db).primary;
      // The delivery exception, or the receipt setting when it is off. Blank only
      // when both say hide, so the slip and a delivery receipt cannot disagree.
      const showCustomerPhone =
        (
          db
            .prepare(
              "SELECT value FROM settings WHERE key = 'bill_delivery_show_customer_phone_always'",
            )
            .get() as { value?: string } | undefined
        )?.value !== 'false' ||
        (
          db.prepare("SELECT value FROM settings WHERE key = 'bill_show_customer_phone'").get() as
            | { value?: string }
            | undefined
        )?.value !== 'false';
      const result = await printDeliverySlipDetailed(
        deliverySlipOrder,
        items,
        {
          name: customer?.name || '',
          phone,
          // The address confirmed for this delivery wins over the customer's
          // standing record; the slip records which one it printed.
          address: order.delivery_address || customer?.address || '',
        },
        useUnicode,
        undefined,
        getHttpRequestSignal(req),
        arabicShapingOverride,
        language,
        showCustomerPhone,
      );

      if (result.ok) {
        return res.json({ success: true, warnings: result.warnings || [] });
      }
      const connectionType =
        (printer as any)?.connection_type === 'network' ||
        (printer as any)?.connection_type === 'usb' ||
        (printer as any)?.connection_type === 'webusb'
          ? (printer as any).connection_type
          : 'unknown';
      return res.status(502).json({
        error: result.detail || 'Delivery slip print failed. Check printer connection.',
        detail: result.detail,
        failure_class: result.failureClass,
        connection_type: connectionType,
        code: result.code,
        correlation_id: result.correlationId,
        stage: result.stage,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[Print Delivery Slip] Error:', error);
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

// POST /api/printers/print-payment-request — slip with a dynamic QR for the amount to collect.
router.post(
  '/print-payment-request',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    const authUser = (req as any).user;
    if (authUser?.role === 'server' && !isServerBillPrintingEnabled()) {
      return res.status(403).json({
        error:
          'Bill printing is disabled for the server role. An owner or manager can enable it in Settings.',
      });
    }
    try {
      const { orderId } = req.body ?? {};
      const amount = Number(req.body?.amount);
      if (!orderId) return res.status(400).json({ error: 'orderId is required' });
      if (!Number.isFinite(amount) || amount <= 0) {
        return res.status(400).json({ error: 'amount must be a positive number' });
      }

      const db = getDatabase();
      const order = getOrderWithItems(db, Number(orderId));
      if (!order) return res.status(404).json({ error: 'Order not found' });
      if (['completed', 'cancelled'].includes(order.status)) {
        return res.status(409).json({ error: 'This order is already closed' });
      }
      if (orderHasWeightPending(db, order.id)) return sendWeightPendingError(res);
      const billTotals = (
        db.prepare('SELECT total FROM bills WHERE order_id = ?').all(order.id) as {
          total: number;
        }[]
      ).map((bill) => Number(bill.total || 0));
      const ceiling = Math.max(Number(order.total || 0), ...billTotals);
      if (amount > ceiling + 0.005) {
        return res.status(400).json({ error: 'amount exceeds the order total' });
      }

      const qrKind = parsePaymentQrKind(req.body?.kind);
      const resolved = resolvePaymentQr(qrKind);
      if (!resolved) {
        return res
          .status(404)
          .json({ error: 'No QR payment account is set up', code: missingQrAccountCode(qrKind) });
      }
      const rounded = Number(amount.toFixed(2));
      const slip = {
        orderNumber: String(order.order_number ?? ''),
        tableName: String(order.table?.name ?? ''),
        createdAt: String(order.created_at ?? ''),
        amount: rounded,
        orderTotal: Number(order.total || 0),
        items: getEffectiveOrderItems(db, String(order.id))
          .filter((item) => !isTerminalItemStatus(item.status))
          .map((item) => ({
            name: formatVariantItemHeading(
              String(item.product_name ?? ''),
              parseVariantSelection(item.variant_selection),
            ),
            quantity: Number(item.quantity) || 0,
            total: Number(item.total) || 0,
            addons: (Array.isArray(item.addons) ? item.addons : [])
              .map((addon: { name?: unknown }) => String(addon?.name ?? ''))
              .filter(Boolean),
          })),
        qrPayload: buildPromptPayPayload(resolved.target, rounded),
        accountName: resolved.accountName,
      };
      const language = resolveTenantReceiptLanguages(db).primary;
      // A document printer or no printer at all prints this page through the system print dialog.
      if (req.body?.format === 'html') {
        return res.json({ html: await buildPaymentRequestSlipHtml(slip, language) });
      }

      const printer = db
        .prepare(
          `SELECT * FROM printers
       WHERE connection_type != 'webusb'
       ORDER BY is_default DESC, name
       LIMIT 1`,
        )
        .get();
      if (!printer) {
        return res.status(400).json({
          error: 'No default printer configured. Add a printer in Settings.',
          code: 'no_printer',
        });
      }
      const result = await printPaymentRequestSlip(
        slip,
        printer as any,
        getHttpRequestSignal(req),
        language,
      );
      if (result.ok) return res.json({ success: true, warnings: result.warnings || [] });
      return res.status(502).json({
        error: result.detail || 'Payment request print failed. Check printer connection.',
        detail: result.detail,
        failure_class: result.failureClass,
        ...(result.detail?.includes(WINDOWS_DOCUMENT_PRINTER_MARKER)
          ? { code: 'document_printer' }
          : {}),
      });
    } catch (error: unknown) {
      console.error('[Print Payment Request] Error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

router.post(
  '/print-payment-ticket',
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const orderId = req.body.orderId || req.body.order_id;
      const printerId = req.body.printerId || req.body.printer_id;
      const { useUnicode = false, preview = false } = req.body;
      if (!orderId) {
        return res.status(400).json({ error: 'orderId is required' });
      }

      const db = getDatabase();
      let printer = printerId
        ? db.prepare('SELECT * FROM printers WHERE id = ?').get(printerId)
        : db
            .prepare(
              `SELECT * FROM printers
               WHERE connection_type != 'webusb'
               ORDER BY is_default DESC, name
               LIMIT 1`,
            )
            .get() ||
          db
            .prepare(
              `SELECT * FROM printers
               WHERE connection_type = 'webusb'
               ORDER BY is_default DESC, name
               LIMIT 1`,
            )
            .get();

      if (!printer && preview === true) {
        printer = { id: 0, name: 'Default 80mm Preview', paper_width: '80mm' };
      }

      if (!printer) {
        return res
          .status(400)
          .json({ error: 'No default printer configured. Add a printer in Settings.' });
      }

      const order = getOrderWithItems(db, Number(orderId));
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      let tableName: string | null = null;
      if (order.table_id) {
        const tableRow = db
          .prepare('SELECT number FROM tables WHERE id = ?')
          .get(order.table_id) as { number: string } | undefined;
        tableName = tableRow?.number ?? null;
      }

      const rawItems = (order.items || []) as Array<{
        status?: string;
        product_name?: string;
        quantity?: number;
        unit_price?: number;
        total?: number;
      }>;
      const items = rawItems
        .filter((item) => !isTerminalItemStatus(item.status))
        .map((item) => ({
          product_name: item.product_name || '',
          quantity: item.quantity || 1,
          unit_price: item.unit_price || 0,
          total: item.total || 0,
        }));
      const refundedItemsTotal = rawItems
        .filter((item) => item.status === 'refunded')
        .reduce((sum, item) => sum + Number(item.total || 0), 0);
      const ticketTotal =
        items.length === 0
          ? 0
          : Math.max(0, Number((Number(order.total || 0) - refundedItemsTotal).toFixed(4)));

      const balanceRow = db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN payment_status != 'refunded' THEN balance ELSE 0 END), 0) AS total_balance,
                  COUNT(*) AS bill_count
           FROM bills
           WHERE order_id = ?`,
        )
        .get(order.id) as { total_balance: number; bill_count: number } | undefined;
      const balance =
        balanceRow && balanceRow.bill_count > 0 ? Number(balanceRow.total_balance) : ticketTotal;

      const result = await printPaymentTicketDetailed(
        {
          id: order.id,
          order_number: order.order_number,
          type: order.type,
          table_id: order.table_id,
          table_name: tableName,
          total: ticketTotal,
          created_at: order.created_at,
          scheduled_for: order.scheduled_for,
        },
        items,
        {
          balance: Number(balance),
          useUnicode,
          targetPrinter: printer,
          signal: getHttpRequestSignal(req),
          preview: Boolean(preview),
        },
      );

      if (preview && result.ok) {
        return res.json({
          success: true,
          preview: true,
          bytes: result.bytes || [],
          warnings: result.warnings || [],
        });
      }

      if (result.ok && result.connection_type === 'webusb') {
        return res.json({
          success: true,
          webusb: true,
          bytes: Array.from(result.bytes || []),
          printerName: (printer as { name?: string }).name,
          warnings: result.warnings || [],
        });
      }

      if (result.ok) {
        return res.json({ success: true, warnings: result.warnings || [] });
      }
      return res.status(502).json({
        error: result.detail || 'Payment ticket print failed. Check printer connection.',
        detail: result.detail,
        failure_class: result.failureClass,
        code: result.code,
        correlation_id: result.correlationId,
        stage: result.stage,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[Print Payment Ticket] Error:', error);
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

export const printerRoutes = router;

/** Tenant-configured language for print labels, defaulting to 'en'. */
export function tenantLanguage(db: ReturnType<typeof getDatabase>): string {
  try {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'language'").get() as
      | { value?: string }
      | undefined;
    return row?.value || 'en';
  } catch {
    return 'en';
  }
}

function tenantSettingValue(db: ReturnType<typeof getDatabase>, key: string): string | undefined {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
      | { value?: string }
      | undefined;
    return row?.value;
  } catch {
    return undefined;
  }
}

/** Resolves primary and optional secondary receipt languages from tenant policy. */
export function resolveTenantReceiptLanguages(db: ReturnType<typeof getDatabase>): {
  primary: string;
  additional?: string;
} {
  const policy = parseStoredLanguagePolicy(
    BILL_LANGUAGE_POLICY_KEY,
    tenantSettingValue(db, BILL_LANGUAGE_POLICY_KEY),
  ) as ReceiptLanguagePolicy;
  const languages = resolveReceiptLanguages(policy, tenantLanguage(db));
  return languages.length > 1
    ? { primary: languages[0], additional: languages[1] }
    : { primary: languages[0] };
}

/** Resolves kitchen ticket label language from tenant policy. */
export function resolveTenantKotLanguage(db: ReturnType<typeof getDatabase>): string {
  const policy = parseStoredLanguagePolicy(
    KOT_LANGUAGE_POLICY_KEY,
    tenantSettingValue(db, KOT_LANGUAGE_POLICY_KEY),
  ) as KotLanguagePolicy;
  return resolveKotLanguage(policy, tenantLanguage(db));
}

/**
 * Automatically prints KOT tickets via configured backend printers when a
 * scheduled order is released to the kitchen and `auto_print_kot` is enabled.
 */
export async function autoPrintReleasedOrderKot(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number,
): Promise<boolean> {
  try {
    if (!isKotPrintingEnabled()) return false;
    if (tenantSettingValue(db, 'auto_print_kot') !== 'true') return false;

    const printer = db
      .prepare(
        `SELECT * FROM printers
         WHERE connection_type != 'webusb'
         ORDER BY is_default DESC, name
         LIMIT 1`,
      )
      .get();
    if (!printer) return false;

    const order = db
      .prepare("SELECT * FROM orders WHERE id = ? AND release_status = 'released'")
      .get(orderId) as
      | (Record<string, unknown> & {
          table_id?: string | number | null;
          customer_id?: string | number | null;
        })
      | undefined;
    if (!order) return false;

    if (order.table_id) {
      const table = db.prepare('SELECT number FROM tables WHERE id = ?').get(order.table_id) as
        | { number: string }
        | undefined;
      if (table) order.table = { name: table.number };
    }
    if (order.customer_id) {
      const customer = db
        .prepare('SELECT name FROM customers WHERE id = ?')
        .get(order.customer_id) as { name: string } | undefined;
      if (customer) order.customer = { name: customer.name };
    }
    order.show_large_order_number =
      tenantSettingValue(db, 'bill_show_large_order_number') !== 'false';

    const kotLanguage = resolveTenantKotLanguage(db);
    const useUnicode = tenantSettingValue(db, 'printer_use_unicode') === 'true';
    const arabicShapingSetting = tenantSettingValue(db, 'printer_arabic_shaping');
    const arabicShapingOverride =
      arabicShapingSetting !== undefined ? arabicShapingSetting === 'true' : undefined;

    const kotSourceItems = getEffectiveOrderItems(db, String(orderId)).filter(
      (item: { status?: string | null; requires_kitchen?: unknown }) =>
        isKitchenItem(item) && isKotItemPending(item?.status),
    );
    if (kotSourceItems.length === 0) return false;

    const groups = routeItemsToStations(db, kotSourceItems).filter(
      (g) => g.items.length > 0 && !g.kdsOnly,
    );
    let anyPrinted = false;
    for (const group of groups) {
      const result = await printKOTDetailed(
        order as Parameters<typeof printKOTDetailed>[0],
        group.items,
        group.stationName,
        useUnicode,
        group.printer || undefined,
        undefined,
        arabicShapingOverride,
        kotLanguage,
      );
      if (result.ok) {
        anyPrinted = true;
        const printedIds = group.items.map((item: { id?: unknown }) => Number(item?.id));
        recordPrintedKot(Number(orderId), group.stationName, printedIds);
        const printedKey = [...printedIds].sort((a: number, b: number) => a - b).join(',');
        announceKotOnPrinter(
          group.printer || printer,
          `kot:${orderId}:${group.stationName}:${printedKey}`,
        );
      }
    }
    return anyPrinted;
  } catch (error) {
    console.error('[Scheduled Release KOT] Automatic KOT print failed:', error);
    return false;
  }
}

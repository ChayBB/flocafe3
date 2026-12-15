import express, { Express, Request, Response, NextFunction } from 'express';
import { serverAppGuestRoutesGate } from './lib/server-app-guest-routes';
import cors from 'cors';
import expressRateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import * as http from 'http';
import * as path from 'path';
import * as fs from 'fs';
import { createHash, randomUUID } from 'node:crypto';
import {
  closeServerResources,
  createShutdownCancellationError,
  getHttpRequestSignal,
  installHttpShutdownTracking,
  trackHttpRequestWork,
} from './shutdown';
import {
  DatabaseAdmissionReservation,
  createDatabaseMaintenanceHandoff,
  databaseMaintenanceMiddleware,
  dayBoundsInTimezone,
  getDatabase,
  getSettingValue,
  isServerAppEnabled,
  isGuestQrOrderingEnabled,
  isServerBillPrintingEnabled,
  recordAuthAudit,
  revokeDatabaseMaintenanceHandoff,
  tenantBusinessDayStartTime,
} from './db';
import { getJWTSecret } from './security/jwt-secret';
import { asyncHandler } from './middleware/async-handler';
import {
  authenticatePinLogin,
  handlePasswordChange,
  handlePinChange,
  tokenExpSeconds,
} from './routes/auth';
import {
  authRateLimit,
  loginAuthRateLimit,
  checkLoginRateLimit,
  incrementFailedLogin,
  resetSuccessfulLogin,
  FAILED_LOGIN_LOCKOUT_MINUTES,
  staticRouteRateLimit,
  corsOptions,
  isTokenRevoked,
  isTokenStale,
  nextTokenIatSeconds,
  rateLimit,
  revokeToken,
} from './middleware/security';
import { getServerPort } from './server';
import {
  getDefaultServerAppPort,
  getServerAppPort as getActiveServerAppPort,
  setServerAppPort,
} from './server-app-state';
import { API_JSON_BODY_LIMIT, GUEST_JSON_BODY_LIMIT } from './http-limits';
import { buildCspHeader } from './csp';
import { readPosSortSettings } from './lib/pos-sort';
import {
  readStaffOrderingFont,
  STAFF_ORDERING_FONT_KEY,
  STAFF_ORDERING_FONT_SCALE_KEY,
} from '../shared/staff-ordering-font';
import { DEFAULT_FONT_SCALE, isFontScale } from '../shared/font-scale';
import { resolveContainedPath } from './lib/path-containment';
import { hashedStaticAssets } from './lib/hashed-static';
import { sendCachedJson } from './lib/compressed-json';
import { RegionalNotConfiguredError, resolveRegionalSnapshot } from './countries';
import { nextDailyResetEpochSeconds } from './lib/daily-session-reset';
import {
  GUEST_USER_ID,
  guestOpenOrderId,
  guestTableOrder,
  sanitizeGuestOrderItems,
  sanitizeGuestOrderNote,
  sanitizeGuestProduct,
} from './lib/guest-order';
import { guestMenu } from './lib/guest-menu-cache';
import { attachMenuTranslations, menuLanguageSettings } from './services/menu-translations';
import { attachBestsellers } from './services/bestseller';
import { attachSmartMenu, recordRecommendationEvents } from './services/smart-menu';
import {
  effectivePermissionRevision,
  hasPermission,
  resolveEffectivePermissions,
} from './services/authorization';
import { clockNow } from './lib/clock';
import {
  currentBusinessDate,
  recordClockIn,
  recordClockOut,
  storeTimezone,
} from './services/attendance';
import { isTrustedGuestProxy, verifyGuestStickerCode, verifyGuestTableToken } from './lib/guest-qr';
import { cloudTableQrActive, storedCloudTableQr } from './services/qr-cloud/table-qr';
import { guestOrdersSkipStaff } from './services/qr-cloud/config';
import {
  SERVER_APP_API_RATE_LIMIT_KEY,
  resolveServerAppApiRateLimit,
} from './lib/server-app-rate-limit';
import { callMainApiAsGuest, ensureGuestUser, placeGuestOrder } from './lib/guest-order-placement';
import { staffDaySummary } from './lib/staff-profile-summary';
import { recordClientError, recordRateLimited } from './lib/client-error-log';
import { requestOrderBill } from './services/orders';
import { claimOwnTables, readTableOwnerAssignmentSettings } from './services/table-owner-rotation';
import { notifyOrderUpdated } from './services/kds';
import {
  addGuestDevice,
  currentGuestTableSession,
  findGuestDevice,
  gateGuestOrder,
  guestTableAccess,
  openGuestTableSession,
  requestGuestUnlock,
  releaseGuestOrderQuota,
} from './lib/guest-table-session';
import { startQrRelay, stopQrRelay } from './services/qr-relay';
import { checkGuestOrderAccess, storeOrderAccess } from './services/guest-order-access';
import { reportOrderAccessDenied } from './services/order-access-events';
import {
  ORDER_ACCESS_CODES,
  orderAccessHttpStatus,
  type OrderAccessCode,
} from '../shared/order-access-rules';
import {
  STORE_IMAGE_KEYS,
  decodeStoreImage,
  isStoreImageKind,
  storeImageVersion,
} from './lib/store-branding';

let serverApp: http.Server | null = null;
let stopPromise: Promise<void> | null = null;
let startReject: ((error: Error) => void) | null = null;
let stopping = false;
const SERVER_APP_PORT = getDefaultServerAppPort();

type ServerAppUser = {
  userId: string;
  email?: string;
  role: string;
  iat?: number;
  exp?: number;
};

function normalizeEmail(email: unknown): string {
  return String(email || '')
    .trim()
    .toLowerCase();
}

/** The live HTTP listener, so the HTTPS front can reuse its request and upgrade handlers. */
export function getHttpServer(): http.Server | null {
  return serverApp;
}

export function isServerAppRunning(): boolean {
  return serverApp !== null;
}

function getStaticDir(): string | null {
  const candidates = [
    path.join(__dirname, '../../frontend/out'),
    path.join(process.resourcesPath || '', 'frontend-out'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) return dir;
  }
  return null;
}

let frontendBuildCache: { key: string; build: string } | null = null;

/** Identifies the exported Server App page, so open pages can tell when a new frontend was installed. */
function frontendBuild(): string | null {
  const dir = getStaticDir();
  if (!dir) return null;
  try {
    const file = path.join(dir, 'server-standalone', 'index.html');
    const stat = fs.statSync(file);
    const key = `${file}:${stat.mtimeMs}:${stat.size}`;
    if (frontendBuildCache?.key !== key) {
      const build = createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 12);
      frontendBuildCache = { key, build };
    }
    return frontendBuildCache.build;
  } catch {
    return null;
  }
}

function rewriteNextExportPath(reqPath: string): string {
  const nextIndex = reqPath.indexOf('__next.');
  if (nextIndex === -1) return reqPath;

  const prefix = reqPath.substring(0, nextIndex + '__next.'.length);
  const rest = reqPath.substring(nextIndex + '__next.'.length);
  const lastDotIndex = rest.lastIndexOf('.');
  if (lastDotIndex === -1) return reqPath;

  return (
    prefix + rest.substring(0, lastDotIndex).replace(/\./g, '/') + rest.substring(lastDotIndex)
  );
}

function requireServerAppAuth(req: Request, res: Response, next: NextFunction) {
  if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'No token provided' });
  }

  const token = authHeader.split(' ')[1];
  if (isTokenRevoked(token)) return res.status(401).json({ error: 'Invalid token' });

  try {
    const decoded = jwt.verify(token, getJWTSecret()) as any;
    const db = getDatabase();
    const user = db
      .prepare(
        'SELECT id, email, role, tokens_valid_after FROM users WHERE id = ? AND is_active = 1',
      )
      .get(decoded.userId) as any;
    if (!user || isTokenStale(decoded.iat, user.tokens_valid_after)) {
      return res.status(401).json({ error: 'Invalid token' });
    }
    if (!hasPermission(user.id, 'server-app.use')) {
      return res.status(403).json({
        error: 'Access denied. Only server, manager, or owner accounts allowed.',
        code: 'permission_denied',
      });
    }

    (req as any).user = {
      userId: user.id,
      email: user.email,
      role: user.role,
      iat: decoded.iat,
      exp: decoded.exp,
    } satisfies ServerAppUser;
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

async function forwardToMainApi(req: Request, res: Response, targetPath: string) {
  return trackHttpRequestWork(req, forwardToMainApiImpl(req, res, targetPath));
}

async function forwardToMainApiImpl(req: Request, res: Response, targetPath: string) {
  const target = new URL(`/api${targetPath}`, `http://127.0.0.1:${getServerPort()}`);
  for (const [key, value] of Object.entries(req.query)) {
    if (Array.isArray(value)) {
      value.forEach((entry) => target.searchParams.append(key, String(entry)));
    } else if (value !== undefined) {
      target.searchParams.set(key, String(value));
    }
  }

  const reservation = (req as any).databaseAdmissionReservation as
    | DatabaseAdmissionReservation
    | undefined;
  const handoffToken = reservation ? createDatabaseMaintenanceHandoff(reservation) : undefined;

  try {
    const upstream = await fetch(target, {
      method: req.method,
      headers: {
        'Content-Type': 'application/json',
        ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}),
        ...(req.get('Idempotency-Key') ? { 'Idempotency-Key': req.get('Idempotency-Key')! } : {}),
        ...(handoffToken ? { 'x-flo-maintenance-handoff': handoffToken } : {}),
      },
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body || {}),
      signal: getHttpRequestSignal(req),
    });
    const buffer = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status);
    const contentType = upstream.headers.get('content-type') || 'application/json';
    res.type(contentType);
    if (contentType.startsWith('image/')) {
      for (const header of ['cache-control', 'etag']) {
        const value = upstream.headers.get(header);
        if (value) res.setHeader(header, value);
      }
    }
    res.send(buffer);
  } catch (error: any) {
    if (getHttpRequestSignal(req)?.aborted) {
      if (!res.headersSent) res.status(503).end();
      else if (!res.writableEnded) res.destroy();
      return;
    }
    console.error('[Server App] Main API forward failed:', error);
    res.status(502).json({ error: 'Could not reach the local POS API' });
  } finally {
    if (handoffToken) {
      revokeDatabaseMaintenanceHandoff(handoffToken);
    }
  }
}

function guestOrderingClosed(res: Response) {
  return res
    .status(403)
    .json({ code: 'guest_ordering_disabled', error: 'Ordering by QR code is turned off' });
}

const TABLE_SESSION_CODES = new Set<OrderAccessCode>([
  'TABLE_NOT_OPEN',
  'TABLE_SESSION_EXPIRED',
  'INVALID_TABLE_SESSION',
  'ORDERING_TOKEN_EXPIRED',
  'TABLE_ACCESS_NOT_AUTHORIZED',
]);

/** A refused guest order: table-session codes keep the 410 the page already treats as an ended QR. */
function guestOrderRefused(res: Response, tableId: string, code: OrderAccessCode) {
  reportOrderAccessDenied({ channel: 'local_qr', code, tableId });
  return res
    .status(TABLE_SESSION_CODES.has(code) ? 410 : orderAccessHttpStatus(code))
    .json({ code, error: 'The store is not taking this order' });
}

/** The table exists but this QR's session has ended, so the guest needs a new code from staff. */
function guestQrExpired(res: Response) {
  return res.status(410).json({ code: 'qr_expired', error: 'This table QR code has expired' });
}

export function startServerApp(): Promise<void> {
  stopPromise = null;
  stopping = false;
  return new Promise((resolve, reject) => {
    startReject = reject;
    const app: Express = express();
    // Behind the QR-ordering proxy, req.ip (and so every rate limit) becomes the customer's address.
    app.set('trust proxy', (address: string) => isTrustedGuestProxy(address));

    app.use(cors(corsOptions));
    app.use((req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', buildCspHeader(req));
      // The table token rides in the page URL (?t=), so no request may carry it on as a Referer.
      res.setHeader('Referrer-Policy', 'no-referrer');
      next();
    });
    app.use(serverAppGuestRoutesGate);
    // Guests send a few order lines; parsed first, so the larger staff limit never applies to them.
    app.use('/api/guest', express.json({ limit: GUEST_JSON_BODY_LIMIT }));
    app.use(express.json({ limit: API_JSON_BODY_LIMIT }));
    app.use((error: any, req: Request, res: Response, next: NextFunction) => {
      if (error?.type === 'entity.too.large' && req.path.startsWith('/api/guest')) {
        res.status(413).json({ error: 'The order is too large', code: 'body_too_large' });
        return;
      }
      if (error?.type === 'entity.too.large') {
        res.status(413).json({
          error: `Request body is too large. JSON imports are limited to ${API_JSON_BODY_LIMIT}; use Backup/Restore for full database migration.`,
        });
        return;
      }
      next(error);
    });
    app.use((req: Request, _res: Response, next: NextFunction) => {
      if (req.body === undefined) req.body = {};
      next();
    });
    app.use(databaseMaintenanceMiddleware);
    // The /api bucket only counts public callers (the in-repo limiter exempts LAN and loopback); the
    // per-route limiter below is the one the connector shares with staff clients.
    const configuredGlobalApiLimit = Number.parseInt(
      process.env.FLO_SERVER_APP_GLOBAL_RATE_LIMIT_MAX || '',
      10,
    );
    const fallbackGlobalApiLimit =
      Number.isFinite(configuredGlobalApiLimit) && configuredGlobalApiLimit > 0
        ? configuredGlobalApiLimit
        : 150;
    app.use('/api', rateLimit({ windowMs: 60 * 1000, max: fallbackGlobalApiLimit }));

    app.get('/api/health', (_req: Request, res: Response) => {
      res.json({
        status: 'ok',
        service: 'Flo Server App',
        version: '1.0.0',
        timestamp: new Date().toISOString(),
      });
    });

    const configuredApiLimit = Number.parseInt(
      process.env.FLO_SERVER_APP_API_RATE_LIMIT_MAX || '',
      10,
    );
    const fallbackApiLimit =
      Number.isFinite(configuredApiLimit) && configuredApiLimit > 0 ? configuredApiLimit : 600;
    const serverAppApiLimit = () =>
      resolveServerAppApiRateLimit(
        getSettingValue(SERVER_APP_API_RATE_LIMIT_KEY),
        fallbackApiLimit,
      );
    const serverAppApiRateLimit = expressRateLimit({
      windowMs: 60 * 1000,
      limit: serverAppApiLimit,
      standardHeaders: true,
      legacyHeaders: false,
      handler: (req, res, _next, options) => {
        recordRateLimited(req.ip || '', req.path, serverAppApiLimit());
        res.status(options.statusCode).send(options.message);
      },
    });
    const clientErrorRateLimit = expressRateLimit({
      windowMs: 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
    });
    app.post('/api/client-errors', clientErrorRateLimit, (req: Request, res: Response) => {
      recordClientError(req.body, { ip: req.ip || '', userAgent: req.get('user-agent') });
      res.status(204).end();
    });

    app.get('/api/server-app/info', serverAppApiRateLimit, (_req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      const rows = getDatabase().prepare('SELECT key, value FROM settings').all() as {
        key: string;
        value: string;
      }[];
      const settings: Record<string, string> = {};
      for (const row of rows) settings[row.key] = row.value;
      const staffFontScale = Number(settings[STAFF_ORDERING_FONT_SCALE_KEY]);
      let snapshot;
      try {
        snapshot = resolveRegionalSnapshot(settings);
      } catch (error) {
        if (error instanceof RegionalNotConfiguredError)
          return res.status(409).json({ error: 'regional_not_configured' });
        throw error;
      }
      res.json({
        language: settings.language || null,
        menu_languages: menuLanguageSettings(),
        business_name: settings.business_name || '',
        store_logo_version: storeImageVersion(settings[STORE_IMAGE_KEYS.logo]),
        store_cover_version: storeImageVersion(settings[STORE_IMAGE_KEYS.cover]),
        country: snapshot.country,
        currency: snapshot.currency,
        currency_symbol: snapshot.currencySymbol,
        currency_position: snapshot.currencyPosition,
        currency_fraction_digits: snapshot.currencyFractionDigits,
        kds_enabled: settings.kds_enabled !== 'false',
        timezone: snapshot.timezone,
        server_time: clockNow().toISOString(),
        frontend_build: frontendBuild(),
        staff_ordering_font: readStaffOrderingFont(settings[STAFF_ORDERING_FONT_KEY]),
        staff_ordering_font_scale: isFontScale(staffFontScale)
          ? staffFontScale
          : DEFAULT_FONT_SCALE,
        ...readPosSortSettings(settings),
      });
    });

    // Cached menu photos and branding must not spend the per-route API budget that order calls need.
    const assetRateLimit = staticRouteRateLimit();
    app.get('/api/server-app/branding/:kind', assetRateLimit, (req, res) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      const kind = req.params.kind;
      if (!isStoreImageKind(kind)) return res.status(404).json({ error: 'Not found' });
      const row = getDatabase()
        .prepare('SELECT value FROM settings WHERE key = ?')
        .get(STORE_IMAGE_KEYS[kind]) as { value: string } | undefined;
      const image = decodeStoreImage(row?.value);
      if (!image) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', image.type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader(
        'Cache-Control',
        req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache',
      );
      res.send(image.body);
    });

    app.post('/api/auth/login', loginAuthRateLimit(), async (req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      try {
        const ip = req.ip || req.socket.remoteAddress || 'unknown';
        const loginLimiter = checkLoginRateLimit(ip);
        if (!loginLimiter.allowed) {
          return res.status(429).json({
            error: `Too many failed attempts. Try again in ${loginLimiter.waitMinutes} minutes.`,
          });
        }

        const identifier = String(req.body?.identifier ?? req.body?.email ?? '').trim();
        const codeOnly = req.body?.staff_code !== undefined;
        const password = codeOnly ? req.body.staff_code : req.body?.password;
        if (
          (codeOnly && !/^\d{4}$/.test(String(password ?? ''))) ||
          (!codeOnly && (!identifier || !password))
        )
          return res
            .status(400)
            .json({ error: 'Staff name or email and code or password required' });
        const secret = String(password);

        const db = getDatabase();
        const bcrypt = require('bcryptjs');
        const email = normalizeEmail(identifier);
        const candidates = (
          codeOnly
            ? db.prepare('SELECT * FROM users WHERE is_active = 1').all()
            : db
                .prepare(
                  'SELECT * FROM users WHERE is_active = 1 AND (name = ? COLLATE NOCASE OR email = ?)',
                )
                .all(identifier, email)
        ) as any[];
        const compare = (plain: string, hash: unknown) => {
          try {
            return typeof hash === 'string' && bcrypt.compareSync(plain, hash);
          } catch {
            return false;
          }
        };
        const matches = [];
        for (const candidate of candidates) {
          let matched = false;
          for (const hash of [candidate.staff_code_hash, candidate.pin_hash, candidate.password]) {
            if (codeOnly) {
              try {
                matched = typeof hash === 'string' && (await bcrypt.compare(secret, hash));
              } catch {
                matched = false;
              }
            } else matched = compare(secret, hash);
            if (matched) break;
          }
          if (matched) matches.push(candidate);
          if (matches.length > 1) break;
        }
        if (matches.length > 1) {
          incrementFailedLogin(ip);
          return res.status(401).json({
            error: 'More than one staff member matches. Ask a manager to change the code.',
            code: 'ambiguous_credentials',
          });
        }
        const verified = matches[0];
        const current =
          codeOnly && verified
            ? (db
                .prepare('SELECT * FROM users WHERE id = ? AND is_active = 1')
                .get(verified.id) as any)
            : verified;
        const user =
          current &&
          (!codeOnly ||
            ['staff_code_hash', 'pin_hash', 'password'].every(
              (key) => current[key] === verified[key],
            ))
            ? current
            : undefined;
        if (!user) {
          const attemptsRemaining = incrementFailedLogin(ip);
          return res.status(401).json({
            error: 'Invalid credentials',
            attempts_remaining: attemptsRemaining,
            lockout_minutes: attemptsRemaining === 0 ? FAILED_LOGIN_LOCKOUT_MINUTES : undefined,
          });
        }

        if (!hasPermission(user.id, 'server-app.use')) {
          return res.status(403).json({
            error: 'Access denied. Only server, manager, or owner accounts allowed.',
            code: 'permission_denied',
          });
        }

        resetSuccessfulLogin(ip);

        const settingsRows = db.prepare('SELECT key, value FROM settings').all() as {
          key: string;
          value: string;
        }[];
        const storeSettings: Record<string, string> = {};
        for (const row of settingsRows) storeSettings[row.key] = row.value;
        let sessionTimeZone: string;
        try {
          sessionTimeZone = resolveRegionalSnapshot(storeSettings).timezone;
        } catch (error) {
          if (error instanceof RegionalNotConfiguredError)
            return res.status(409).json({ error: 'regional_not_configured' });
          throw error;
        }
        const iat = nextTokenIatSeconds();
        const [dayStartHour, dayStartMinute] = tenantBusinessDayStartTime(db)
          .split(':')
          .map(Number);
        const token = jwt.sign(
          {
            userId: user.id,
            email: user.email,
            role: user.role,
            jti: randomUUID(),
            iat,
            exp: nextDailyResetEpochSeconds(
              new Date(),
              sessionTimeZone,
              dayStartHour,
              dayStartMinute,
            ),
          },
          getJWTSecret(),
        );

        recordClockIn(db, user.id, 'server_app');
        res.json({
          access_token: token,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role,
            has_pin: Boolean(user.pin_hash),
            permission_ids: [...(resolveEffectivePermissions(user.id)?.permissionIds ?? [])],
            authorization_revision: effectivePermissionRevision(user.id),
          },
        });
      } catch (error: any) {
        console.error('[Server App] Login error:', error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });

    app.get('/api/auth/pin-users', authRateLimit({ max: 600 }), (_req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      try {
        const db = getDatabase();
        const rows = db
          .prepare(
            `SELECT id, name, role
             FROM users
             WHERE is_active = 1 AND pin_hash IS NOT NULL
             ORDER BY CASE role
               WHEN 'owner' THEN 1
               WHEN 'manager' THEN 2
               WHEN 'cashier' THEN 3
               WHEN 'server' THEN 4
               WHEN 'chef' THEN 5
               ELSE 6
             END, name COLLATE NOCASE ASC`,
          )
          .all() as Array<{ id: string; name: string; role: string }>;

        const eligible = rows.filter((row) => hasPermission(row.id, 'server-app.use'));

        res.json({
          users: eligible.map((row) => ({
            id: String(row.id),
            name: String(row.name),
            role: String(row.role),
          })),
        });
      } catch (error: unknown) {
        console.error('[Server App] PIN users error:', error);
        res.status(500).json({ error: 'Internal server error' });
      }
    });

    app.post(
      '/api/auth/pin-login',
      authRateLimit({
        max: 600,
        skipSuccessfulRequests: true,
        onRateLimited: (req: Request) => {
          const ip = req.ip || req.socket.remoteAddress || 'unknown';
          const rawUserId = req.body?.user_id;
          const userId =
            typeof rawUserId === 'string' && rawUserId.trim() ? rawUserId.trim() : null;
          recordAuthAudit(getDatabase(), {
            userId,
            eventType: 'pin_login',
            outcome: 'rate_limited',
            ipAddress: ip,
            details: { reason: 'endpoint_rate_limited', service: 'server-app' },
          });
        },
      }),
      async (req: Request, res: Response) => {
        if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
        try {
          const ip = req.ip || req.socket.remoteAddress || 'unknown';
          const { user_id, pin, remember_me, rememberMe } = req.body || {};
          const userId = typeof user_id === 'string' ? user_id.trim() : '';
          const rawPin = typeof pin === 'string' || typeof pin === 'number' ? String(pin) : '';

          const db = getDatabase();
          if (!userId || !rawPin) {
            recordAuthAudit(db, {
              userId: userId || null,
              eventType: 'pin_login',
              outcome: 'failure',
              ipAddress: ip,
              details: {
                service: 'server-app',
                reason:
                  !userId && !rawPin
                    ? 'missing_credentials'
                    : !userId
                      ? 'missing_user_id'
                      : 'missing_pin',
              },
            });
            return res.status(400).json({ error: 'user_id and pin are required' });
          }

          const remember = !!(remember_me ?? rememberMe);
          const result = await authenticatePinLogin({
            db,
            userId,
            rawPin,
            ip,
            remember,
            service: 'server-app',
            authorizeUser: (currentDb, currentUser) => {
              if (!hasPermission(currentUser.id, 'server-app.use')) {
                recordAuthAudit(currentDb, {
                  userId: currentUser.id,
                  eventType: 'pin_login',
                  outcome: 'failure',
                  ipAddress: ip,
                  details: { service: 'server-app', reason: 'permission_denied' },
                });
                return {
                  ok: false,
                  status: 403,
                  body: {
                    error: 'Access denied. Only server, manager, or owner accounts allowed.',
                    code: 'permission_denied',
                  },
                };
              }
              return { ok: true, extra: undefined };
            },
          });

          if (result.status !== 200) {
            return res.status(result.status).json(result.body);
          }

          const { token, user } = result;

          res.json({
            access_token: token,
            user: {
              id: user.id,
              name: user.name,
              email: user.email,
              role: user.role,
              has_pin: Boolean(user.pin_hash),
              permission_ids: [...(resolveEffectivePermissions(user.id)?.permissionIds ?? [])],
              authorization_revision: effectivePermissionRevision(user.id),
            },
          });
        } catch (error: unknown) {
          console.error('[Server App] PIN login error:', error);
          res.status(500).json({ error: 'Internal server error' });
        }
      },
    );

    app.get(
      '/api/auth/me',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req: Request, res: Response) => {
        const user = (req as any).user as ServerAppUser;
        const row = getDatabase()
          .prepare(
            'SELECT id, name, email, role, pin_hash FROM users WHERE id = ? AND is_active = 1',
          )
          .get(user.userId) as any;
        if (!row) return res.status(401).json({ error: 'Invalid token' });
        res.json({
          user: {
            id: row.id,
            name: row.name,
            email: row.email,
            role: row.role,
            has_pin: Boolean(row.pin_hash),
            permission_ids: [...(resolveEffectivePermissions(row.id)?.permissionIds ?? [])],
            authorization_revision: effectivePermissionRevision(row.id),
          },
        });
      },
    );

    app.post(
      '/api/auth/password/change',
      authRateLimit(),
      requireServerAppAuth,
      asyncHandler(handlePasswordChange),
    );

    app.get('/api/staff-profile', serverAppApiRateLimit, requireServerAppAuth, (req, res) => {
      const { userId } = (req as Request & { user: ServerAppUser }).user;
      const db = getDatabase();
      const businessDate = currentBusinessDate(db);
      const timezone = storeTimezone(db);
      const [start, end] = dayBoundsInTimezone(
        businessDate,
        timezone,
        tenantBusinessDayStartTime(db),
      );
      const attendance = db
        .prepare(
          `SELECT business_date, clock_in_at, clock_out_at FROM staff_attendance
         WHERE user_id = ? ORDER BY business_date DESC LIMIT 14`,
        )
        .all(userId);
      const summary = staffDaySummary(db, userId, start, end);
      // The work calendar covers this month and the two before it.
      const [year, month] = businessDate.split('-').map(Number);
      const since = new Date(Date.UTC(year, month - 3, 1)).toISOString().slice(0, 10);
      const workDays = (
        db
          .prepare(
            `SELECT business_date FROM staff_attendance
             WHERE user_id = ? AND business_date >= ? ORDER BY business_date`,
          )
          .all(userId, since) as { business_date: string }[]
      ).map((row) => row.business_date);
      const absentDays = (
        db
          .prepare(
            `SELECT business_date FROM table_staff_attendance
             WHERE user_id = ? AND present = 0 AND business_date >= ? ORDER BY business_date`,
          )
          .all(userId, since) as { business_date: string }[]
      )
        .map((row) => row.business_date)
        .filter((date) => !workDays.includes(date));
      const assignment = readTableOwnerAssignmentSettings(db);
      res.json({
        business_date: businessDate,
        timezone,
        attendance,
        calendar: { since, work_days: workDays, absent_days: absentDays },
        summary,
        assignment_mode: assignment.mode,
        backup_enabled: assignment.backup_enabled,
      });
    });

    app.put(
      '/api/staff-profile/tables',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) => {
        try {
          const { userId } = (req as Request & { user: ServerAppUser }).user;
          const result = claimOwnTables(getDatabase(), userId, req.body);
          if (!result.ok) {
            return res.status(result.status).json({ code: result.code, error: result.error });
          }
          res.json({ changes: result.changes.length });
        } catch (error: unknown) {
          console.error('[Server App] Staff table claim error:', error);
          res.status(500).json({ error: 'Internal server error' });
        }
      },
    );

    app.post(
      '/api/auth/pin/change',
      authRateLimit(),
      requireServerAppAuth,
      asyncHandler(handlePinChange),
    );

    app.post(
      '/api/auth/logout',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req: Request, res: Response) => {
        const token = req.headers.authorization?.split(' ')[1];
        const user = (req as Request & { user: ServerAppUser }).user;
        if (token) revokeToken(token, typeof user.exp === 'number' ? user.exp * 1000 : undefined);
        recordClockOut(getDatabase(), user.userId, 'server_app');
        res.json({ success: true });
      },
    );

    // Guest access for a table QR: read the menu and the one table, and place orders for that table.
    // A coarse flood guard per address: phones on the shop Wi-Fi can share one public address, so
    // the per-phone cooldown and the per-session quota do the fine-grained limiting.
    const guestOrderRateLimit = expressRateLimit({
      windowMs: 10 * 60 * 1000,
      limit: 60,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many orders from this device. Please ask a staff member.' },
    });

    const guestBillRateLimit = expressRateLimit({
      windowMs: 10 * 60 * 1000,
      limit: 20,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many bill requests from this device. Please ask a staff member.' },
    });

    // Only refused joins count, so a party reopening the page is never locked out by its own visits.
    const guestJoinRateLimit = expressRateLimit({
      windowMs: 10 * 60 * 1000,
      limit: 30,
      skipSuccessfulRequests: true,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many tries from this device. Please ask a staff member.' },
    });

    const guestTableRow = (tableId: unknown) =>
      typeof tableId === 'string'
        ? (getDatabase()
            .prepare(
              'SELECT id, number, guest_sticker_version FROM tables WHERE id = ? AND is_active = 1',
            )
            .get(tableId) as
            | { id: string; number: string; guest_sticker_version: number }
            | undefined)
        : undefined;

    // A phone joins the table's open session once, by slip QR or sticker QR, and orders with the
    // device token it gets back. A sticker at an unopened table waits for staff to unlock it, unless
    // orders go to the kitchen without staff, when the scan opens the table.
    app.post(
      '/api/guest/join',
      serverAppApiRateLimit,
      guestJoinRateLimit,
      (req: Request, res: Response) => {
        if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
        if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
        const db = getDatabase();
        const row = guestTableRow(req.body?.table_id);
        if (!row) return res.status(404).json({ error: 'Table not found' });
        const table = { id: row.id, name: row.number };
        if (findGuestDevice(db, row.id, req.body?.device_token)) {
          return res.json({ table, device_token: req.body.device_token });
        }
        let session = currentGuestTableSession(db, row.id);
        let joinedBy: 'slip' | 'sticker';
        if (req.body?.table_token !== undefined) {
          if (!session || !verifyGuestTableToken(row.id, req.body.table_token)) {
            return guestQrExpired(res);
          }
          joinedBy = 'slip';
        } else if (req.body?.sticker !== undefined) {
          if (!verifyGuestStickerCode(row.id, row.guest_sticker_version, req.body.sticker)) {
            return guestQrExpired(res);
          }
          if (!session && guestOrdersSkipStaff()) {
            session = openGuestTableSession(db, row.id, null, { unlock: true });
          }
          if (!session) {
            const key = req.body?.unlock_key;
            if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) {
              return res
                .status(409)
                .json({ code: 'table_not_open', error: 'Ask staff to open this table', table });
            }
            return requestGuestUnlock(db, row.id, key) === 'declined'
              ? res
                  .status(409)
                  .json({ code: 'unlock_declined', error: 'Staff did not open this table', table })
              : res.status(202).json({ code: 'waiting_for_staff', table });
          }
          joinedBy = 'sticker';
        } else {
          return res.status(400).json({ error: 'A table code is required' });
        }
        const deviceToken = addGuestDevice(db, session.id, joinedBy);
        if (!deviceToken) {
          return res
            .status(429)
            .json({ code: 'devices_full', error: 'This table has too many phones. Ask staff.' });
        }
        res.json({ table, device_token: deviceToken });
      },
    );

    app.get('/api/guest/table', serverAppApiRateLimit, (req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
      const row = guestTableRow(req.query.table_id);
      if (!row) return res.status(404).json({ error: 'Table not found' });
      if (
        !findGuestDevice(getDatabase(), row.id, req.query.d) &&
        !verifyGuestTableToken(row.id, req.query.t) &&
        !verifyGuestStickerCode(row.id, row.guest_sticker_version, req.query.s)
      ) {
        return guestQrExpired(res);
      }
      res.json({ table: { id: row.id, name: row.number } });
    });

    // A seated guest's phone shows the table's cloud QR, so others at the table can order too.
    app.get('/api/guest/table-qr', serverAppApiRateLimit, async (req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
      const db = getDatabase();
      const row = guestTableRow(req.query.table_id);
      if (!row) return res.status(404).json({ error: 'Table not found' });
      if (!findGuestDevice(db, row.id, req.query.d)) return guestQrExpired(res);
      if (!cloudTableQrActive()) {
        return res.status(404).json({ code: 'cloud_qr_unavailable', error: 'No cloud table QR' });
      }
      try {
        const status = db.prepare('SELECT status FROM tables WHERE id = ?').get(row.id) as
          | { status: string | null }
          | undefined;
        const cloud = await storedCloudTableQr(
          { id: row.id, number: row.number, status: status?.status ?? null },
          getHttpRequestSignal(req),
        );
        res.setHeader('Cache-Control', 'no-store');
        res.json({
          table: { id: row.id, name: row.number },
          url: cloud.url,
          data_url: cloud.data_url,
        });
      } catch (error) {
        console.warn('[Server App] Cloud table QR unavailable for a guest:', error);
        res.status(503).json({ code: 'cloud_qr_unavailable', error: 'No cloud table QR' });
      }
    });

    app.get('/api/guest/order', serverAppApiRateLimit, (req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
      const db = getDatabase();
      const row = guestTableRow(req.query.table_id);
      if (!row) return res.status(404).json({ error: 'Table not found' });
      if (!findGuestDevice(db, row.id, req.query.d)) return guestQrExpired(res);
      const access = storeOrderAccess();
      res.json({
        order: guestTableOrder(db, row.id),
        as_of: new Date().toISOString(),
        order_access: { state: access.state, code: access.code },
      });
    });

    // Suggestion events from a guest phone; staff-only fields such as the order are never taken from it.
    app.post(
      '/api/guest/smart-menu/events',
      serverAppApiRateLimit,
      (req: Request, res: Response) => {
        if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
        if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
        const db = getDatabase();
        const row = guestTableRow(req.body?.table_id);
        if (!row) return res.status(404).json({ error: 'Table not found' });
        const guest = findGuestDevice(db, row.id, req.body?.d);
        if (!guest) return guestQrExpired(res);
        const events = Array.isArray(req.body?.events) ? req.body.events.slice(0, 50) : [];
        try {
          res.json(
            recordRecommendationEvents(
              db,
              events.map((event: Record<string, unknown>) => ({
                ...event,
                session_key:
                  typeof event.session_key === 'string' && event.session_key.startsWith('guest_')
                    ? event.session_key
                    : `guest_${guest.session.id}`,
                order_id: undefined,
              })),
              'guest',
              null,
            ),
          );
        } catch (error) {
          console.error('[Server App] Suggestion events failed:', error);
          res.status(500).json({ error: 'Internal server error' });
        }
      },
    );

    // A guest asks for the table's bill: staff get the same alert as a tableside request, nothing prints.
    app.post(
      '/api/guest/bill-request',
      serverAppApiRateLimit,
      guestBillRateLimit,
      (req: Request, res: Response) => {
        if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
        if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
        const db = getDatabase();
        const row = guestTableRow(req.body?.table_id);
        if (!row) return res.status(404).json({ error: 'Table not found' });
        if (!findGuestDevice(db, row.id, req.body?.device_token)) return guestQrExpired(res);
        const orderId = guestOpenOrderId(db, row.id);
        if (!orderId) {
          return res
            .status(409)
            .json({ code: 'no_open_order', error: 'This table has no order yet' });
        }
        try {
          ensureGuestUser();
          const order = requestOrderBill(db, orderId, GUEST_USER_ID) as {
            bill_requested_at: string | null;
          };
          notifyOrderUpdated();
          res.json({ bill_requested_at: order.bill_requested_at });
        } catch (err) {
          const error = err as { statusCode?: number; message?: string; code?: string };
          if (!error.statusCode) {
            console.error('[Server App] Guest bill request failed:', error);
            return res.status(500).json({ error: 'Could not request the bill' });
          }
          res
            .status(error.statusCode)
            .json({ error: error.message, ...(error.code ? { code: error.code } : {}) });
        }
      },
    );

    app.get('/api/guest/menu', serverAppApiRateLimit, async (req: Request, res: Response) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
      try {
        const menu = await guestMenu(async () => {
          ensureGuestUser();
          const [categories, products] = await trackHttpRequestWork(
            req,
            Promise.all([
              callMainApiAsGuest(req, 'GET', '/categories', { query: { active: 'true' } }),
              callMainApiAsGuest(req, 'GET', '/products', { query: { active: 'true' } }),
            ]),
          );
          if (categories.status >= 400 || products.status >= 400) return null;
          const db = getDatabase();
          return attachSmartMenu(
            db,
            attachBestsellers(
              db,
              attachMenuTranslations(db, {
                categories: categories.data?.categories ?? [],
                products: (products.data?.products ?? []).map(sanitizeGuestProduct),
              }),
            ),
          );
        });
        if (!menu) return res.status(502).json({ error: 'Could not load the menu' });
        await sendCachedJson(req, res, menu);
      } catch (error: any) {
        if (getHttpRequestSignal(req)?.aborted) return res.status(503).end();
        console.error('[Server App] Guest menu failed:', error);
        res.status(502).json({ error: 'Could not load the menu' });
      }
    });

    app.post(
      '/api/guest/order',
      serverAppApiRateLimit,
      guestOrderRateLimit,
      async (req: Request, res: Response) => {
        if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
        if (!isGuestQrOrderingEnabled()) return guestOrderingClosed(res);
        try {
          const db = getDatabase();
          const row = guestTableRow(req.body?.table_id);
          if (!row) return res.status(404).json({ error: 'Table not found' });
          const found = findGuestDevice(db, row.id, req.body?.device_token);
          if (!found) {
            const refused = checkGuestOrderAccess({
              table: guestTableAccess(db, row.id, req.body?.device_token),
            });
            return guestOrderRefused(res, row.id, refused.ok ? 'INVALID_TABLE_SESSION' : refused.code);
          }

          const sanitized = sanitizeGuestOrderItems(db, req.body?.items);
          if (!sanitized.ok) return res.status(400).json({ error: sanitized.error });
          const note = sanitizeGuestOrderNote(req.body?.special_instructions);
          if (note === false) return res.status(400).json({ error: 'The order note is too long' });

          // The page keeps one key until the order goes through, so a retry after a lost answer is a replay.
          const key = req.body?.idempotency_key;
          if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{8,80}$/.test(key)) {
            return res
              .status(400)
              .json({ error: 'An order key is required', code: 'idempotency_key_required' });
          }
          const items = sanitized.items;
          const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
          let counted = false;
          const outcome = await placeGuestOrder(req, { tableId: row.id, items, note, key, access: { table: 'open' } }, () => {
            const gate = gateGuestOrder(db, found, {
              quantity,
              key,
              payload: { items, note, device_id: found.device.id },
            });
            if (gate.kind === 'cooldown') {
              return {
                status: 429,
                body: {
                  code: 'order_cooldown',
                  error: 'Please wait a moment before ordering again',
                  retry_after: gate.retryAfter,
                },
              };
            }
            if (gate.kind === 'held') {
              return gate.rejected
                ? {
                    status: 409,
                    body: { code: 'order_rejected', error: 'Staff did not accept this order' },
                  }
                : { status: 202, body: { code: 'order_held', held: true } };
            }
            counted = true;
            return null;
          });
          if (outcome.kind === 'held') return res.status(outcome.status).json(outcome.body);
          if (outcome.kind === 'failed') {
            if (counted) releaseGuestOrderQuota(db, found.session.id, quantity);
            if (outcome.code && (ORDER_ACCESS_CODES as readonly string[]).includes(outcome.code)) {
              return guestOrderRefused(res, row.id, outcome.code as OrderAccessCode);
            }
            return res
              .status(outcome.status)
              .json({ error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) });
          }
          res
            .status(201)
            .json({ success: true, order_number: outcome.orderNumber, idempotency_key: key });
        } catch (error: any) {
          if (getHttpRequestSignal(req)?.aborted) return res.status(503).end();
          console.error('[Server App] Guest order failed:', error);
          res.status(502).json({ error: 'Could not send the order' });
        }
      },
    );

    app.get(
      '/api/settings/auto_lock_minutes',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) => forwardToMainApi(req, res, '/settings/auto_lock_minutes'),
    );
    app.get('/api/staff-ordering', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/staff-ordering'),
    );
    app.get('/api/categories', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/categories'),
    );
    app.get('/api/products', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/products'),
    );
    app.get('/api/products/popular', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/products/popular'),
    );
    app.get('/api/bestseller/badges', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/bestseller/badges'),
    );
    app.get('/api/smart-menu/menu-meta', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/smart-menu/menu-meta'),
    );
    app.post('/api/smart-menu/events', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/smart-menu/events'),
    );
    app.get('/api/quick-order', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/quick-order'),
    );
    app.put('/api/quick-order/prefs', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/quick-order/prefs'),
    );
    app.put(
      '/api/quick-order/store-pins',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) => forwardToMainApi(req, res, '/quick-order/store-pins'),
    );
    app.get('/api/products/:id/image', assetRateLimit, (req, res) => {
      if (!isServerAppEnabled()) return res.status(404).json({ error: 'Not found' });
      return forwardToMainApi(
        req,
        res,
        `/products/${encodeURIComponent(String(req.params.id))}/image`,
      );
    });
    app.get('/api/tables', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/tables'),
    );
    app.post(
      '/api/tables/:id/move-order',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/tables/${encodeURIComponent(String(req.params.id))}/move-order`,
        ),
    );
    app.get('/api/orders', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/orders'),
    );
    app.post('/api/orders', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/orders'),
    );
    app.get('/api/orders/:id', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, `/orders/${encodeURIComponent(String(req.params.id))}`),
    );
    app.post('/api/orders/:id/items', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, `/orders/${encodeURIComponent(String(req.params.id))}/items`),
    );
    app.get(
      '/api/tables/:id/guest-qr-audit',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/tables/${encodeURIComponent(String(req.params.id))}/guest-qr-audit`,
        ),
    );
    app.get('/api/guest-alerts', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/guest-alerts'),
    );
    for (const action of ['approve', 'dismiss']) {
      app.post(
        `/api/guest-alerts/:id/${action}`,
        serverAppApiRateLimit,
        requireServerAppAuth,
        (req, res) =>
          forwardToMainApi(
            req,
            res,
            `/guest-alerts/${encodeURIComponent(String(req.params.id))}/${action}`,
          ),
      );
    }
    for (const suffix of ['guest-session', 'guest-session/print']) {
      app.post(
        `/api/tables/:id/${suffix}`,
        serverAppApiRateLimit,
        requireServerAppAuth,
        (req, res) =>
          forwardToMainApi(
            req,
            res,
            `/tables/${encodeURIComponent(String(req.params.id))}/${suffix}`,
          ),
      );
    }
    app.delete(
      '/api/tables/:id/guest-session',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/tables/${encodeURIComponent(String(req.params.id))}/guest-session`,
        ),
    );
    app.post(
      '/api/tables/:id/move-order',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/tables/${encodeURIComponent(String(req.params.id))}/move-order`,
        ),
    );
    app.post(
      '/api/orders/:id/merge-table',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/orders/${encodeURIComponent(String(req.params.id))}/merge-table`,
        ),
    );
    app.post('/api/kds-alerts', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/kds-alerts'),
    );
    app.post(
      '/api/orders/:id/bill-request',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/orders/${encodeURIComponent(String(req.params.id))}/bill-request`,
        ),
    );
    app.post(
      '/api/orders/:id/items/confirm-served',
      serverAppApiRateLimit,
      requireServerAppAuth,
      (req, res) =>
        forwardToMainApi(
          req,
          res,
          `/orders/${encodeURIComponent(String(req.params.id))}/items/confirm-served`,
        ),
    );
    for (const action of [
      'cancel',
      'takeaway',
      'confirm-served',
      'approve-kitchen-price',
    ] as const) {
      app.patch(
        `/api/orders/:id/items/:itemId/${action}`,
        serverAppApiRateLimit,
        requireServerAppAuth,
        (req, res) =>
          forwardToMainApi(
            req,
            res,
            `/orders/${encodeURIComponent(String(req.params.id))}/items/${encodeURIComponent(String(req.params.itemId))}/${action}`,
          ),
      );
    }
    app.get('/api/customers-search', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/customers-search'),
    );
    app.get('/api/crm/lookup', serverAppApiRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/crm/lookup'),
    );
    const customerWriteRateLimit = expressRateLimit({
      windowMs: 60 * 1000,
      limit: 150,
      standardHeaders: true,
      legacyHeaders: false,
    });
    app.post('/api/customers', customerWriteRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/customers'),
    );
    const printForwardRateLimit = expressRateLimit({
      windowMs: 60 * 1000,
      limit: 30,
      standardHeaders: true,
      legacyHeaders: false,
    });
    app.post('/api/printers/print-kot', printForwardRateLimit, requireServerAppAuth, (req, res) =>
      forwardToMainApi(req, res, '/printers/print-kot'),
    );
    app.post(
      '/api/printers/print-bill',
      printForwardRateLimit,
      requireServerAppAuth,
      (req, res) => {
        if (!isServerBillPrintingEnabled()) {
          return res.status(403).json({
            error:
              'Bill printing is disabled for the Server Companion App. An owner or manager can enable it in Settings.',
            code: 'BILL_PRINTING_DISABLED',
          });
        }
        req.body = { orderId: req.body?.orderId, staffPrintOnce: true };
        return forwardToMainApi(req, res, '/printers/print-bill');
      },
    );

    const staticDir = getStaticDir();
    if (staticDir) {
      console.log(`[Server App] Serving static files from: ${staticDir}`);
      if (process.platform === 'win32') {
        app.use(staticRouteRateLimit(), (req: Request, _res: Response, next: NextFunction) => {
          if (req.path.includes('__next.')) {
            const rewritten = rewriteNextExportPath(req.path);
            if (rewritten !== req.path) {
              const fullPath = resolveContainedPath(staticDir, rewritten);
              if (fullPath && fs.existsSync(fullPath)) {
                req.url = rewritten;
              }
            }
          }
          next();
        });
      }
      // Hidden files in the build output (.env, editor leftovers) are never served.
      app.use((req: Request, res: Response, next: NextFunction) => {
        if (req.path.split('/').some((segment) => segment.startsWith('.'))) {
          res.status(404).end();
          return;
        }
        next();
      });
      app.use(hashedStaticAssets(staticDir));
      app.use(express.static(staticDir, { dotfiles: 'ignore', index: false }));
      app.get('/', (_req: Request, res: Response) => res.redirect('/server-standalone'));
      app.get('/*splat', staticRouteRateLimit(), (req: Request, res: Response) => {
        const routePath = resolveContainedPath(staticDir, `.${req.path}`, 'index.html');
        if (routePath && fs.existsSync(routePath)) {
          res.sendFile(routePath, { dotfiles: 'allow' });
        } else {
          res.sendFile(path.join(staticDir, 'server-standalone', 'index.html'), {
            dotfiles: 'allow',
          });
        }
      });
    } else {
      console.warn('[Server App] Static build not found. Run `npm run build:frontend` first.');
      app.get('/', (_req: Request, res: Response) => {
        res.send(`
          <html><body style="font-family:sans-serif;padding:2rem">
            <h2>Flo Server App - Build not found</h2>
            <p>Run <code>npm run build:frontend</code> then restart the app.</p>
          </body></html>
        `);
      });
    }

    app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
      console.error('[Server App] Error:', err);
      res.status(500).json({ error: 'Internal server error' });
    });

    const baseServerAppPort = parseInt(process.env.SERVER_APP_PORT || String(SERVER_APP_PORT), 10);
    let currentPort = baseServerAppPort;
    let attempts = 0;
    const listeningServer = http.createServer(app);
    serverApp = listeningServer;
    installHttpShutdownTracking(listeningServer);

    const tryListen = () => {
      const attemptedPort = currentPort;
      const onListening = () => {
        if (stopping) {
          try {
            listeningServer.close();
          } catch {
            return;
          }
          return;
        }
        startReject = null;
        listeningServer.off('error', onError);
        setServerAppPort(attemptedPort);
        console.log(
          `[Server App] HTTP server running on http://localhost:${getActiveServerAppPort()}`,
        );
        resolve();
        // Optional: the QR-ordering tunnel opens only on a paired POS and retries on its own.
        startQrRelay();
      };
      const onError = (err: NodeJS.ErrnoException) => {
        if (stopping) return;
        listeningServer.off('listening', onListening);
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
          attempts++;
          if (attempts >= 10) {
            const errorMsg = `[Server App] Failed to bind to any port after 10 attempts starting from ${baseServerAppPort}`;
            console.error(errorMsg);
            if (serverApp === listeningServer) serverApp = null;
            reject(new Error(errorMsg));
            return;
          }
          currentPort++;
          console.log(
            `[Server App] Port ${attemptedPort} in use (${err.code}), trying ${currentPort}`,
          );
          tryListen();
          return;
        }
        if (serverApp === listeningServer) serverApp = null;
        reject(err);
      };

      listeningServer.once('listening', onListening);
      listeningServer.once('error', onError);
      listeningServer.listen(attemptedPort, '0.0.0.0');
    };

    tryListen();
  });
}

export function stopServerApp(): Promise<void> {
  if (stopPromise) return stopPromise;

  stopping = true;
  stopQrRelay();
  const rejectStart = startReject;
  startReject = null;
  rejectStart?.(createShutdownCancellationError('Server App'));
  const serverToClose = serverApp;
  // Mark the server unavailable immediately while active requests drain.
  serverApp = null;

  stopPromise = closeServerResources(serverToClose, null, 'Server App').then(() => {
    console.log('[Server App] HTTP server stopped');
  });
  return stopPromise;
}

export function getServerAppPort(): number {
  return getActiveServerAppPort();
}

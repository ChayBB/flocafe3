import express, { type NextFunction, type Request, type Response } from 'express';
import * as fs from 'fs';
import * as http from 'http';
import * as https from 'https';
import * as path from 'path';
import { databaseMaintenanceMiddleware, getSettingValue, upsertSettings } from './db';
import { GUEST_JSON_BODY_LIMIT } from './http-limits';
import { createLocalQrGatewayApi } from './lib/local-qr-gateway-api';
import {
  branchQrHost,
  readGatewayCertificate,
  startGatewayCertificateRenewal,
  stopGatewayCertificateRenewal,
} from './services/qr-cloud/gateway-cert';
import { readConfig } from './services/qr-cloud/config';
import { startLocalOrderSync, stopLocalOrderSync } from './services/qr-cloud/local-order-sync';
import { closeServerResources, installHttpShutdownTracking } from './shutdown';

let server: http.Server | https.Server | null = null;
let port: number | null = null;
let stopPromise: Promise<void> | null = null;

/** Where the Cloud ordering page was built (`scripts/build-cloud-ordering.cjs`), if it was. */
function staticDir(): string | null {
  const configured = process.env.FLO_LOCAL_QR_GATEWAY_STATIC_DIR;
  const candidates = configured
    ? [path.resolve(configured)]
    : [
        path.join(__dirname, '../cloud-ordering'),
        path.join(process.resourcesPath || '', 'cloud-ordering'),
      ];
  return candidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) ?? null;
}

/** The guest-only listener: the Cloud customer API and page, nothing a staff device uses. */
export function createLocalQrGatewayApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });
  app.use('/api', express.json({ limit: GUEST_JSON_BODY_LIMIT }));
  app.use(
    '/api',
    (error: { type?: string } | undefined, _req: Request, res: Response, next: NextFunction) => {
      if (error?.type === 'entity.too.large') {
        return res.status(413).json({ error: 'order too large', code: 'body_too_large' });
      }
      if (error?.type === 'entity.parse.failed')
        return res.status(400).json({ error: 'invalid json' });
      next(error);
    },
  );
  app.use('/api', databaseMaintenanceMiddleware);
  app.use('/api/v1', createLocalQrGatewayApi());
  app.use('/api', (_req: Request, res: Response) => res.status(404).json({ error: 'not found' }));
  const dir = staticDir();
  if (dir) {
    app.use(express.static(dir, { dotfiles: 'ignore', index: 'index.html' }));
  }
  app.use((_req: Request, res: Response) => res.status(404).json({ error: 'not found' }));
  app.use((error: Error, _req: Request, res: Response, _next: NextFunction) => {
    console.error('[Local QR] Error:', error);
    res.status(500).json({ error: 'internal error' });
  });
  return app;
}

export const LOCAL_QR_GATEWAY_DEFAULT_PORT = 3010;
const ENABLED_KEY = 'local_qr_gateway_enabled';
const PORT_KEY = 'local_qr_gateway_port';

let lastError: string | null = null;

function validPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535;
}

/** Saved gateway settings: off unless the owner turns it on. */
export function readLocalQrGatewaySettings(): { enabled: boolean; port: number } {
  const port = Number(getSettingValue(PORT_KEY));
  return {
    enabled: getSettingValue(ENABLED_KEY) === 'true',
    port: validPort(port) ? port : LOCAL_QR_GATEWAY_DEFAULT_PORT,
  };
}

export function saveLocalQrGatewaySettings(next: { enabled: boolean; port: number }): void {
  upsertSettings({ [ENABLED_KEY]: next.enabled ? 'true' : 'false', [PORT_KEY]: String(next.port) });
}

/** The environment (tests, E2E) wins; otherwise the saved settings, listening on every interface. */
function listenTarget(): { port: number; host: string; source: 'env' | 'settings' } | null {
  const raw = process.env.FLO_LOCAL_QR_GATEWAY_PORT?.trim();
  if (raw) {
    const parsed = Number(raw);
    if (!validPort(parsed)) {
      console.warn(`[Local QR] Ignoring FLO_LOCAL_QR_GATEWAY_PORT=${raw}`);
      return null;
    }
    return {
      port: parsed,
      host: process.env.FLO_LOCAL_QR_GATEWAY_HOST?.trim() || '127.0.0.1',
      source: 'env',
    };
  }
  const saved = readLocalQrGatewaySettings();
  return saved.enabled ? { port: saved.port, host: '0.0.0.0', source: 'settings' } : null;
}

let listeningOn: { host: string; source: 'env' | 'settings'; protocol: 'http' | 'https' } | null =
  null;

/** Starts the gateway when configured. Never throws: Mode C is optional and must not block the POS. */
export async function startLocalQrGateway(): Promise<void> {
  const target = listenTarget();
  if (!target || server) return;
  stopPromise = null;
  lastError = null;
  const certificate = readGatewayCertificate(branchQrHost());
  const app = createLocalQrGatewayApp();
  const listening = certificate
    ? https.createServer(
        { key: certificate.key, cert: certificate.cert, minVersion: 'TLSv1.2' },
        app,
      )
    : http.createServer(app);
  const protocol = certificate ? 'https' : 'http';
  installHttpShutdownTracking(listening);
  try {
    await new Promise<void>((resolve, reject) => {
      listening.once('error', reject);
      listening.listen(target.port, target.host, () => {
        listening.off('error', reject);
        resolve();
      });
    });
  } catch (error) {
    lastError = (error as NodeJS.ErrnoException)?.code ?? 'start_failed';
    console.error('[Local QR] Gateway did not start:', error);
    return;
  }
  server = listening;
  port = (listening.address() as { port: number }).port;
  listeningOn = { host: target.host, source: target.source, protocol };
  console.log(`[Local QR] Gateway on ${protocol}://${target.host}:${port}`);
  if (target.source === 'settings') {
    startLocalOrderSync();
    startGatewayCertificateRenewal(
      () => void restartLocalQrGateway(),
      () => readLocalQrGatewaySettings().enabled && readConfig().mode === 'integrated',
    );
  }
}

/** Applies changed settings: stops the running gateway and starts it again if still wanted. */
export async function restartLocalQrGateway(): Promise<void> {
  await stopLocalQrGateway();
  stopPromise = null;
  await startLocalQrGateway();
}

export function localQrGatewayRuntime() {
  return {
    running: server !== null,
    port,
    host: listeningOn?.host ?? null,
    protocol: listeningOn?.protocol ?? null,
    page_available: staticDir() !== null,
    source:
      listeningOn?.source ?? (process.env.FLO_LOCAL_QR_GATEWAY_PORT?.trim() ? 'env' : 'settings'),
    error: lastError,
  };
}

export function stopLocalQrGateway(): Promise<void> {
  if (stopPromise) return stopPromise;
  stopGatewayCertificateRenewal();
  stopLocalOrderSync();
  const closing = server;
  server = null;
  port = null;
  listeningOn = null;
  stopPromise = closeServerResources(closing, null, 'Local QR gateway');
  return stopPromise;
}

export function getLocalQrGatewayPort(): number | null {
  return port;
}

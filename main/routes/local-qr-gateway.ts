import { Router, type Request, type Response } from 'express';
import { isGuestQrOrderingEnabled } from '../db';
import { runLocalQrGatewaySelfCheck } from '../lib/local-qr-gateway-self-check';
import {
  isServerAppGuestRoutesEnabled,
  setServerAppGuestRoutesEnabled,
} from '../lib/server-app-guest-routes';
import { getAllLocalIPs, getLocalIP } from '../server-state';
import { requirePermission } from '../services/authorization';
import { storeOrderAccess } from '../services/guest-order-access';
import { readConfig } from '../services/qr-cloud/config';
import { localOrderSyncStatus } from '../services/qr-cloud/local-order-sync';
import {
  branchQrHost,
  gatewayCertificateStatus,
  runGatewayCertificateSync,
} from '../services/qr-cloud/gateway-cert';
import {
  localQrGatewayRuntime,
  readLocalQrGatewaySettings,
  restartLocalQrGateway,
  saveLocalQrGatewaySettings,
} from '../local-qr-gateway';

const router = Router();
const RESERVED_PORTS = new Set([3001, 3002, 3003]);

function ordering() {
  const { state, code, business_date } = storeOrderAccess();
  return { state, code, business_date };
}

function status() {
  const settings = readLocalQrGatewaySettings();
  const cloud = readConfig();
  return {
    cloud_enabled: cloud.mode === 'integrated' && cloud.enabled,
    settings,
    runtime: localQrGatewayRuntime(),
    network: { primary_ip: getLocalIP(), addresses: getAllLocalIPs() },
    branch_host: branchQrHost(),
    certificate: gatewayCertificateStatus(),
    guest_qr_enabled: isGuestQrOrderingEnabled(),
    ordering: ordering(),
    duplicate_protection: true,
    server_app_guest_routes: isServerAppGuestRoutesEnabled(),
    cloud_sync: localOrderSyncStatus(),
  };
}

router.get('/', requirePermission('settings.view'), (_req: Request, res: Response) => {
  res.json(status());
});

router.put('/', requirePermission('settings.manage'), async (req: Request, res: Response) => {
  const enabled = req.body?.enabled;
  const port = Number(req.body?.port);
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled must be true or false', code: 'invalid_enabled' });
    return;
  }
  if (
    !Number.isInteger(port) ||
    (port !== 443 && port < 1024) ||
    port > 65535 ||
    RESERVED_PORTS.has(port)
  ) {
    res
      .status(400)
      .json({ error: 'port must be 443 or 1024-65535, not 3001-3003', code: 'invalid_port' });
    return;
  }
  const guestRoutes = req.body?.server_app_guest_routes;
  if (guestRoutes !== undefined && typeof guestRoutes !== 'boolean') {
    res.status(400).json({
      error: 'server_app_guest_routes must be true or false',
      code: 'invalid_server_app_guest_routes',
    });
    return;
  }
  if (typeof guestRoutes === 'boolean') setServerAppGuestRoutesEnabled(guestRoutes);
  saveLocalQrGatewaySettings({ enabled, port });
  await restartLocalQrGateway();
  res.json(status());
});

/** Checks each step a phone takes to order over the shop Wi-Fi, from DNS to the TLS handshake. */
router.post(
  '/self-check',
  requirePermission('settings.view'),
  async (_req: Request, res: Response) => {
    res.json({ checked_at: new Date().toISOString(), checks: await runLocalQrGatewaySelfCheck() });
  },
);

/** Requests or collects the branch certificate now; the gateway switches to HTTPS once installed. */
router.post(
  '/certificate',
  requirePermission('settings.manage'),
  async (_req: Request, res: Response) => {
    const result = await runGatewayCertificateSync();
    if (result === 'installed' && readLocalQrGatewaySettings().enabled)
      await restartLocalQrGateway();
    res.json({ result, ...status() });
  },
);

export { branchQrHost };
export { router as localQrGatewayRoutes };

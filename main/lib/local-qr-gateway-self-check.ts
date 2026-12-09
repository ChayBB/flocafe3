import * as http from 'http';
import * as https from 'https';
import { promises as dns } from 'node:dns';
import { X509Certificate } from 'node:crypto';
import type { TLSSocket } from 'node:tls';
import { isGuestQrOrderingEnabled } from '../db';
import { localQrGatewayRuntime, readLocalQrGatewaySettings } from '../local-qr-gateway';
import { getAllLocalIPs, getLocalIP } from '../server-state';
import { guestOrderAccess } from '../services/guest-order-access';
import {
  branchQrHost,
  gatewayCertificateStatus,
  readGatewayCertificate,
} from '../services/qr-cloud/gateway-cert';
import { localOrderSyncStatus } from '../services/qr-cloud/local-order-sync';

const TIMEOUT_MS = 3000;
const DAY_MS = 86_400_000;
const EXPIRY_WARNING_DAYS = 14;

export type SelfCheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

export interface SelfCheck {
  id:
    | 'gateway'
    | 'page'
    | 'port'
    | 'domain'
    | 'dns'
    | 'certificate'
    | 'reach'
    | 'ordering'
    | 'sync';
  status: SelfCheckStatus;
  code: string;
  params: Record<string, string>;
}

function check(
  id: SelfCheck['id'],
  status: SelfCheckStatus,
  code: string,
  params: Record<string, string> = {},
): SelfCheck {
  return { id, status, code, params };
}

function withTimeout<T>(work: Promise<T>): Promise<T> {
  return Promise.race([
    work,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })),
        TIMEOUT_MS,
      ).unref?.(),
    ),
  ]);
}

/** Resolves the branch host with this POS's resolver, the shop DNS the phones should use too. */
export async function lookupBranchHost(host: string) {
  const local = new Set(getAllLocalIPs());
  try {
    const answers = await withTimeout(dns.lookup(host, { all: true, family: 4 }));
    const addresses = answers.map((answer) => answer.address);
    return {
      addresses,
      points_here: addresses.length > 0 && addresses.every((address) => local.has(address)),
      error: null,
    };
  } catch (error) {
    return {
      addresses: [] as string[],
      points_here: false,
      error: (error as NodeJS.ErrnoException).code ?? 'lookup_failed',
    };
  }
}

interface Probe {
  reached: boolean;
  error: string | null;
  authorized: boolean;
  authorizationError: string | null;
  fingerprint: string | null;
}

/** Opens the gateway the way a phone on the shop Wi-Fi does: its LAN address, the branch name. */
function probe(protocol: 'http' | 'https', address: string, port: number, host: string | null) {
  return new Promise<Probe>((resolve) => {
    const options = { host: address, port, path: '/', method: 'GET', timeout: TIMEOUT_MS };
    const request =
      protocol === 'https'
        ? https.request({
            ...options,
            servername: host ?? undefined,
            headers: host ? { Host: host } : undefined,
            rejectUnauthorized: false,
            agent: false,
          })
        : http.request({ ...options, agent: false });
    request.once('response', (response) => {
      const socket = response.socket as TLSSocket;
      const peer = protocol === 'https' ? socket.getPeerCertificate() : null;
      const result: Probe = {
        reached: true,
        error: null,
        authorized: protocol === 'https' ? socket.authorized : false,
        authorizationError:
          protocol === 'https' && socket.authorizationError
            ? String(socket.authorizationError)
            : null,
        fingerprint: peer?.fingerprint256 ?? null,
      };
      response.resume();
      resolve(result);
    });
    request.once('timeout', () =>
      request.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEOUT' })),
    );
    request.once('error', (error: NodeJS.ErrnoException) =>
      resolve({
        reached: false,
        error: error.code ?? 'request_failed',
        authorized: false,
        authorizationError: null,
        fingerprint: null,
      }),
    );
    request.end();
  });
}

/** Everything a phone needs to order over the shop Wi-Fi, checked from this POS in order. */
export async function runLocalQrGatewaySelfCheck(now = Date.now()): Promise<SelfCheck[]> {
  const runtime = localQrGatewayRuntime();
  const settings = readLocalQrGatewaySettings();
  const host = branchQrHost();
  const certificate = gatewayCertificateStatus();
  const checks: SelfCheck[] = [];

  checks.push(
    runtime.running
      ? check('gateway', 'ok', 'gateway_running', {
          port: String(runtime.port),
          protocol: (runtime.protocol ?? 'http').toUpperCase(),
        })
      : runtime.error
        ? check('gateway', 'fail', 'gateway_error', {
            code: runtime.error,
            port: String(settings.port),
          })
        : check('gateway', 'fail', 'gateway_off'),
  );
  checks.push(
    runtime.page_available ? check('page', 'ok', 'page_ok') : check('page', 'fail', 'page_missing'),
  );
  const port = runtime.port ?? settings.port;
  checks.push(
    port === 443
      ? check('port', 'ok', 'port_standard')
      : check('port', 'warn', 'port_custom', { port: String(port) }),
  );
  checks.push(
    host ? check('domain', 'ok', 'domain_ok', { host }) : check('domain', 'fail', 'domain_none'),
  );

  if (!host) {
    checks.push(check('dns', 'skip', 'dns_skipped'));
  } else {
    const answer = await lookupBranchHost(host);
    const addresses = answer.addresses.join(', ');
    checks.push(
      answer.error
        ? check('dns', 'fail', 'dns_failed', { host, code: answer.error })
        : answer.points_here
          ? check('dns', 'ok', 'dns_here', { host, addresses })
          : check('dns', 'fail', 'dns_elsewhere', { host, addresses }),
    );
  }

  const installed = readGatewayCertificate(host);
  if (!host) {
    checks.push(check('certificate', 'skip', 'cert_skipped'));
  } else if (!installed) {
    checks.push(
      certificate.state === 'pending'
        ? check('certificate', 'warn', 'cert_pending')
        : check('certificate', 'fail', 'cert_none'),
    );
  } else {
    const days = Math.floor((installed.notAfter.getTime() - now) / DAY_MS);
    const params = { date: installed.notAfter.toISOString(), days: String(days) };
    checks.push(
      days < EXPIRY_WARNING_DAYS
        ? check('certificate', 'warn', 'cert_expiring', params)
        : check('certificate', 'ok', 'cert_ok', params),
    );
  }

  if (!runtime.running || runtime.port === null) {
    checks.push(check('reach', 'skip', 'reach_skipped'));
  } else {
    const loopbackOnly = runtime.host === '127.0.0.1';
    const address = loopbackOnly ? '127.0.0.1' : getLocalIP();
    const protocol = runtime.protocol ?? 'http';
    const result = await probe(protocol, address, runtime.port, host);
    const served = installed ? new X509Certificate(installed.cert).fingerprint256 : null;
    checks.push(
      !result.reached
        ? check('reach', 'fail', 'reach_failed', { address, code: result.error ?? 'failed' })
        : loopbackOnly
          ? check('reach', 'warn', 'reach_loopback', { address })
          : protocol === 'http'
            ? check('reach', 'warn', 'reach_http', { address })
            : result.fingerprint !== served
              ? check('reach', 'fail', 'reach_wrong_cert', { address })
              : !result.authorized
                ? check('reach', 'warn', 'reach_untrusted', {
                    address,
                    code: result.authorizationError ?? 'untrusted',
                  })
                : check('reach', 'ok', 'reach_ok', { address }),
    );
  }

  const access = guestOrderAccess();
  checks.push(
    !isGuestQrOrderingEnabled()
      ? check('ordering', 'warn', 'ordering_qr_off')
      : access && access.state !== 'OPEN'
        ? check('ordering', 'warn', 'ordering_closed', { state: access.state })
        : check('ordering', 'ok', 'ordering_open'),
  );

  const sync = localOrderSyncStatus();
  checks.push(
    !sync.available
      ? check('sync', 'skip', 'sync_off')
      : sync.rejected > 0
        ? check('sync', 'warn', 'sync_rejected', { count: String(sync.rejected) })
        : !sync.menu_ids_ready
          ? check('sync', 'warn', 'sync_menu_ids')
          : sync.last_error
            ? check('sync', 'warn', 'sync_error', {
                code: sync.last_error,
                pending: String(sync.pending),
              })
            : check('sync', 'ok', 'sync_ok', { pending: String(sync.pending) }),
  );
  return checks;
}

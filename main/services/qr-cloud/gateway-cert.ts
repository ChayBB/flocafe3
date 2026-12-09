import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { electronSecretStorage, type SecretStorage } from '../../security/lan-tls/ca-store';
import { createCertificateRequest, generateKeyPair } from '../../security/lan-tls/x509';
import {
  QrCloudClientError,
  readConnectorGatewayCertificate,
  requestConnectorGatewayCertificate,
} from './client';
import { readConfig, readConnectorSetting } from './config';
import { openInbox } from './inbox';
import { readApprovedCa } from './tls';

const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
const PENDING_CHECK_MS = 60 * 1000;
const IDLE_CHECK_MS = 6 * 60 * 60 * 1000;
const KEY_FILE = 'key.enc';
const CERT_FILE = 'cert.pem';
const PENDING_KEY_FILE = 'pending-key.enc';
const META_FILE = 'meta.json';

interface Meta {
  host: string | null;
  pending_host: string | null;
  last_error: string | null;
  checked_at: string | null;
}

let storageOverride: SecretStorage | null = null;

/** Tests swap Electron safeStorage for a stand-in. */
export function setGatewaySecretStorage(storage: SecretStorage | null): void {
  storageOverride = storage;
}

function storage(): SecretStorage {
  return storageOverride ?? electronSecretStorage();
}

function directory(): string {
  const configured = process.env.FLO_QR_GATEWAY_CERT_DIR;
  if (configured) return configured;
  const { app } = require('electron') as typeof import('electron');
  return path.join(app.getPath('userData'), 'qr-gateway');
}

function file(name: string): string {
  return path.join(directory(), name);
}

function writePrivate(name: string, data: string | Buffer): void {
  fs.mkdirSync(directory(), { recursive: true, mode: 0o700 });
  const target = file(name);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, data, { mode: 0o600 });
  fs.renameSync(temp, target);
}

function readMeta(): Meta {
  try {
    return { ...emptyMeta(), ...JSON.parse(fs.readFileSync(file(META_FILE), 'utf8')) };
  } catch {
    return emptyMeta();
  }
}

function emptyMeta(): Meta {
  return { host: null, pending_host: null, last_error: null, checked_at: null };
}

function writeMeta(patch: Partial<Meta>): Meta {
  const next = { ...readMeta(), ...patch, checked_at: new Date().toISOString() };
  writePrivate(META_FILE, JSON.stringify(next));
  return next;
}

function readKey(name: string): string | null {
  try {
    return storage().decrypt(fs.readFileSync(file(name)));
  } catch {
    return null;
  }
}

/** The branch QR host on the stickers the Cloud issued for this POS, if any are on one. */
export function branchQrHost(): string | null {
  const rows = openInbox()
    .prepare('SELECT url FROM table_qr_links WHERE cloud_url = ?')
    .all(readConfig().cloudUrl) as { url: string }[];
  for (const row of rows) {
    const host = URL.parse(row.url)?.hostname.toLowerCase();
    if (host && /^qr-[a-z0-9-]+\./.test(host)) return host;
  }
  return null;
}

export interface GatewayCertificate {
  key: string;
  cert: string;
  notAfter: Date;
}

/** The installed certificate and key, when they match each other, cover `host` and are unexpired. */
export function readGatewayCertificate(host: string | null): GatewayCertificate | null {
  if (!host) return null;
  let cert: string;
  try {
    cert = fs.readFileSync(file(CERT_FILE), 'utf8');
  } catch {
    return null;
  }
  const key = readKey(KEY_FILE);
  if (!key) return null;
  try {
    const leaf = new X509Certificate(cert);
    const notAfter = new Date(leaf.validTo);
    if (!leaf.checkHost(host) || notAfter.getTime() <= Date.now()) return null;
    if (!leaf.checkPrivateKey(createPrivateKey(key))) return null;
    return { key, cert, notAfter };
  } catch {
    return null;
  }
}

export interface GatewayCertificateStatus {
  host: string | null;
  state: 'no_host' | 'none' | 'pending' | 'installed' | 'renewing';
  not_after: string | null;
  last_error: string | null;
  checked_at: string | null;
  secure_storage: boolean;
}

export function gatewayCertificateStatus(): GatewayCertificateStatus {
  const host = branchQrHost();
  const meta = readMeta();
  const installed = readGatewayCertificate(host);
  const pending = meta.pending_host === host && fs.existsSync(file(PENDING_KEY_FILE));
  return {
    host,
    state: !host
      ? 'no_host'
      : installed
        ? pending
          ? 'renewing'
          : 'installed'
        : pending
          ? 'pending'
          : 'none',
    not_after: installed?.notAfter.toISOString() ?? null,
    last_error: meta.last_error,
    checked_at: meta.checked_at,
    secure_storage: storage().isAvailable(),
  };
}

function connectorOptions() {
  const config = readConfig();
  return {
    config,
    token: readConnectorSetting(),
    caPem: readApprovedCa()?.pem,
    signal: AbortSignal.timeout(config.timeoutMs),
  };
}

function errorCode(error: unknown): string {
  if (error instanceof QrCloudClientError)
    return error.detail ? `${error.code}:${error.detail}` : error.code;
  return (error as { code?: string })?.code ?? 'failed';
}

interface CloudView {
  state?: unknown;
  host?: unknown;
  certificate_pem?: unknown;
  error?: unknown;
}

function install(host: string, pendingKey: string, chain: string): boolean {
  const leaf = new X509Certificate(chain);
  if (!leaf.checkHost(host) || new Date(leaf.validTo).getTime() <= Date.now()) return false;
  const pendingPublic = createPublicKey(pendingKey).export({ type: 'spki', format: 'der' });
  if (!leaf.publicKey.export({ type: 'spki', format: 'der' }).equals(pendingPublic)) return false;
  writePrivate(KEY_FILE, storage().encrypt(pendingKey));
  writePrivate(CERT_FILE, chain);
  fs.rmSync(file(PENDING_KEY_FILE), { force: true });
  writeMeta({ host, pending_host: null, last_error: null });
  return true;
}

export type GatewayCertificateSync = 'no_host' | 'current' | 'pending' | 'installed' | 'failed';

/**
 * Keeps the gateway certificate current: makes a key and CSR on this PC, sends only the CSR to the
 * Cloud, and installs the chain once it is issued. The private key never leaves this PC.
 */
export async function syncGatewayCertificate(force = false): Promise<GatewayCertificateSync> {
  const host = branchQrHost();
  if (!host) return 'no_host';
  const installed = readGatewayCertificate(host);
  const meta = readMeta();
  const pendingKey = meta.pending_host === host ? readKey(PENDING_KEY_FILE) : null;
  if (
    !pendingKey &&
    !force &&
    installed &&
    installed.notAfter.getTime() - Date.now() > RENEW_BEFORE_MS
  ) {
    return 'current';
  }
  if (!storage().isAvailable()) {
    writeMeta({ last_error: 'secure_storage_unavailable' });
    return 'failed';
  }
  try {
    if (pendingKey) {
      const view = (await readConnectorGatewayCertificate(connectorOptions())) as CloudView;
      if (
        view?.host === host &&
        view.state === 'issued' &&
        typeof view.certificate_pem === 'string'
      ) {
        if (install(host, pendingKey, view.certificate_pem)) return 'installed';
      } else if (view?.host === host && view.state === 'pending') {
        writeMeta({ last_error: null });
        return 'pending';
      } else if (view?.host === host && view.state === 'failed') {
        writeMeta({ last_error: typeof view.error === 'string' ? view.error : 'issuance_failed' });
      }
    }
    const key = generateKeyPair();
    const keyPem = key.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    writePrivate(PENDING_KEY_FILE, storage().encrypt(keyPem));
    writeMeta({ pending_host: host });
    const view = (await requestConnectorGatewayCertificate(
      connectorOptions(),
      createCertificateRequest(host, key),
    )) as CloudView;
    if (
      view?.state === 'issued' &&
      typeof view.certificate_pem === 'string' &&
      install(host, keyPem, view.certificate_pem)
    ) {
      return 'installed';
    }
    if (view?.state === 'pending') {
      writeMeta({ last_error: null });
      return 'pending';
    }
    writeMeta({ last_error: typeof view?.error === 'string' ? view.error : 'unexpected_response' });
    return 'failed';
  } catch (error) {
    writeMeta({ last_error: errorCode(error) });
    return 'failed';
  }
}

let timer: NodeJS.Timeout | null = null;
let syncing: Promise<GatewayCertificateSync> | null = null;

/** One sync at a time, whether from the timer or the settings page. */
export function runGatewayCertificateSync(force = false): Promise<GatewayCertificateSync> {
  syncing ??= syncGatewayCertificate(force).finally(() => {
    syncing = null;
  });
  return syncing;
}

/** Checks every minute while a request is pending, else every six hours. */
export function startGatewayCertificateRenewal(
  onInstalled: () => void,
  wanted: () => boolean,
): void {
  stopGatewayCertificateRenewal();
  const tick = async () => {
    let result: GatewayCertificateSync = 'current';
    if (wanted()) {
      try {
        result = await runGatewayCertificateSync();
      } catch (error) {
        console.warn('[Local QR] Certificate check failed:', error);
      }
      if (result === 'installed') onInstalled();
    }
    timer = setTimeout(tick, result === 'pending' ? PENDING_CHECK_MS : IDLE_CHECK_MS);
    timer.unref?.();
  };
  timer = setTimeout(tick, 5000);
  timer.unref?.();
}

export function stopGatewayCertificateRenewal(): void {
  if (timer) clearTimeout(timer);
  timer = null;
}

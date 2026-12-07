/** Sends a small health heartbeat to the Cloud on its own timer; it never touches order, KOT, KDS or payment paths. */

import * as fs from 'fs';
import * as os from 'os';
import { getDatabase } from '../../db';
import { postConnectorHeartbeat } from './client';
import { readConfig, readConnectorSetting, type QrCloudConfig } from './config';
import { inboxDirectory } from './inbox';
import { KITCHEN_ON_TIME_MINUTES } from '../owner-metrics';
import { lastOwnerReportSuccessAt } from './owner-report';
import { printHealth } from './print-health';
import { portalOutboxStats } from './event-outbox';
import { readApprovedCa } from './tls';
import { orderAccessSnapshot } from '../guest-order-access';

type ServiceState = 'ok' | 'warning' | 'error' | 'unknown' | 'off';
interface Service {
  status: ServiceState;
  detail?: string;
  at?: string;
}

export interface HeartbeatPayload {
  v: 1;
  sent_at: string;
  app_version: string;
  device: { os: string; os_release: string; arch: string; device_name: string; uptime_s: number };
  health: {
    cpu_percent: number | null;
    ram_used_percent: number | null;
    ram_total_mb: number | null;
    disk_used_percent: number | null;
    disk_free_mb: number | null;
  };
  business_open: boolean | null;
  /** What the Cloud enforces for public QR orders between beats. */
  order_access?: ReturnType<typeof orderAccessSnapshot>;
  services: Record<string, Service>;
  sync: {
    report_last_success_at: string | null;
    outbox_pending?: number;
    outbox_oldest_s?: number;
  };
  kitchen_standard_minutes: number;
}

export interface HeartbeatProbes {
  connectorState(): string;
  localApiRunning(): boolean | null;
  kdsRunning(): boolean | null;
}

const DEFAULT_INTERVAL_MS = 30_000;
const MIN_INTERVAL_MS = 15_000;
const MAX_INTERVAL_MS = 300_000;
const REPORT_STALE_MS = 15 * 60_000;

let timer: ReturnType<typeof setTimeout> | null = null;
let generation = 0;
let intervalMs = DEFAULT_INTERVAL_MS;
let failures = 0;
let lastCpu: { idle: number; total: number } | null = null;
let probes: HeartbeatProbes | null = null;
let lastResult: { at: string; ok: boolean; code?: string } | null = null;

const round = (value: number) => Math.round(value * 10) / 10;

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    idle += cpu.times.idle;
    total += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.irq + cpu.times.idle;
  }
  return { idle, total };
}

/** CPU busy share since the previous heartbeat; null on the first one (no evidence yet). */
function cpuPercent(): number | null {
  const now = cpuTimes();
  const before = lastCpu;
  lastCpu = now;
  if (!before || now.total <= before.total) return null;
  return round(
    Math.min(100, Math.max(0, (1 - (now.idle - before.idle) / (now.total - before.total)) * 100)),
  );
}

function diskUsage(): { used: number | null; freeMb: number | null } {
  try {
    const stats = fs.statfsSync(inboxDirectory());
    const total = stats.blocks * stats.bsize;
    const free = stats.bavail * stats.bsize;
    if (!total) return { used: null, freeMb: null };
    return { used: round(((total - free) / total) * 100), freeMb: Math.floor(free / 1048576) };
  } catch {
    return { used: null, freeMb: null };
  }
}

/** True with an open cash session or active orders; false only for shops that use cash sessions; otherwise unknown. */
export function businessOpen(): boolean | null {
  try {
    const db = getDatabase();
    const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
    if (count("SELECT COUNT(*) AS n FROM cash_sessions WHERE status = 'open'") > 0) return true;
    if (
      count(
        "SELECT COUNT(*) AS n FROM orders WHERE status NOT IN ('completed', 'cancelled') AND created_at >= datetime('now', '-12 hours')",
      ) > 0
    )
      return true;
    return count(
      "SELECT COUNT(*) AS n FROM cash_sessions WHERE opened_at >= datetime('now', '-30 days')",
    ) > 0
      ? false
      : null;
  } catch {
    return null;
  }
}

function databaseService(): Service {
  try {
    getDatabase().prepare('SELECT 1').get();
    return { status: 'ok' };
  } catch {
    return { status: 'error', detail: 'query failed' };
  }
}

function connectorService(state: string): Service {
  if (state === 'CONNECTED_POLLING') return { status: 'ok' };
  if (state === 'DISABLED') return { status: 'off' };
  if (state === 'DEGRADED') return { status: 'warning', detail: 'degraded' };
  if (state === 'OFFLINE' || state === 'AUTH_FAILED' || state === 'TLS_FAILED')
    return { status: 'error', detail: state.toLowerCase() };
  return { status: 'unknown', detail: state.toLowerCase() };
}

function reportService(): Service {
  const last = lastOwnerReportSuccessAt();
  if (!last) return { status: 'unknown', detail: 'no report sent since start' };
  const age = Date.now() - Date.parse(last);
  return age <= REPORT_STALE_MS
    ? { status: 'ok', at: last }
    : { status: 'warning', detail: 'reports delayed', at: last };
}

const running = (value: boolean | null, label: string): Service =>
  value === null
    ? { status: 'unknown' }
    : value
      ? { status: 'ok' }
      : { status: 'error', detail: `${label} not running` };

export function buildHeartbeat(
  config: QrCloudConfig,
  appVersion: string,
  activeProbes: HeartbeatProbes,
): HeartbeatPayload {
  const total = os.totalmem();
  const disk = diskUsage();
  const state = activeProbes.connectorState();
  const connector = connectorService(state);
  return {
    v: 1,
    sent_at: new Date().toISOString(),
    app_version: appVersion.slice(0, 40) || 'unknown',
    device: {
      os: os.platform(),
      os_release: os.release().slice(0, 60),
      arch: os.arch(),
      device_name: os.hostname().slice(0, 64),
      uptime_s: Math.floor(os.uptime()),
    },
    health: {
      cpu_percent: cpuPercent(),
      ram_used_percent: total ? round(((total - os.freemem()) / total) * 100) : null,
      ram_total_mb: total ? Math.floor(total / 1048576) : null,
      disk_used_percent: disk.used,
      disk_free_mb: disk.freeMb,
    },
    business_open: businessOpen(),
    ...orderAccessField(),
    services: {
      local_api: running(activeProbes.localApiRunning(), 'local API'),
      database: databaseService(),
      qr_connector: connector,
      qr_ordering: !config.enabled
        ? { status: 'off' }
        : connector.status === 'ok'
          ? { status: 'ok' }
          : { status: connector.status, detail: 'connector not connected' },
      kds: running(activeProbes.kdsRunning(), 'KDS server'),
      cloud_sync: reportService(),
      printer: printHealth(),
    },
    sync: { report_last_success_at: lastOwnerReportSuccessAt(), ...outboxSync() },
    kitchen_standard_minutes: KITCHEN_ON_TIME_MINUTES,
  };
}

function orderAccessField(): { order_access?: ReturnType<typeof orderAccessSnapshot> } {
  try {
    return { order_access: orderAccessSnapshot() };
  } catch {
    // Without a snapshot the Cloud refuses public QR orders, which is the safe side.
    return {};
  }
}

function outboxSync(): { outbox_pending?: number; outbox_oldest_s?: number } {
  const stats = portalOutboxStats();
  return stats ? { outbox_pending: stats.pending, outbox_oldest_s: stats.oldest_s } : {};
}

function appVersion(): string {
  try {
    const { app } = require('electron') as { app?: { getVersion(): string } };
    if (app) return app.getVersion();
  } catch {
    // Plain Node.
  }
  return process.env.npm_package_version ?? 'unknown';
}

function schedule(at: number, delay: number) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void beat(at), delay);
}

async function beat(at: number): Promise<void> {
  if (at !== generation || !probes) return;
  const config = readConfig();
  const token = readConnectorSetting();
  if (!config.enabled || config.mode !== 'integrated' || !config.cloudUrl || !token) {
    schedule(at, MAX_INTERVAL_MS);
    return;
  }
  try {
    const payload = buildHeartbeat(config, appVersion(), probes);
    const reply = (await postConnectorHeartbeat(
      {
        config,
        token,
        caPem: readApprovedCa()?.pem ?? null,
        signal: AbortSignal.timeout(config.timeoutMs),
      },
      payload,
    )) as { interval_s?: unknown } | null;
    const seconds = Number(reply?.interval_s);
    if (Number.isFinite(seconds))
      intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, seconds * 1000));
    failures = 0;
    lastResult = { at: new Date().toISOString(), ok: true };
    schedule(at, intervalMs);
  } catch (error) {
    failures += 1;
    const detail = (error as { detail?: string; code?: string }) ?? {};
    lastResult = { at: new Date().toISOString(), ok: false, code: detail.code ?? 'error' };
    // A Cloud without the heartbeat route answers 404: back off for an hour instead of retrying.
    const unsupported = detail.detail === 'HTTP 404';
    const backoff = Math.min(MAX_INTERVAL_MS, intervalMs * 2 ** Math.min(failures, 4));
    schedule(at, unsupported ? 3_600_000 : backoff + Math.floor(Math.random() * 5_000));
  }
}

export function startQrCloudHeartbeat(activeProbes: HeartbeatProbes): void {
  generation += 1;
  probes = activeProbes;
  failures = 0;
  schedule(generation, 5_000);
}

/** Sends a beat now so an ordering pause or close reaches the Cloud without waiting a full interval. */
export function nudgeQrCloudHeartbeat(): void {
  if (!probes || !timer) return;
  schedule(generation, 1_000);
}

export function stopQrCloudHeartbeat(): void {
  generation += 1;
  if (timer) clearTimeout(timer);
  timer = null;
}

export function qrCloudHeartbeatStatus() {
  return { interval_ms: intervalMs, failures, last: lastResult, running: timer !== null };
}

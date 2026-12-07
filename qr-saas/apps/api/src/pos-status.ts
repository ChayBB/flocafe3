/** POS status from the latest heartbeat. Pure functions: no I/O, so every rule is unit-tested. */

export const SERVICE_KEYS = ['local_api', 'database', 'qr_connector', 'qr_ordering', 'kds', 'cloud_sync', 'printer'] as const;
export type ServiceKey = typeof SERVICE_KEYS[number];
export type ServiceState = 'ok' | 'warning' | 'error' | 'unknown' | 'off';
export type Colour = 'green' | 'yellow' | 'red' | 'grey';
export type Connectivity = 'online' | 'warning' | 'offline' | 'closed' | 'unknown' | 'not_paired';
export type Health = 'ok' | 'warning' | 'error' | 'unknown';

export interface MonitorSettings {
  heartbeat_interval_s: number;
  warning_after_s: number;
  offline_after_s: number;
  closed_grace_s: number;
  disk_warning_percent: number;
  ram_warning_percent: number;
  cpu_warning_percent: number;
  sync_delay_s: number;
}

export const DEFAULT_MONITOR_SETTINGS: MonitorSettings = {
  heartbeat_interval_s: 30,
  warning_after_s: 60,
  offline_after_s: 120,
  closed_grace_s: 900,
  disk_warning_percent: 90,
  ram_warning_percent: 90,
  cpu_warning_percent: 90,
  sync_delay_s: 300,
};

const LIMITS: Record<keyof MonitorSettings, [number, number]> = {
  heartbeat_interval_s: [15, 300],
  warning_after_s: [30, 3600],
  offline_after_s: [60, 7200],
  closed_grace_s: [0, 86_400],
  disk_warning_percent: [50, 99],
  ram_warning_percent: [50, 99],
  cpu_warning_percent: [50, 100],
  sync_delay_s: [60, 86_400],
};

/** Stored settings merged over the defaults; out-of-range or missing values fall back to the default. */
export function resolveSettings(stored: unknown): MonitorSettings {
  const source = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  const resolved = { ...DEFAULT_MONITOR_SETTINGS };
  for (const key of Object.keys(LIMITS) as (keyof MonitorSettings)[]) {
    const value = source[key];
    const [min, max] = LIMITS[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) resolved[key] = value;
  }
  if (resolved.warning_after_s <= resolved.heartbeat_interval_s) resolved.warning_after_s = DEFAULT_MONITOR_SETTINGS.warning_after_s;
  if (resolved.offline_after_s <= resolved.warning_after_s) resolved.offline_after_s = resolved.warning_after_s * 2;
  return resolved;
}

export function validateSettings(input: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(input)) {
    const limits = LIMITS[key as keyof MonitorSettings];
    if (!limits) return `unknown_setting:${key}`;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < limits[0] || value > limits[1]) return `setting_out_of_range:${key}`;
  }
  const merged = { ...DEFAULT_MONITOR_SETTINGS, ...input } as MonitorSettings;
  if (merged.warning_after_s <= merged.heartbeat_interval_s) return 'warning_must_exceed_interval';
  if (merged.offline_after_s <= merged.warning_after_s) return 'offline_must_exceed_warning';
  return null;
}

export interface Heartbeat {
  v: 1;
  sent_at: string;
  app_version: string;
  device: { os: string; os_release?: string; arch?: string; device_name?: string; uptime_s?: number };
  health: {
    cpu_percent: number | null;
    ram_used_percent: number | null;
    ram_total_mb: number | null;
    disk_used_percent: number | null;
    disk_free_mb: number | null;
  };
  business_open: boolean | null;
  services: Partial<Record<ServiceKey, { status: ServiceState; detail?: string; at?: string }>>;
  sync?: { outbox_pending?: number | null; outbox_oldest_s?: number | null; report_last_success_at?: string | null };
  kitchen_standard_minutes?: number;
  /** The POS ordering rules and state; the Cloud judges public QR orders against it. */
  order_access?: { state: string; code: string | null; business_date: string; business_day_closed: boolean; config: unknown };
}

/** What the API keeps in Redis per installation. */
export interface StoredState {
  received_at: string;
  heartbeat: Heartbeat;
}

export interface DerivedStatus {
  status: Connectivity;
  health: Health;
  colour: Colour;
  age_s: number | null;
  stale: boolean;
  services: Record<ServiceKey, { status: ServiceState; colour: Colour; detail: string | null }>;
  issues: string[];
  waiting_sync: boolean;
}

export const serviceColour = (state: ServiceState): Colour =>
  state === 'ok' ? 'green' : state === 'warning' ? 'yellow' : state === 'error' ? 'red' : 'grey';

const connectivityColour = (status: Connectivity, health: Health): Colour => {
  if (status === 'offline') return 'red';
  if (status === 'warning') return 'yellow';
  if (status !== 'online') return 'grey';
  return health === 'ok' ? 'green' : health === 'error' ? 'red' : health === 'warning' ? 'yellow' : 'grey';
};

function resourceIssues(beat: Heartbeat, settings: MonitorSettings): string[] {
  const issues: string[] = [];
  const over = (value: number | null | undefined, limit: number) => typeof value === 'number' && value >= limit;
  if (over(beat.health?.disk_used_percent, settings.disk_warning_percent)) issues.push('disk_high');
  if (over(beat.health?.ram_used_percent, settings.ram_warning_percent)) issues.push('ram_high');
  if (over(beat.health?.cpu_percent, settings.cpu_warning_percent)) issues.push('cpu_high');
  const oldest = beat.sync?.outbox_oldest_s;
  if (typeof oldest === 'number' && oldest >= settings.sync_delay_s) issues.push('sync_delayed');
  const reported = beat.sync?.report_last_success_at ? Date.parse(beat.sync.report_last_success_at) : NaN;
  const sent = Date.parse(beat.sent_at);
  if (Number.isFinite(reported) && Number.isFinite(sent) && (sent - reported) / 1000 >= settings.sync_delay_s * 2) issues.push('reports_delayed');
  return issues;
}

/**
 * Connectivity comes from heartbeat age, or connector contact age for a POS that sends none. A POS that said the store was closed and then went
 * quiet is "closed" for a grace period, not an outage. Health is "ok" only when a fresh heartbeat
 * reports every service and no resource limit is crossed; anything unreported is "unknown".
 */
export function deriveStatus(
  input: { paired: boolean; state: StoredState | null; now: number; lastSeenAt?: Date | string | null },
  settings: MonitorSettings,
): DerivedStatus {
  const services = Object.fromEntries(SERVICE_KEYS.map((key) => [key, { status: 'unknown' as ServiceState, colour: 'grey' as Colour, detail: null as string | null }])) as DerivedStatus['services'];
  if (!input.paired) return { status: 'not_paired', health: 'unknown', colour: 'grey', age_s: null, stale: true, services, issues: [], waiting_sync: false };
  if (!input.state) {
    // A POS without heartbeats still polls; its connector contact age says whether it is reachable.
    const seen = input.lastSeenAt ? new Date(input.lastSeenAt).getTime() : NaN;
    if (!Number.isFinite(seen)) return { status: 'unknown', health: 'unknown', colour: 'grey', age_s: null, stale: true, services, issues: [], waiting_sync: false };
    const age = Math.max(0, Math.round((input.now - seen) / 1000));
    const status: Connectivity = age <= settings.warning_after_s ? 'online' : age <= settings.offline_after_s ? 'warning' : 'offline';
    return { status, health: 'unknown', colour: connectivityColour(status, 'unknown'), age_s: age, stale: true, services, issues: [], waiting_sync: false };
  }

  const beat = input.state.heartbeat;
  const age = Math.max(0, Math.round((input.now - Date.parse(input.state.received_at)) / 1000));
  let status: Connectivity;
  if (age <= settings.warning_after_s) status = 'online';
  else if (age <= settings.offline_after_s) status = 'warning';
  else if (beat.business_open === false && age <= settings.offline_after_s + settings.closed_grace_s) status = 'closed';
  else status = 'offline';
  const stale = status !== 'online';

  for (const key of SERVICE_KEYS) {
    const reported = beat.services?.[key];
    if (!reported) continue;
    services[key] = { status: reported.status, colour: stale ? 'grey' : serviceColour(reported.status), detail: reported.detail ?? null };
  }
  const issues = [
    ...SERVICE_KEYS.filter((key) => services[key].status === 'error').map((key) => `${key}_error`),
    ...SERVICE_KEYS.filter((key) => services[key].status === 'warning').map((key) => `${key}_warning`),
    ...resourceIssues(beat, settings),
  ];
  const waiting = (beat.sync?.outbox_pending ?? 0) > 0 || issues.includes('sync_delayed');

  let health: Health;
  if (stale) health = 'unknown';
  else if (issues.some((issue) => issue.endsWith('_error'))) health = 'error';
  else if (issues.length) health = 'warning';
  else if (SERVICE_KEYS.some((key) => services[key].status === 'unknown')) health = 'unknown';
  else health = 'ok';

  return { status, health, colour: connectivityColour(status, health), age_s: age, stale, services, issues, waiting_sync: waiting };
}

/** A compact fingerprint: history gets a row only when this changes. */
export function statusFingerprint(derived: DerivedStatus): string {
  return [derived.status, derived.health, ...SERVICE_KEYS.map((key) => derived.services[key].status)].join('|');
}

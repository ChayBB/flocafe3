import { expect, test } from 'bun:test';
import { DEFAULT_MONITOR_SETTINGS as S, deriveStatus, resolveSettings, statusFingerprint, validateSettings, type Heartbeat, type StoredState } from './pos-status';

const NOW = Date.parse('2026-12-05T12:00:00Z');
const allOk = Object.fromEntries(['local_api', 'database', 'qr_connector', 'qr_ordering', 'kds', 'cloud_sync', 'printer'].map((k) => [k, { status: 'ok' }]));
const beat = (patch: Partial<Heartbeat> = {}): Heartbeat => ({
  v: 1, sent_at: '2026-12-05T11:59:59Z', app_version: '3.14.0', device: { os: 'win32' },
  health: { cpu_percent: 10, ram_used_percent: 40, ram_total_mb: 8192, disk_used_percent: 50, disk_free_mb: 100_000 },
  business_open: true, services: allOk as Heartbeat['services'], ...patch,
});
const at = (secondsAgo: number, heartbeat = beat()): StoredState => ({ received_at: new Date(NOW - secondsAgo * 1000).toISOString(), heartbeat });

test('a POS that sends no heartbeat takes connectivity from its last connector contact', () => {
  const seen = (secondsAgo: number) => new Date(NOW - secondsAgo * 1000).toISOString();
  const polling = deriveStatus({ paired: true, state: null, now: NOW, lastSeenAt: seen(15) }, S);
  expect(polling).toMatchObject({ status: 'online', health: 'unknown', colour: 'grey', age_s: 15, stale: true, issues: [] });
  expect(deriveStatus({ paired: true, state: null, now: NOW, lastSeenAt: seen(90) }, S).status).toBe('warning');
  expect(deriveStatus({ paired: true, state: null, now: NOW, lastSeenAt: new Date(NOW - 121_000) }, S).status).toBe('offline');
  expect(deriveStatus({ paired: true, state: null, now: NOW, lastSeenAt: null }, S).status).toBe('unknown');
  expect(deriveStatus({ paired: false, state: null, now: NOW, lastSeenAt: seen(15) }, S).status).toBe('not_paired');
  expect(deriveStatus({ paired: true, state: at(300), now: NOW, lastSeenAt: seen(5) }, S).status).toBe('offline');
});

test('connectivity follows heartbeat age with the configured thresholds', () => {
  expect(deriveStatus({ paired: true, state: at(10), now: NOW }, S).status).toBe('online');
  expect(deriveStatus({ paired: true, state: at(90), now: NOW }, S).status).toBe('warning');
  expect(deriveStatus({ paired: true, state: at(121), now: NOW }, S).status).toBe('offline');
  expect(deriveStatus({ paired: true, state: null, now: NOW }, S).status).toBe('unknown');
  expect(deriveStatus({ paired: false, state: null, now: NOW }, S).status).toBe('not_paired');
});

test('a store that said it was closed is not an outage during the grace period', () => {
  const closed = beat({ business_open: false });
  expect(deriveStatus({ paired: true, state: at(600, closed), now: NOW }, S).status).toBe('closed');
  expect(deriveStatus({ paired: true, state: at(121 + S.closed_grace_s, closed), now: NOW }, S).status).toBe('offline');
  expect(deriveStatus({ paired: true, state: at(600, beat({ business_open: null })), now: NOW }, S).status).toBe('offline');
});

test('healthy only with a fresh heartbeat that reports every service ok', () => {
  const fresh = deriveStatus({ paired: true, state: at(5), now: NOW }, S);
  expect(fresh.health).toBe('ok');
  expect(fresh.colour).toBe('green');
  const partial = deriveStatus({ paired: true, state: at(5, beat({ services: { database: { status: 'ok' } } })), now: NOW }, S);
  expect(partial.health).toBe('unknown');
  expect(partial.services.printer.colour).toBe('grey');
  const stale = deriveStatus({ paired: true, state: at(90), now: NOW }, S);
  expect(stale.health).toBe('unknown');
  expect(stale.services.database.colour).toBe('grey');
});

test('service errors and resource limits become issues', () => {
  const failing = deriveStatus({ paired: true, state: at(5, beat({ services: { ...allOk, printer: { status: 'error', detail: 'offline' } } as Heartbeat['services'] })), now: NOW }, S);
  expect(failing.health).toBe('error');
  expect(failing.colour).toBe('red');
  expect(failing.issues).toContain('printer_error');
  const full = deriveStatus({ paired: true, state: at(5, beat({ health: { cpu_percent: 5, ram_used_percent: 95, ram_total_mb: 1, disk_used_percent: 91, disk_free_mb: 1 } })), now: NOW }, S);
  expect(full.health).toBe('warning');
  expect(full.issues).toEqual(expect.arrayContaining(['disk_high', 'ram_high']));
  const backlog = deriveStatus({ paired: true, state: at(5, beat({ sync: { outbox_pending: 4, outbox_oldest_s: 400 } })), now: NOW }, S);
  expect(backlog.waiting_sync).toBe(true);
  expect(backlog.issues).toContain('sync_delayed');
});

test('fingerprint changes on status or service colour only', () => {
  const a = deriveStatus({ paired: true, state: at(5), now: NOW }, S);
  const b = deriveStatus({ paired: true, state: at(20, beat({ health: { ...beat().health, cpu_percent: 33 } })), now: NOW }, S);
  expect(statusFingerprint(a)).toBe(statusFingerprint(b));
  const c = deriveStatus({ paired: true, state: at(5, beat({ services: { ...allOk, kds: { status: 'warning' } } as Heartbeat['services'] })), now: NOW }, S);
  expect(statusFingerprint(c)).not.toBe(statusFingerprint(a));
});

test('settings fall back to defaults and reject inconsistent thresholds', () => {
  expect(resolveSettings({ offline_after_s: 80, warning_after_s: 90 })).toMatchObject({ warning_after_s: 90, offline_after_s: 180 });
  expect(resolveSettings('junk')).toEqual(S);
  expect(validateSettings({ warning_after_s: 200, offline_after_s: 150 })).toBe('offline_must_exceed_warning');
  expect(validateSettings({ nope: 1 })).toBe('unknown_setting:nope');
  expect(validateSettings({ heartbeat_interval_s: 20, warning_after_s: 45, offline_after_s: 90 })).toBeNull();
});

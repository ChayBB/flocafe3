import type { Sql } from 'postgres';
import type { Severity } from './events';
import { stateKey, type StateStore } from './heartbeat';
import { deriveStatus, type MonitorSettings, type StoredState } from './pos-status';

export const RULE_KEYS = [
  'pos_offline', 'qr_ack_delay', 'qr_retry_exceeded', 'printer_errors',
  'sync_delay', 'disk_high', 'ram_high', 'kitchen_overdue',
] as const;
export type RuleKey = typeof RULE_KEYS[number];

/** Allowed threshold keys per rule with inclusive bounds; anything else is rejected on save. */
export const THRESHOLD_LIMITS: Record<RuleKey, Record<string, [number, number]>> = {
  pos_offline: {},
  qr_ack_delay: { after_s: [10, 3600] },
  qr_retry_exceeded: { count: [1, 100], window_s: [60, 86_400] },
  printer_errors: { consecutive: [1, 50] },
  sync_delay: { after_s: [60, 86_400] },
  disk_high: { percent: [50, 99] },
  ram_high: { percent: [50, 99], sustain_s: [0, 3600] },
  kitchen_overdue: { count: [1, 100] },
};

const DEFAULT_THRESHOLDS: Record<RuleKey, Record<string, number>> = {
  pos_offline: {},
  qr_ack_delay: { after_s: 30 },
  qr_retry_exceeded: { count: 3, window_s: 900 },
  printer_errors: { consecutive: 3 },
  sync_delay: { after_s: 300 },
  disk_high: { percent: 90 },
  ram_high: { percent: 90, sustain_s: 300 },
  kitchen_overdue: { count: 1 },
};

export const AUTO_RESOLVE_AFTER = 2;
const KITCHEN_DEFAULT_MINUTES = 20;

export interface Rule {
  rule_key: RuleKey;
  enabled: boolean;
  severity: Severity;
  threshold: Record<string, number>;
}

export function validateThreshold(ruleKey: RuleKey, input: Record<string, unknown>): string | null {
  const limits = THRESHOLD_LIMITS[ruleKey];
  for (const [key, value] of Object.entries(input)) {
    const range = limits[key];
    if (!range) return 'unknown_threshold';
    if (typeof value !== 'number' || !Number.isInteger(value) || value < range[0] || value > range[1]) return 'threshold_out_of_range';
  }
  return null;
}

/** Stored threshold over the defaults; an invalid stored value falls back to the default. */
export function resolveThreshold(ruleKey: RuleKey, stored: unknown): Record<string, number> {
  const source = stored && typeof stored === 'object' ? stored as Record<string, unknown> : {};
  const out = { ...DEFAULT_THRESHOLDS[ruleKey] };
  for (const [key, [min, max]] of Object.entries(THRESHOLD_LIMITS[ruleKey])) {
    const value = source[key];
    if (typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max) out[key] = value;
  }
  return out;
}

export interface PairedBranch {
  tenant_id: string;
  branch_id: string;
  installation_id: string;
  state: StoredState | null;
}

interface BranchCount {
  tenant_id: string;
  branch_id: string;
  value: number;
  oldest?: number;
}

/** Inputs for one cycle; a null source failed to load, so its rules are skipped (and nothing auto-resolves). */
export interface RuleInputs {
  now: number;
  settings: MonitorSettings;
  branches: PairedBranch[] | null;
  ackDelays: BranchCount[] | null;
  qrFailures: BranchCount[] | null;
  printerStreaks: BranchCount[] | null;
  kitchenOverdue: BranchCount[] | null;
}

export interface Finding {
  tenant_id: string;
  branch_id: string;
  rule_key: RuleKey;
  severity: Severity;
  title: string;
  detail: Record<string, unknown>;
}

const TITLES: Record<RuleKey, string> = {
  pos_offline: 'POS offline',
  qr_ack_delay: 'QR orders not accepted by POS',
  qr_retry_exceeded: 'QR orders failing on POS',
  printer_errors: 'Printer failing',
  sync_delay: 'Sync delayed',
  disk_high: 'Disk almost full',
  ram_high: 'Memory high',
  kitchen_overdue: 'Kitchen orders overdue',
};

export const dedupeKey = (finding: Pick<Finding, 'rule_key' | 'tenant_id' | 'branch_id'>) =>
  `${finding.rule_key}:${finding.tenant_id}:${finding.branch_id}`;

/** Remembers when each branch's memory first went high, so a brief spike raises nothing. */
export function ramTracker() {
  const since = new Map<string, number>();
  return {
    observe(key: string, high: boolean, now: number): number {
      if (!high) {
        since.delete(key);
        return 0;
      }
      const first = since.get(key) ?? now;
      since.set(key, first);
      return (now - first) / 1000;
    },
    keep(keys: Set<string>) {
      for (const key of since.keys()) if (!keys.has(key)) since.delete(key);
    },
  };
}
export type RamTracker = ReturnType<typeof ramTracker>;

/**
 * Turns one cycle's inputs into findings. Pure apart from the RAM tracker. An offline POS
 * suppresses the QR ack-delay rule it would trivially trigger, so one cause opens one incident.
 */
export function evaluateRules(rules: Rule[], inputs: RuleInputs, ram: RamTracker): { findings: Finding[]; evaluated: Set<RuleKey> } {
  const active = new Map(rules.filter((rule) => rule.enabled).map((rule) => [rule.rule_key, rule]));
  const findings: Finding[] = [];
  const evaluated = new Set<RuleKey>();
  const offline = new Set<string>();
  const add = (rule: Rule, row: { tenant_id: string; branch_id: string }, detail: Record<string, unknown>) =>
    findings.push({ tenant_id: row.tenant_id, branch_id: row.branch_id, rule_key: rule.rule_key, severity: rule.severity, title: TITLES[rule.rule_key], detail });
  const branchKey = (row: { tenant_id: string; branch_id: string }) => `${row.tenant_id}:${row.branch_id}`;

  if (inputs.branches) {
    const seen = new Set<string>();
    for (const branch of inputs.branches) {
      const derived = deriveStatus({ paired: true, state: branch.state, now: inputs.now }, inputs.settings);
      const key = branchKey(branch);
      seen.add(key);
      if (derived.status === 'offline') offline.add(key);
      const fresh = derived.status === 'online' || derived.status === 'warning';
      const beat = branch.state?.heartbeat;
      const pos = active.get('pos_offline');
      if (pos && derived.status === 'offline') add(pos, branch, { age_s: derived.age_s, last_heartbeat_at: branch.state?.received_at ?? null, business_open: beat?.business_open ?? null });
      const disk = active.get('disk_high');
      const diskUsed = beat?.health?.disk_used_percent;
      if (disk && fresh && typeof diskUsed === 'number' && diskUsed >= disk.threshold.percent) add(disk, branch, { disk_used_percent: diskUsed, disk_free_mb: beat?.health?.disk_free_mb ?? null });
      const memory = active.get('ram_high');
      const ramUsed = beat?.health?.ram_used_percent;
      const ramHigh = !!memory && fresh && typeof ramUsed === 'number' && ramUsed >= memory.threshold.percent;
      const highFor = ram.observe(key, ramHigh, inputs.now);
      if (memory && ramHigh && highFor >= memory.threshold.sustain_s) add(memory, branch, { ram_used_percent: ramUsed, high_for_s: Math.round(highFor) });
      const sync = active.get('sync_delay');
      const oldest = beat?.sync?.outbox_oldest_s;
      if (sync && fresh && typeof oldest === 'number' && oldest >= sync.threshold.after_s) add(sync, branch, { outbox_oldest_s: oldest, outbox_pending: beat?.sync?.outbox_pending ?? null });
    }
    ram.keep(seen);
    for (const key of ['pos_offline', 'disk_high', 'ram_high', 'sync_delay'] as const) evaluated.add(key);
  }

  const counted = (key: RuleKey, rows: BranchCount[] | null, test: (rule: Rule, row: BranchCount) => boolean, detail: (row: BranchCount) => Record<string, unknown>, suppressOffline = false) => {
    if (!rows) return;
    evaluated.add(key);
    const rule = active.get(key);
    if (!rule) return;
    for (const row of rows) {
      if (suppressOffline && offline.has(branchKey(row))) continue;
      if (test(rule, row)) add(rule, row, detail(row));
    }
  };
  counted('qr_ack_delay', inputs.branches ? inputs.ackDelays : null, (_rule, row) => row.value > 0, (row) => ({ pending: row.value, oldest_s: row.oldest ?? null }), true);
  counted('qr_retry_exceeded', inputs.qrFailures, (rule, row) => row.value >= rule.threshold.count, (row) => ({ failures: row.value }));
  counted('printer_errors', inputs.printerStreaks, (rule, row) => row.value >= rule.threshold.consecutive, (row) => ({ consecutive_failures: row.value }));
  counted('kitchen_overdue', inputs.kitchenOverdue, (rule, row) => row.value >= rule.threshold.count, (row) => ({ overdue_orders: row.value, oldest_minutes: row.oldest ?? null }));

  return { findings, evaluated };
}

const attempt = async <T>(load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load();
  } catch (error) {
    console.error('incident input failed', (error as Error).message);
    return null;
  }
};

/** Loads every rule input with the owner connection: the evaluator looks across all shops. */
export async function loadInputs(sql: Sql, store: StateStore, settings: MonitorSettings, rules: Rule[], now: number): Promise<RuleInputs> {
  const threshold = (key: RuleKey) => rules.find((rule) => rule.rule_key === key)?.threshold ?? DEFAULT_THRESHOLDS[key];
  const branches = await attempt(async () => {
    const list = await sql<{ tenant_id: string; branch_id: string; installation_id: string }[]>`
      SELECT tenant_id, branch_id, id AS installation_id FROM connector_installations WHERE revoked_at IS NULL`;
    const states = await store.readMany(list.map((row) => stateKey({ tenantId: row.tenant_id, branchId: row.branch_id, installationId: row.installation_id })));
    return list.map((row, index) => ({ ...row, state: states[index] ?? null }));
  });
  const ackDelays = await attempt(() => sql<BranchCount[]>`
    SELECT d.tenant_id, d.branch_id, count(*)::int AS value,
      max(extract(epoch FROM now() - e.created_at))::int AS oldest
    FROM connector_deliveries d
    JOIN outbox_events e ON e.id = d.event_id
    JOIN connector_installations c ON c.tenant_id = d.tenant_id AND c.branch_id = d.branch_id AND c.revoked_at IS NULL
    WHERE d.status = 'pending' AND e.kind = 'order.created'
      AND e.created_at < now() - make_interval(secs => ${threshold('qr_ack_delay').after_s})
      AND e.created_at > now() - interval '24 hours'
    GROUP BY d.tenant_id, d.branch_id`);
  const retry = threshold('qr_retry_exceeded');
  const qrFailures = await attempt(() => sql<BranchCount[]>`
    SELECT tenant_id, branch_id, count(*)::int AS value FROM pos_events
    WHERE event_type = 'qr.order_failed' AND received_at > now() - make_interval(secs => ${retry.window_s})
    GROUP BY tenant_id, branch_id`);
  const printerStreaks = await attempt(() => sql<BranchCount[]>`
    WITH recent AS (
      SELECT tenant_id, branch_id, event_type,
        row_number() OVER (PARTITION BY tenant_id, branch_id ORDER BY occurred_at DESC, received_at DESC) AS rn
      FROM pos_events
      WHERE event_type IN ('printer.job_sent', 'printer.job_failed') AND received_at > now() - interval '2 hours'
    )
    SELECT tenant_id, branch_id, count(*)::int AS value FROM recent r
    WHERE event_type = 'printer.job_failed'
      AND rn < coalesce((SELECT min(x.rn) FROM recent x WHERE (x.tenant_id, x.branch_id) = (r.tenant_id, r.branch_id) AND x.event_type = 'printer.job_sent'), 2147483647)
    GROUP BY tenant_id, branch_id`);
  const kitchenOverdue = await attempt(() => sql<BranchCount[]>`
    SELECT s.tenant_id, s.branch_id, count(DISTINCT s.order_ref)::int AS value,
      max(extract(epoch FROM now() - s.occurred_at) / 60)::int AS oldest
    FROM pos_events s
    WHERE s.event_type = 'kitchen.started' AND s.order_ref IS NOT NULL
      AND s.received_at > now() - interval '6 hours'
      AND s.occurred_at < now() - interval '1 minute' * least(240, greatest(1,
        CASE WHEN jsonb_typeof(s.metadata->'standard_minutes') = 'number' THEN (s.metadata->>'standard_minutes')::numeric ELSE ${KITCHEN_DEFAULT_MINUTES} END))
      AND NOT EXISTS (
        SELECT 1 FROM pos_events d
        WHERE d.tenant_id = s.tenant_id AND d.branch_id = s.branch_id AND d.order_ref = s.order_ref
          AND d.event_type IN ('kitchen.ready', 'kitchen.served', 'order.cancelled', 'order.completed')
          AND d.occurred_at >= s.occurred_at)
    GROUP BY s.tenant_id, s.branch_id`);
  return { now, settings, branches, ackDelays, qrFailures, printerStreaks, kitchenOverdue };
}

export async function loadRules(sql: Sql): Promise<Rule[]> {
  const rows = await sql<{ rule_key: string; enabled: boolean; severity: Severity; threshold: unknown }[]>`
    SELECT rule_key, enabled, severity, threshold FROM alert_rules`;
  return rows
    .filter((row): row is typeof row & { rule_key: RuleKey } => (RULE_KEYS as readonly string[]).includes(row.rule_key))
    .map((row) => ({ rule_key: row.rule_key, enabled: row.enabled, severity: row.severity, threshold: resolveThreshold(row.rule_key, row.threshold) }));
}

/**
 * Writes one cycle: findings open or refresh incidents; an unresolved incident of an evaluated
 * rule that was not found again counts a clean cycle and resolves itself after AUTO_RESOLVE_AFTER.
 * A transaction-scoped advisory lock keeps two workers from double-writing.
 */
export async function applyFindings(sql: Sql, findings: Finding[], evaluated: Set<RuleKey>) {
  return sql.begin(async (tx) => {
    const [lock] = await tx<{ locked: boolean }[]>`SELECT pg_try_advisory_xact_lock(hashtext('flo_incident_evaluator')) AS locked`;
    if (!lock.locked) return { opened: 0, resolved: 0, skipped: true };
    let opened = 0;
    for (const finding of findings) {
      const [row] = await tx<{ inserted: boolean }[]>`
        INSERT INTO incidents (tenant_id, branch_id, rule_key, dedupe_key, severity, title, detail)
        VALUES (${finding.tenant_id}, ${finding.branch_id}, ${finding.rule_key}, ${dedupeKey(finding)},
          ${finding.severity}, ${finding.title}, ${tx.json(finding.detail as never)})
        ON CONFLICT (dedupe_key) WHERE status <> 'resolved' DO UPDATE SET
          last_seen_at = now(),
          occurrences = incidents.occurrences + CASE WHEN incidents.clear_streak > 0 THEN 1 ELSE 0 END,
          clear_streak = 0,
          severity = EXCLUDED.severity,
          detail = EXCLUDED.detail
        RETURNING (xmax = 0) AS inserted`;
      if (row?.inserted) opened += 1;
    }
    const keys = findings.map(dedupeKey);
    const rules = [...evaluated];
    if (!rules.length) return { opened, resolved: 0, skipped: false };
    await tx`
      UPDATE incidents SET clear_streak = clear_streak + 1
      WHERE status <> 'resolved' AND rule_key = ANY(${rules}::text[]) AND NOT (dedupe_key = ANY(${keys}::text[]))`;
    const resolved = await tx`
      UPDATE incidents SET status = 'resolved', resolved_at = now(), auto_resolved = true, clear_streak = 0
      WHERE status <> 'resolved' AND rule_key = ANY(${rules}::text[]) AND clear_streak >= ${AUTO_RESOLVE_AFTER}
      RETURNING id`;
    return { opened, resolved: resolved.length, skipped: false };
  });
}

export const RETENTION = { events_days: 90, history_days: 180, resolved_incidents_days: 365, revoked_snapshots_days: 7 };
const PRUNE_BATCH = 5_000;

export async function pruneMonitoring(sql: Sql) {
  const batches = [
    () => sql`DELETE FROM pos_events WHERE ctid IN (
      SELECT ctid FROM pos_events WHERE occurred_at < now() - make_interval(days => ${RETENTION.events_days})
      ORDER BY occurred_at LIMIT ${PRUNE_BATCH} FOR UPDATE SKIP LOCKED)`,
    () => sql`DELETE FROM pos_status_history WHERE ctid IN (
      SELECT ctid FROM pos_status_history WHERE changed_at < now() - make_interval(days => ${RETENTION.history_days})
      ORDER BY changed_at LIMIT ${PRUNE_BATCH} FOR UPDATE SKIP LOCKED)`,
    () => sql`DELETE FROM incidents WHERE ctid IN (
      SELECT ctid FROM incidents WHERE status = 'resolved' AND resolved_at < now() - make_interval(days => ${RETENTION.resolved_incidents_days})
      LIMIT ${PRUNE_BATCH} FOR UPDATE SKIP LOCKED)`,
    () => sql`DELETE FROM branch_live_snapshots WHERE ctid IN (
      SELECT s.ctid FROM branch_live_snapshots s
      JOIN connector_installations c ON (c.tenant_id, c.branch_id, c.id) = (s.tenant_id, s.branch_id, s.installation_id)
      WHERE c.revoked_at < now() - make_interval(days => ${RETENTION.revoked_snapshots_days})
      LIMIT ${PRUNE_BATCH} FOR UPDATE OF s SKIP LOCKED)`,
  ];
  let removed = 0;
  let backlog = false;
  for (const batch of batches) {
    const { count } = await batch();
    removed += count;
    backlog ||= count === PRUNE_BATCH;
  }
  return { removed, backlog };
}

export function startMonitoringRetention(sql: Sql) {
  const cycle = async () => {
    let delay = 60 * 60_000;
    try {
      const { backlog } = await pruneMonitoring(sql);
      if (backlog) delay = 15_000;
    } catch (error) {
      console.error('monitoring retention error', (error as Error).message);
    }
    setTimeout(() => void cycle(), delay);
  };
  setTimeout(() => void cycle(), 10_000);
}

/** Worker loop: evaluates every interval. Errors are logged, never thrown. */
export function startIncidentEvaluator(options: {
  sql: Sql;
  store: StateStore;
  settings: { get(): Promise<MonitorSettings> };
  intervalMs?: number;
}) {
  const ram = ramTracker();
  const intervalMs = options.intervalMs ?? 15_000;
  let running = false;
  const cycle = async () => {
    if (running) return;
    running = true;
    try {
      const rules = await loadRules(options.sql);
      const settings = await options.settings.get();
      const inputs = await loadInputs(options.sql, options.store, settings, rules, Date.now());
      const { findings, evaluated } = evaluateRules(rules, inputs, ram);
      await applyFindings(options.sql, findings, evaluated);
    } catch (error) {
      console.error('incident evaluator error', (error as Error).message);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(cycle, intervalMs);
  setTimeout(cycle, 5_000);
  return () => clearInterval(timer);
}

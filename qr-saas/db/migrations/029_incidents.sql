-- Alert rules and the incidents they raise. At most one unresolved incident exists per
-- dedupe key (rule + branch); a repeat finding bumps its counters instead of opening another.
CREATE TABLE alert_rules (
  rule_key text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT true,
  threshold jsonb NOT NULL DEFAULT '{}',
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO alert_rules (rule_key, threshold, severity) VALUES
  ('pos_offline', '{}', 'critical'),
  ('qr_ack_delay', '{"after_s": 30}', 'error'),
  ('qr_retry_exceeded', '{"count": 3, "window_s": 900}', 'error'),
  ('printer_errors', '{"consecutive": 3}', 'error'),
  ('sync_delay', '{"after_s": 300}', 'warning'),
  ('disk_high', '{"percent": 90}', 'warning'),
  ('ram_high', '{"percent": 90, "sustain_s": 300}', 'warning'),
  ('kitchen_overdue', '{"count": 1}', 'warning');
ALTER TABLE alert_rules ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON alert_rules FROM qr_app;

CREATE TABLE incidents (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  rule_key text NOT NULL REFERENCES alert_rules(rule_key),
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'in_progress', 'resolved')),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  title text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  occurrences integer NOT NULL DEFAULT 1,
  clear_streak integer NOT NULL DEFAULT 0,
  acknowledged_by uuid REFERENCES portal_users(id) ON DELETE SET NULL,
  acknowledged_at timestamptz,
  resolved_by uuid REFERENCES portal_users(id) ON DELETE SET NULL,
  resolved_at timestamptz,
  auto_resolved boolean NOT NULL DEFAULT false,
  resolution_note text CHECK (length(resolution_note) <= 500),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id)
);
CREATE UNIQUE INDEX incidents_active ON incidents (dedupe_key) WHERE status <> 'resolved';
CREATE INDEX incidents_status ON incidents (status, last_seen_at DESC);
CREATE INDEX incidents_branch ON incidents (tenant_id, branch_id, first_seen_at DESC);
ALTER TABLE incidents ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON incidents FROM qr_app;

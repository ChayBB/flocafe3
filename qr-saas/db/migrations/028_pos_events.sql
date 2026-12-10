-- Operational events from a paired POS (and a few from the Cloud itself). The POS generates the
-- event id, so a retried upload lands on the primary key and is counted as a duplicate.
CREATE TABLE pos_events (
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  event_id uuid NOT NULL,
  installation_id uuid,
  event_type text NOT NULL,
  schema_version smallint NOT NULL DEFAULT 1,
  source text NOT NULL CHECK (source IN ('pos', 'cloud')),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'error', 'critical')),
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  correlation_id text CHECK (length(correlation_id) <= 80),
  order_ref text CHECK (length(order_ref) <= 80),
  bill_ref text CHECK (length(bill_ref) <= 80),
  actor_ref text CHECK (length(actor_ref) <= 80),
  message text CHECK (length(message) <= 200),
  metadata jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (tenant_id, branch_id, event_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id)
);
CREATE INDEX pos_events_recent ON pos_events (occurred_at DESC, event_id DESC);
CREATE INDEX pos_events_branch ON pos_events (tenant_id, branch_id, occurred_at DESC);
CREATE INDEX pos_events_order ON pos_events (tenant_id, branch_id, order_ref) WHERE order_ref IS NOT NULL;
CREATE INDEX pos_events_type ON pos_events (event_type, received_at DESC);
ALTER TABLE pos_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON pos_events TO qr_app
  USING (tenant_id = app_tenant_id() AND branch_id = app_branch_id())
  WITH CHECK (tenant_id = app_tenant_id() AND branch_id = app_branch_id());
REVOKE ALL ON pos_events FROM qr_app;
GRANT SELECT, INSERT ON pos_events TO qr_app;

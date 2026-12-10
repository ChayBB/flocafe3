-- POS monitoring: the latest heartbeat lives in Redis; a row is written here only when a
-- POS changes status or a service changes colour.
CREATE TABLE monitor_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  settings jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO monitor_settings (id) VALUES (true);
ALTER TABLE monitor_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON monitor_settings FROM qr_app;

CREATE TABLE pos_status_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  status text NOT NULL,
  health text NOT NULL,
  reason text,
  snapshot jsonb NOT NULL DEFAULT '{}',
  changed_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id)
);
CREATE INDEX pos_status_history_branch ON pos_status_history (tenant_id, branch_id, changed_at DESC);
CREATE INDEX pos_status_history_recent ON pos_status_history (changed_at DESC);
ALTER TABLE pos_status_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON pos_status_history TO qr_app
  USING (tenant_id = app_tenant_id() AND branch_id = app_branch_id())
  WITH CHECK (tenant_id = app_tenant_id() AND branch_id = app_branch_id());
REVOKE ALL ON pos_status_history FROM qr_app;
GRANT SELECT, INSERT ON pos_status_history TO qr_app;

ALTER TABLE connector_installations ADD COLUMN app_version text;
ALTER TABLE connector_installations ADD COLUMN device_info jsonb;

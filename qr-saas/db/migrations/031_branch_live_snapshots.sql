CREATE TABLE branch_live_snapshots (
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  installation_id uuid NOT NULL,
  captured_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  snapshot jsonb NOT NULL,
  PRIMARY KEY (tenant_id, branch_id, installation_id),
  FOREIGN KEY (tenant_id, branch_id, installation_id)
    REFERENCES connector_installations(tenant_id, branch_id, id) ON DELETE CASCADE
);
ALTER TABLE branch_live_snapshots ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON branch_live_snapshots TO qr_app
  USING (tenant_id = app_tenant_id() AND branch_id = app_branch_id())
  WITH CHECK (tenant_id = app_tenant_id() AND branch_id = app_branch_id());
REVOKE ALL ON branch_live_snapshots FROM qr_app;
GRANT SELECT, INSERT, UPDATE ON branch_live_snapshots TO qr_app;

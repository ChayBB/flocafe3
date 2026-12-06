-- Portal roles: Cloud administrators and technical support work across shops; owners and
-- branch managers belong to one shop, and a manager sees only the branches assigned below.
ALTER TABLE portal_users DROP CONSTRAINT portal_users_role_check;
ALTER TABLE portal_users DROP CONSTRAINT portal_users_check;
ALTER TABLE portal_users ADD CONSTRAINT portal_users_role_check
  CHECK (role IN ('admin', 'support', 'owner', 'manager'));
ALTER TABLE portal_users ADD CONSTRAINT portal_users_check
  CHECK ((role IN ('admin', 'support')) = (tenant_id IS NULL));

CREATE TABLE portal_user_branches (
  user_id uuid NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id)
);
CREATE INDEX portal_user_branches_branch ON portal_user_branches (tenant_id, branch_id);
ALTER TABLE portal_user_branches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal_user_branches FROM qr_app;

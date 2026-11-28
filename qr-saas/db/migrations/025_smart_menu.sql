-- Smart menu data the POS pushes: one primary badge per item, related items and upsell rules per
-- branch. No sales counts, costs or revenue are stored here.
ALTER TABLE menu_items
  ADD COLUMN smart_badge text CHECK (smart_badge IN
    ('sold_out', 'limited', 'signature', 'chef_choice', 'new', 'trending', 'bestseller'));
ALTER TABLE branches ADD COLUMN smart_menu jsonb;
ALTER TABLE order_items
  ADD COLUMN recommendation_id text CHECK (recommendation_id ~ '^[A-Za-z0-9_-]{8,64}$');

-- Suggestion events from guest phones; the POS pulls them after `seq` and stores them once each.
CREATE TABLE recommendation_events(
  seq bigserial PRIMARY KEY,
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  table_session_id uuid NOT NULL,
  event_id text NOT NULL CHECK (event_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  kind text NOT NULL CHECK (kind IN ('exposure', 'impression', 'click', 'accepted', 'dismissed', 'removed')),
  recommendation_id text CHECK (recommendation_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  recommendation_type text CHECK (char_length(recommendation_type) <= 32),
  rule_id text CHECK (char_length(rule_id) <= 128),
  source_product_id text CHECK (char_length(source_product_id) <= 128),
  target_product_id text CHECK (char_length(target_product_id) <= 128),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, branch_id, event_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES branches(tenant_id, id)
);
CREATE INDEX recommendation_events_pull_idx ON recommendation_events(tenant_id, branch_id, seq);

ALTER TABLE recommendation_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY branch_scope ON recommendation_events TO qr_app
  USING (tenant_id = app_tenant_id() AND branch_id = app_branch_id())
  WITH CHECK (tenant_id = app_tenant_id() AND branch_id = app_branch_id());
GRANT SELECT, INSERT, DELETE ON recommendation_events TO qr_app;
GRANT USAGE ON SEQUENCE recommendation_events_seq_seq TO qr_app;

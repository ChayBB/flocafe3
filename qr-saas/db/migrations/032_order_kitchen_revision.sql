ALTER TABLE orders ADD COLUMN kitchen_revision bigint
  CHECK (kitchen_revision > 0);

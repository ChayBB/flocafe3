ALTER TABLE branches
  ADD COLUMN order_admission_state text
    CHECK (order_admission_state IN ('OPEN', 'PAUSED', 'CLOSING', 'CLOSED')),
  ADD COLUMN order_admission_received_at timestamptz;

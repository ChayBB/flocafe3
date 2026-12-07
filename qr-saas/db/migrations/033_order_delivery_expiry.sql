-- Cloud orders the POS never took in time: 'expired' (never fetched), 'delivery_unknown' (fetched,
-- not acknowledged) and 'rejected' (the POS refused it at ingestion). Additive: existing rows keep
-- their status; the constraint only widens.
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_check;
ALTER TABLE orders ADD CONSTRAINT orders_status_check CHECK (status IN (
  'created', 'sent_to_pos', 'pos_accepted', 'preparing', 'ready', 'served', 'cancelled',
  'expired', 'delivery_unknown', 'rejected'
));
ALTER TABLE orders
  ADD COLUMN pos_fetched_at timestamptz,
  ADD COLUMN reject_reason text CHECK (length(reject_reason) <= 40);

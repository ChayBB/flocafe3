ALTER TABLE connector_installations
  ADD COLUMN qr_readiness_received_at timestamptz,
  ADD COLUMN qr_ready_until timestamptz;

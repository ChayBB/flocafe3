-- Publicly trusted certificates for each branch's local QR gateway. The POS keeps the private key;
-- the Cloud only sees the CSR and returns the chain it obtained over ACME DNS-01.
CREATE TABLE gateway_certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  host text NOT NULL,
  csr bytea NOT NULL,
  state text NOT NULL CHECK (state IN ('pending', 'issued', 'failed')),
  certificate_pem text,
  not_after timestamptz,
  error text,
  requested_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE INDEX gateway_certificates_branch ON gateway_certificates (tenant_id, branch_id, requested_at DESC);
ALTER TABLE gateway_certificates ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON gateway_certificates FROM qr_app;

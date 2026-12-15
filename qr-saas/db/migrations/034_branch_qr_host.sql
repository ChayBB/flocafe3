ALTER TABLE branches
  ADD COLUMN qr_host_label text
    CONSTRAINT branches_qr_host_label_format
    CHECK (qr_host_label ~ '^qr-[a-z0-9]([a-z0-9-]{0,40}[a-z0-9])?$');

CREATE UNIQUE INDEX branches_qr_host_label_key ON branches (qr_host_label)
  WHERE qr_host_label IS NOT NULL;

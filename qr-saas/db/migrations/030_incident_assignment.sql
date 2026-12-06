ALTER TABLE incidents ADD COLUMN assigned_to uuid REFERENCES portal_users(id) ON DELETE SET NULL;

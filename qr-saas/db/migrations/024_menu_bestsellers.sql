-- Bestseller ranks the POS computes from paid sales; the guest menu shows a badge, never quantities.
ALTER TABLE menu_items
  ADD COLUMN bestseller_rank smallint CHECK (bestseller_rank BETWEEN 1 AND 10);

-- Badge look for the guest page; NULL when the POS has the badge switched off for QR menus.
ALTER TABLE branches
  ADD COLUMN bestseller_badge jsonb;

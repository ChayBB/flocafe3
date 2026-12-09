ALTER TABLE branches
  ADD COLUMN ordering_hours_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN ordering_hours jsonb,
  ADD CONSTRAINT branch_ordering_hours_configured
    CHECK (NOT ordering_hours_enabled OR ordering_hours IS NOT NULL);

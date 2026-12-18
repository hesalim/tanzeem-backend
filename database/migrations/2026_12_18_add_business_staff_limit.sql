-- Per-business active employee allowance.
-- The owner is excluded because only non-owner staff rows count toward the limit.
ALTER TABLE businesses
  ADD COLUMN max_staff INT UNSIGNED NOT NULL DEFAULT 5
  AFTER is_team_business;

-- Existing businesses receive an initial allowance of five additional employees.
-- Adjust individual allowances from the Tanzeem platform admin dashboard.

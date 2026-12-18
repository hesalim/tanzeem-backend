-- Manual business access expiry and administrator password reset support.
-- Existing businesses with NULL expires_at remain enabled until an expiry is assigned.
ALTER TABLE businesses
  ADD COLUMN subscription_expires_at DATETIME NULL DEFAULT NULL
  AFTER max_staff;

ALTER TABLE users
  ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 0
  AFTER password_hash;

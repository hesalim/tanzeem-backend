-- Manual business access expiry and administrator password reset support.
-- Existing businesses retain access until an expiry is manually assigned.
ALTER TABLE businesses
  ADD COLUMN subscription_expires_at DATETIME NULL DEFAULT NULL
  AFTER max_staff;

-- Versioned sessions allow password resets to invalidate existing JWT sessions.
ALTER TABLE users
  ADD COLUMN token_version INT UNSIGNED NOT NULL DEFAULT 0
  AFTER password_hash;

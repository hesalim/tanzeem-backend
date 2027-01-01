-- MySQL 8: apply once before deploying the booking questions feature.
-- Opt-in per business. Existing online booking forms stay unchanged.
ALTER TABLE businesses
  ADD COLUMN booking_questions_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN booking_questions_version INT UNSIGNED NOT NULL DEFAULT 0,
  ADD COLUMN booking_questions JSON NULL;

-- Store the question wording/type and response at booking time. Changes to
-- the business's form never rewrite previously collected customer responses.
ALTER TABLE appointments
  ADD COLUMN booking_answers JSON NULL;

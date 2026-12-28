-- MySQL 8, run once with scheduler paused. See WHATSAPP.md for preflight.
ALTER TABLE appointment_reminders
 ADD COLUMN wa_attempt CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
 ADD COLUMN wa_claimed_at DATETIME,
 ADD UNIQUE KEY uq_wa_attempt (wa_attempt),
 ADD UNIQUE KEY uq_booking_channel (appointment_id,channel),
 ADD KEY ix_wa_provider (provider_message_id);

CREATE TABLE whatsapp_reminder_consent (
 business_id BIGINT NOT NULL,
 customer_id BIGINT NOT NULL,
 phone VARCHAR(15) CHARACTER SET ascii NOT NULL,
 granted_at DATETIME NOT NULL,
 evidence VARCHAR(255) NOT NULL,
 revoked_at DATETIME,
 PRIMARY KEY (business_id,customer_id,phone),
 KEY ix_consent_phone (phone)
) ENGINE=InnoDB;

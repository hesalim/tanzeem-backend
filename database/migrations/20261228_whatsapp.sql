-- MySQL 8, run once with scheduler paused. See WHATSAPP.md for preflight.
CREATE TABLE IF NOT EXISTS appointment_reminders (
 id BIGINT PRIMARY KEY AUTO_INCREMENT,
 appointment_id BIGINT NOT NULL,
 business_id BIGINT NOT NULL,
 channel VARCHAR(32) NOT NULL,
 scheduled_at DATETIME NOT NULL,
 status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
 attempt_count INT NOT NULL DEFAULT 0,
 provider_message_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin,
 last_error TEXT,
 sent_at DATETIME,
 delivered_at DATETIME,
 read_at DATETIME
) ENGINE=InnoDB;

ALTER TABLE appointment_reminders
 ADD COLUMN wa_attempt CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
 ADD COLUMN wa_claimed_at DATETIME,
 ADD UNIQUE KEY uq_wa_attempt (wa_attempt),
 ADD UNIQUE KEY uq_booking_channel (appointment_id,channel),
 ADD KEY ix_wa_due (channel,status,scheduled_at),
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

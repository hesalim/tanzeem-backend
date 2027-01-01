-- MySQL 8. Pause backend and scheduler, and back up before this migration.
-- Apply after 20261228_whatsapp.sql and 20270101_whatsapp_quota.sql.
-- Preserve the previous behavior for existing businesses, but new businesses start disabled.
ALTER TABLE businesses
 ADD COLUMN whatsapp_reminders_enabled BOOLEAN NOT NULL DEFAULT TRUE,
 ADD COLUMN whatsapp_confirmations_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 ADD COLUMN whatsapp_reminders_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
 ADD COLUMN whatsapp_confirmations_version BIGINT UNSIGNED NOT NULL DEFAULT 0;
ALTER TABLE businesses ALTER COLUMN whatsapp_reminders_enabled SET DEFAULT FALSE;

-- Existing rows are reminders. One job per appointment, channel and message type.
ALTER TABLE appointment_reminders
 ADD COLUMN message_type ENUM('REMINDER','CONFIRMATION') NOT NULL DEFAULT 'REMINDER',
 ADD COLUMN feature_version BIGINT UNSIGNED NOT NULL DEFAULT 0,
 ADD COLUMN send_before DATETIME NULL,
 ADD UNIQUE KEY uq_booking_channel_type (appointment_id,channel,message_type),
 ADD KEY ix_wa_type_due (channel,message_type,status,scheduled_at);
ALTER TABLE appointment_reminders DROP INDEX uq_booking_channel;

-- Do not assume that a reminder-only consent also covers confirmations.
CREATE TABLE whatsapp_confirmation_consent LIKE whatsapp_reminder_consent;

-- MySQL 8. Pause the reminder scheduler before applying this migration.
-- Existing businesses default to zero credits until a platform administrator sets a limit.
ALTER TABLE businesses
 ADD COLUMN whatsapp_monthly_limit INT UNSIGNED NOT NULL DEFAULT 0;

CREATE TABLE whatsapp_usage_months (
 business_id BIGINT NOT NULL,
 month_start DATE NOT NULL,
 topup_messages INT UNSIGNED NOT NULL DEFAULT 0,
 consumed_messages INT UNSIGNED NOT NULL DEFAULT 0,
 PRIMARY KEY (business_id, month_start)
) ENGINE=InnoDB;

-- Independent of a mutable appointment/reminder row: rescheduling does not erase usage.
CREATE TABLE whatsapp_message_attempts (
 attempt_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 business_id BIGINT NOT NULL,
 month_start DATE NOT NULL,
 message_type ENUM('REMINDER','CONFIRMATION') NOT NULL,
 status ENUM('RESERVED','ACCEPTED','SENT','DELIVERED','READ','FAILED','RETRY','UNKNOWN') NOT NULL DEFAULT 'RESERVED',
 quota_held BOOLEAN NOT NULL DEFAULT TRUE,
 provider_message_id VARCHAR(255) CHARACTER SET ascii COLLATE ascii_bin NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 PRIMARY KEY (attempt_id),
 UNIQUE KEY uq_whatsapp_message_provider (provider_message_id),
 KEY ix_whatsapp_usage (business_id, month_start, status, message_type),
 CONSTRAINT fk_whatsapp_usage_month FOREIGN KEY (business_id, month_start)
   REFERENCES whatsapp_usage_months (business_id, month_start)
) ENGINE=InnoDB;

CREATE TABLE whatsapp_quota_adjustments (
 id BIGINT NOT NULL AUTO_INCREMENT,
 business_id BIGINT NOT NULL,
 admin_user_id BIGINT NOT NULL,
 month_start DATE NOT NULL,
 adjustment_type ENUM('MONTHLY_LIMIT','TOPUP') NOT NULL,
 amount INT NOT NULL,
 topup_request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NULL,
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (id),
 UNIQUE KEY uq_whatsapp_topup_request (topup_request_id),
 KEY ix_whatsapp_quota_adjustment (business_id, month_start)
) ENGINE=InnoDB;

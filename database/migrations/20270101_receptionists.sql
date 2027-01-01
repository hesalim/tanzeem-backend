-- MySQL 8. Existing schema's users.role enum is SUPER_ADMIN, OWNER, STAFF.
-- Inspect SHOW CREATE TABLE users before applying. Do not discard extra role values.
ALTER TABLE users
  MODIFY COLUMN role ENUM('SUPER_ADMIN','OWNER','STAFF','RECEPTIONIST') NOT NULL,
  ADD INDEX idx_users_business_role_active (business_id,role,is_active);
ALTER TABLE businesses
  ADD COLUMN max_receptionists INT UNSIGNED NOT NULL DEFAULT 0;

-- Tanzeem platform administrator bootstrap
-- 1. Create a normal user account using the existing signup flow.
-- 2. Replace the email below with the exact administrator email.
-- 3. Run this statement once against the Tanzeem database.
-- The users.role column must include SUPER_ADMIN (as in the project schema).

UPDATE users
SET
  role = 'SUPER_ADMIN',
  business_id = NULL,
  is_active = TRUE,
  updated_at = NOW()
WHERE email = 'YOUR_ADMIN_EMAIL'
  AND business_id IS NULL;

-- Verify that exactly one platform administrator is configured.
SELECT id, first_name, last_name, email, role, business_id, is_active
FROM users
WHERE role = 'SUPER_ADMIN';

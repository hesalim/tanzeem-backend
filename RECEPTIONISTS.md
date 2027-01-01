# Receptionist accounts

## Access and business rules

- A receptionist is a separate user with role RECEPTIONIST, assigned to one business, with no staff/provider row. The same mobile login is used.
- They can schedule across their business's provider roster: view, create, edit, reschedule and update appointment statuses; manage customers; view service prices, staff availability and booking answers; manage their own profile. Appointment amounts remain visible as necessary for scheduling. Finance reports, expenses, service edits, events, business settings, staff administration, booking-form configuration and account administration are blocked server-side.
- Existing owner and staff role boundaries remain in place. A request cannot select a different business via its body or query string.
- Platform admin sets an independent active receptionist allowance (0–100) at business creation or later. Existing businesses default to zero until enabled. The staff and WhatsApp allowances are separate. Owners manage receptionist accounts only within that limit. Deactivation frees a seat; reactivation consumes a seat. Reducing the limit below the number of active accounts is rejected.
- Platform and owner can create, deactivate, reactivate and reset receptionist credentials. The one-time displayed password is randomly generated and hashed, not stored as plaintext. Reset/deactivation increments token_version; old sessions cannot regain access on reactivation. The receptionist can change their generated password in My Profile. There is no compulsory first-login password-change flow in this release.
- Owner/account management operations lock the business row before checking quota and changing accounts. No WhatsApp notification is sent on account creation.

## Release order

1. Review the stacked WhatsApp allowance and custom booking questions changes first. Back up and inspect the target database schema, including SHOW CREATE TABLE users and businesses. Confirm the current roles are SUPER_ADMIN, OWNER, STAFF and token_version exists. Adapt the migration if local schema differs.
2. Apply `database/migrations/20270101_receptionists.sql` after the earlier migrations in a disposable staging DB, then deploy the updated backend to staging. Existing users retain their roles and no new user is automatically created. Never deploy the new backend to a DB missing the new column.
3. Test on staging with the matching Flutter build. In your admin dashboard set an allowance for a test business, create a receptionist and log in. Verify scheduling and booking answers, create/edit/reschedule/cancel, customers, permission errors and session revocation. Test two independent businesses and an ordinary staff account; confirm each sees only permitted data.
4. Owners access More > Receptionists to manage their accounts. Platform admin uses Businesses > Edit to change their limit and Businesses > Receptionists to manage accounts.
5. Review, merge dependencies first, back up production and apply the validated migration before deploying the backend and app. No public site changes are necessary.

## Automated verification

```powershell
npx tsc --noEmit
node --import tsx --test scripts/test-receptionists.mjs scripts/test-booking-questions.mjs scripts/test-whatsapp-admin.mjs scripts/test-whatsapp-delivery.mjs tests/public-sessions.test.mjs
npm run build
```

For actual MySQL concurrency testing, create an **empty disposable local** schema named `tanzeem_receptionist_test` (and a local test user with schema permissions). Use the test credentials in .env.local or override DB_USER/DB_PASSWORD/DB_PORT. Never point this at production. The script refuses a nonempty schema or a different host/schema. It creates test tables and does not drop them:

```powershell
$env:DB_HOST="127.0.0.1"
$env:DB_NAME="tanzeem_receptionist_test"
$env:RECEPTIONIST_MYSQL_TEST="1"
npx tsx --env-file=.env.local scripts/test-receptionists-mysql.mjs
Remove-Item Env:DB_HOST, Env:DB_NAME, Env:RECEPTIONIST_MYSQL_TEST
```

Run Flutter analyze, test and two-account device smoke tests against staging before release. Automated tests reduce risk; they cannot establish a 100% safety guarantee.

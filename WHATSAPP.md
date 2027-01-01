# Tanzeem WhatsApp reminders

This change targets the Next.js backend on feature/public-private-sessions. The Flutter app already submits international phone numbers. No Meta credentials belong in Flutter, Cloudflare Pages, client bundles, logs, or source control. Tests stub fetch.

## Database preflight

Pause the old scheduler first. Back up and test on a disposable MySQL 8 clone. Flutter patch.sql omits appointment_reminders. Check SHOW CREATE TABLE for appointments, customers, businesses, services, appointment_services and appointment_reminders. The migration requires the existing reminder table and reuses idx_reminder_due. The MySQL test includes the baseline schema. For an existing table compare all baseline columns, nullable timestamps, indexable provider ID, InnoDB and allowed states (PENDING, SENDING, SENT, FAILED, CANCELLED, DELIVERED, READ). Reconcile duplicates manually before running DDL. Check for an existing equivalent unique index or other channels with multiple reminders per booking. Adapt the index in that case.

```sql
SELECT appointment_id,channel,COUNT(*) FROM appointment_reminders
GROUP BY appointment_id,channel HAVING COUNT(*)>1;
SELECT @@session.time_zone, NOW(), @@lc_time_names;
```

Run database/migrations/20261228_whatsapp.sql once before deploying. If it has already been applied, do not run it again. Apply database/migrations/20270101_whatsapp_quota.sql once after it, with the scheduler and the backend stopped. DDL commits independently. Leave old sent records alone, including simulated history. Review pending rows before activation. Use the same local time for MySQL and the booking application (Asia/Beirut for the Lebanon pilot), English month names and local DATETIME values. Scheduling is one calendar day before the start at the same local time. Short-notice bookings are skipped. This MVP assumes one timezone and one current reminder per booking. A time/customer change resets its tracking fields. An already dispatched message cannot be recalled.

## Consent

No consent is assumed from providing a number. Until a consent UI exists, a trusted operator records explicit permission for Tanzeem appointment reminders for that business and phone. Use bound parameters and keep an evidence reference. Phone is international digits without + in consent, with + in customers. Local-only numbers are skipped. Example for a first grant and withdrawal:

```sql
INSERT INTO whatsapp_reminder_consent
(business_id,customer_id,phone,granted_at,evidence) VALUES (?,?,?,NOW(),?);
UPDATE whatsapp_reminder_consent SET revoked_at=NOW()
WHERE business_id=? AND customer_id=? AND phone=?;
```

STOP or UNSUBSCRIBE on the shared number revokes all active grants for that phone. Handle other withdrawal requests manually. Require fresh evidence before re-enabling. A skipped reminder stays cancelled. Changes after claim may be too late for that attempt.

## Server configuration

Use the backend host's secret manager. Use separate random secrets for challenge and cron (at least 32 random bytes each, hex encoded). Rotate previously exposed credentials. Keep secrets out of NEXT_PUBLIC_ variables. Configure the existing DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME with a restricted application account.

- REMINDER_CRON_SECRET authenticates the scheduler.
- WHATSAPP_ACCESS_TOKEN is the replacement system-user token with messaging permission for the sender.
- WHATSAPP_APP_SECRET is the signing secret from the same Meta app.
- WHATSAPP_WEBHOOK_VERIFY_TOKEN is the independent challenge secret.
- WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_BUSINESS_ACCOUNT_ID identify the central sender and WABA.
- WHATSAPP_API_VERSION must be a supported Graph version in vNN.N form.
- WHATSAPP_TEMPLATE_LANGUAGE must match the approved English locale exactly (en or en_US as applicable).
- Leave WHATSAPP_TEMPLATE_APPROVED and WHATSAPP_SEND_ENABLED false. Remove obsolete WHATSAPP_TEST_MODE and test overrides. Test mode blocks sending.

Register the public HTTPS backend path /api/webhooks/whatsapp with the verify token. Subscribe the app to the correct WABA and messages field. Preserve raw POST bytes and redact challenge query strings at proxies. Check that Meta approved appointment_reminder as Utility with static header/footer and numbered body values in order (customer first name, business, services, date, time). Only then set WHATSAPP_TEMPLATE_APPROVED=true. Approval is operator-verified. Enable WHATSAPP_SEND_ENABLED=true only with explicit live-send authorization, first on an isolated pilot with a single consenting recipient. Both switches are required.

Schedule an HTTPS POST to /api/reminders every minute from a private job runner with x-cron-secret from its secret store. No request body. Allow for up to 20 sequential 10-second requests per run or reduce the batch for the hosting deadline. Monitor non-2xx responses and failed/unknown counts. To stop, disable the job and set WHATSAPP_SEND_ENABLED=false, redeploy and keep callbacks running.

API acceptance retains SENDING with a provider ID; SENT, DELIVERED and READ reflect signed callbacks. Times record local processing. Confirmed rate limits retry after 5 then 15 minutes, at most three attempts. Inspect SENDING rows older than 10 minutes by wa_claimed_at after crashes, timeouts or uncertain responses. Match wa_attempt with biz_opaque_callback_data or reconcile the provider ID. Never blindly replay. Only reset after proving no acceptance and rechecking booking and consent. Do not roll back to the previous sender with cron enabled.

## Tests

Use Node 24 and npm ci. The test runner tsx is already a development dependency.

```sh
npx next typegen
npx tsc --noEmit
node --import tsx --test scripts/test-whatsapp-delivery.mjs scripts/test-whatsapp-admin.mjs
```

For the SQL test create an empty disposable schema named tanzeem_whatsapp_quota_test on 127.0.0.1. Export DB_HOST, DB_PORT, DB_NAME, DB_USER and DB_PASSWORD for a test-only account restricted to it. Set WA_MYSQL_TEST=1 and run:

```sh
node --import tsx --test scripts/test-whatsapp-mysql.mjs
```

This leaves synthetic tables for inspection. Recreate the disposable schema before repeating. Verify cancellation, duplicate callbacks, short-notice appointments and withdrawal in staging before release.


## Per-business WhatsApp allowance

- Platform admin > Create business: set the recurring monthly WhatsApp message allowance.
- Platform admin > Businesses > Edit: change that recurring allowance, add a one-off number of extra messages, and see used/reserved, remaining, sent, delivered, pending, failed and the reminder/confirmation breakdown.
- The recurring limit renews at the beginning of each UTC calendar month. Top-ups are valid for the current UTC month only, do not roll over, and are additive. Reducing the allowance never erases usage; further messages wait if the remaining allowance is zero.
- A shared quota reservation is written atomically with the job claim before the external provider request. It is held while the send is pending, accepted, sent or ambiguous; definite failure/retry releases it. Signed delivery evidence reconciles the original reservation month, even if it arrives later. Meta billing is separate from this internal operational allowance.
- Existing businesses start at zero after the migration. Set their limits before enabling the scheduler. This ledger records new attempts only; earlier messages are not backfilled. Confirmation sending is not implemented in this change, but the shared reservation and tracking support its future integration.
- Jobs blocked by quota remain pending and are rechecked after 15 minutes, only while their appointments remain eligible. They do not incur an API attempt. Do not manually retry unknown sends until reconciled.
- The quota migration adds a recurring limit, a durable per-month counter, an attempt ledger and an admin adjustment audit table. Do not run it against production without a backup and a successful disposable local-schema test. After applying it to a staging database, create a synthetic business, set a limit of one, verify the next eligible reminder is blocked, add one extra credit through the admin dashboard, and verify it becomes available. Never send test messages to real clients.

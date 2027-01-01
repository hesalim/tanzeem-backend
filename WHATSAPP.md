# Tanzeem WhatsApp reminders and booking confirmations

This is the stacked Next.js backend WhatsApp feature. The Flutter app already submits international phone numbers. No Meta credentials belong in Flutter, Cloudflare Pages, client bundles, logs, or source control. Tests stub fetch.

## Database preflight

Pause the old scheduler first. Back up and test on a disposable MySQL 8 clone. Flutter patch.sql omits appointment_reminders. Check SHOW CREATE TABLE for appointments, customers, businesses, services, appointment_services and appointment_reminders. The migration requires the existing reminder table and reuses idx_reminder_due. The MySQL test includes the baseline schema. For an existing table compare all baseline columns, nullable timestamps, indexable provider ID, InnoDB and allowed states (PENDING, SENDING, SENT, FAILED, CANCELLED, DELIVERED, READ). Reconcile duplicates manually before running DDL. Check for an existing equivalent unique index or other channels with multiple reminders per booking. Adapt the index in that case.

```sql
SELECT appointment_id,channel,COUNT(*) FROM appointment_reminders
GROUP BY appointment_id,channel HAVING COUNT(*)>1;
SELECT @@session.time_zone, NOW(), @@lc_time_names;
```

Run database/migrations/20261228_whatsapp.sql once before deploying. If it has already been applied, do not run it again. Apply database/migrations/20270101_whatsapp_quota.sql once after it, then database/migrations/20270101_whatsapp_quota_confirmations.sql, with the scheduler and the backend stopped. DDL commits independently. Leave old sent records alone, including simulated history. Review pending rows before activation. Use the same local time for MySQL and the booking application (Asia/Beirut for the Lebanon pilot), English month names and local DATETIME values. Scheduling is one calendar day before the start at the same local time. Short-notice bookings are skipped. This MVP assumes one timezone, one current reminder and one confirmation per booking. A time/customer change resets its tracking fields. An already dispatched message cannot be recalled.

## Consent

No consent is assumed from providing a number. Until a consent UI exists, a trusted operator records explicit permission for each message type (reminders and/or booking confirmations) for that business, customer and phone. Existing reminder consent is not silently copied into the confirmation consent table. Use bound parameters and keep an evidence reference. Phone is international digits without + in consent, with + in customers. Local-only numbers are skipped. Example for a first grant and withdrawal:

```sql
INSERT INTO whatsapp_reminder_consent
(business_id,customer_id,phone,granted_at,evidence) VALUES (?,?,?,NOW(),?);
UPDATE whatsapp_reminder_consent SET revoked_at=NOW()
WHERE business_id=? AND customer_id=? AND phone=?;
```

For confirmation consent use the same bound-parameter statements with whatsapp_confirmation_consent instead of whatsapp_reminder_consent. STOP or UNSUBSCRIBE on the shared number revokes both types of active grants for that phone in one transaction. Handle other withdrawal requests manually. Require fresh evidence before re-enabling. A skipped reminder stays cancelled. Changes after claim may be too late for that attempt.

## Server configuration

Use the backend host's secret manager. Use separate random secrets for challenge and cron (at least 32 random bytes each, hex encoded). Rotate previously exposed credentials. Keep secrets out of NEXT_PUBLIC_ variables. Configure the existing DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME with a restricted application account.

- REMINDER_CRON_SECRET authenticates the scheduler.
- WHATSAPP_ACCESS_TOKEN is the replacement system-user token with messaging permission for the sender.
- WHATSAPP_APP_SECRET is the signing secret from the same Meta app.
- WHATSAPP_WEBHOOK_VERIFY_TOKEN is the independent challenge secret.
- WHATSAPP_PHONE_NUMBER_ID and WHATSAPP_BUSINESS_ACCOUNT_ID identify the central sender and WABA.
- WHATSAPP_API_VERSION must be a supported Graph version in vNN.N form.
- WHATSAPP_TEMPLATE_LANGUAGE must match the approved reminder template English locale exactly (en or en_US as applicable).
- WHATSAPP_CONFIRMATION_TEMPLATE_LANGUAGE must match the separately approved confirmation template locale.
- WHATSAPP_CONFIRMATION_TEMPLATE_APPROVED controls confirmations independently of WHATSAPP_TEMPLATE_APPROVED (reminders).
- Leave WHATSAPP_TEMPLATE_APPROVED, WHATSAPP_CONFIRMATION_TEMPLATE_APPROVED and WHATSAPP_SEND_ENABLED false until the individual templates and release are verified. Remove obsolete WHATSAPP_TEST_MODE and test overrides. Test mode blocks sending.

Register the public HTTPS backend path /api/webhooks/whatsapp with the verify token. Subscribe the app to the correct WABA and messages field. Preserve raw POST bytes and redact challenge query strings at proxies. Check that Meta approved appointment_reminder as Utility with static header/footer and numbered body values in order (customer first name, business, services, date, time). Only then set WHATSAPP_TEMPLATE_APPROVED=true. Approval is operator-verified. Enable WHATSAPP_SEND_ENABLED=true only with explicit live-send authorization, first on an isolated pilot with a single consenting recipient. The global switch and the respective template approval switch are required, in addition to the business switch, available credits and individual customer consent. A missing confirmation approval does not block an approved reminder.

Schedule an HTTPS POST to /api/reminders every minute from a private job runner with x-cron-secret from its secret store. No request body. Allow for up to 20 sequential 10-second requests per run or reduce the batch for the hosting deadline. Monitor non-2xx responses and failed/unknown counts. To stop, disable the job and set WHATSAPP_SEND_ENABLED=false, redeploy and keep callbacks running.

API acceptance retains SENDING with a provider ID; SENT, DELIVERED and READ reflect signed callbacks. Times record local processing. Confirmed rate limits retry after 5 then 15 minutes, at most three attempts. Inspect SENDING rows older than 10 minutes by wa_claimed_at after crashes, timeouts or uncertain responses. Match wa_attempt with biz_opaque_callback_data or reconcile the provider ID. Never blindly replay. Only reset after proving no acceptance and rechecking booking and consent. Do not roll back to the previous sender with cron enabled.

## Tests

Use Node 24 and npm ci. The test runner tsx is already a development dependency.

```sh
npx next typegen
npx tsc --noEmit
node --import tsx --test scripts/test-whatsapp-delivery.mjs scripts/test-whatsapp-admin.mjs scripts/test-whatsapp-scheduling.mjs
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
- Existing businesses start at zero after the migration. Set their limits before enabling the scheduler. This ledger records new attempts only; earlier messages are not backfilled. Confirmation sending now uses the same atomic reservation and tracking. The admin dashboard reports both types separately.
- Jobs blocked by quota remain pending and are rechecked after 15 minutes, only while their appointments remain eligible. For confirmation, the dispatch deadline is 60 minutes after the appointment was first confirmed. They do not incur an API attempt. Do not manually retry unknown sends until reconciled.
- The quota migration adds a recurring limit, a durable per-month counter, an attempt ledger and an admin adjustment audit table. Do not run it against production without a backup and a successful disposable local-schema test. After applying it to a staging database, create a synthetic business, set a limit of one, verify the next eligible reminder is blocked, add one extra credit through the admin dashboard, and verify it becomes available. Never send test messages to real clients.

## Booking confirmations and independent switches

**Migration:** `20270101_whatsapp_quota_confirmations.sql` must be applied after the original reminder and quota migrations and tested with the scheduler stopped before the updated backend starts. Inspect `SHOW CREATE TABLE appointment_reminders` and confirm `uq_booking_channel` exists from the initial migration; the new unique key includes `message_type`. Check for unexpected channels and duplicate jobs before deploying. Existing reminder rows remain reminders and existing businesses keep their previous reminder access. Confirmation is disabled for existing businesses. New businesses default to both off.

In platform admin **Create business / Edit business → WhatsApp settings**, select Booking confirmations and Appointment reminders independently. Both share the recurring monthly limit and top-ups. The list shows the enabled combination and the edit form shows per-type provider-confirmed sent totals, reserved/used credits, and overall delivery state. An enabled setting is not a claim that Meta has approved the template or that customer consent exists.

- Scheduled reminders are queued at local appointment time minus one calendar day.
- Booking confirmation is queued in the same transaction as a new confirmed appointment (owner, staff, receptionist or public booking) or a first pending-to-confirmed status transition. The same worker sends it when next invoked (normally within about a minute, subject to queue/provider delay).
- A confirmation has a unique job per appointment and expires 60 minutes after queueing, or when the appointment starts, whichever comes first. Turning the feature on does not schedule messages for earlier bookings. Editing/rescheduling never sends a second confirmation for the booking; an unsent eligible confirmation uses the current details when claimed. This release does not send separate reschedule or cancellation messages.
- A genuine reschedule may schedule a new day-before reminder if the reminder switch is on. Disabling a feature changes a generation/version and invalidates unsent jobs; re-enabling will not revive those jobs. Already claimed/sent messages cannot be recalled. Unapproved template jobs are not claimed and cannot starve approved jobs; expired jobs are cancelled when they are next eligible for processing.
- Both types must have active explicit consent for their own table, exact customer/business/normalized international phone and evidence. The previous consent capture remains a trusted operator procedure; a customer-facing consent UI and production onboarding still need to be validated/implemented before rollout to real customers.
- No external send takes place during booking. Claims, quota reservations, retries, ambiguous outcomes and signed callbacks follow the established outbox flow. The one private scheduled POST to /api/reminders processes both types.

### Submit the separate confirmation template

Use Meta WhatsApp Manager → Message templates, or the optional read-only check and explicit submission script on your local backend with existing server credentials (template-management permission required).

Name: `appointment_confirmation`
Category: Utility
Language: English (use the exact selected locale, e.g. `en`)
Body with numbered positional variables (optional static footer: `Powered by Tanzeem`):

```text
Hello {{1}},

Your appointment at {{2}} is confirmed.

Service: {{3}}
Date: {{4}}
Time: {{5}}

To change or cancel your appointment, please contact the business.
```

Example values in order: Sam, Studio Belle, Haircut, 15 January 2027, 3:00 PM. Do not use real customer data in the sample. No buttons or dynamic header. The checker accepts the exact static `Powered by Tanzeem` footer or no footer; the automated submission command continues to create a body-only template.

```powershell
npx tsx --env-file=.env.local scripts/prepare-whatsapp-confirmation-template.mjs
npx tsx --env-file=.env.local scripts/prepare-whatsapp-confirmation-template.mjs --submit
```

The first command only checks/prints the proposed template. The second submits a missing template for approval; it refuses to overwrite a different existing template and never sends a message. After approval, run the first command again to verify status and shape. If no template-management permission, submit manually in WhatsApp Manager. Meta may reject, reclassify, or require changes. Do not turn on the approval gate before confirming the exact template and locale.

Keep `WHATSAPP_SEND_ENABLED=false` until staging is verified. Once authorized for the isolated pilot, use the appropriate individually verified template gates, the business flags and the test-only recipient consent. Test all four settings, quota contention, opt-outs, cancelled/changed appointments, confirmation expiry, and actual production callback delivery. Monitor failure/unknown states and avoid blind replays. The public website and Flutter app do not need a confirmation-specific client update for the server-driven dispatch. They still need a normal consent collection workflow for commercial onboarding.

Meta reference: https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates/

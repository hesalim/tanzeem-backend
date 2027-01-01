# Custom online booking questions

## How it works

- Platform administrator: enable **Custom booking questions** in Create business or Edit business.
- Business owner: Flutter app > More > Booking Questions. Add up to 20 questions, choose short text, long text, one choice, multiple choices or yes/no, set required/optional, arrange the order and apply to all services or selected services. Save the entire form.
- Online customer: questions appear after choosing the service/time, before confirming the booking. Both the built-in Beauty/Creative Atelier flow and the separate Audacity site support the API.
- Business owner or assigned staff member: open Appointment Details to read the original wording and answers. A group booking collects one set of responses per reservation (not separately for each guest).
- A disabled or unconfigured business retains the normal booking flow. Disable/re-enable preserves question configuration and historical answers. Form revisions protect against concurrent changes; outdated customer submissions are rejected and refreshed. Existing answers remain unchanged on rescheduling and question edits. If an appointment is reassigned to a different customer, the previous customer's answers are cleared to prevent misattribution.
- Prefer questions about appointment preferences. Avoid unnecessary sensitive personal information. Never request payment-card data, passwords or other credentials.

## Local and staging rollout

1. Back up the database. First complete the WhatsApp allowance branch's verification and apply its migrations if not yet installed. Then apply `database/migrations/20270101_booking_questions.sql` exactly once before starting this backend. MySQL DDL is not all-or-nothing; inspect columns if a migration fails.
2. The new feature defaults to OFF. Deploy the backend first, then matching Flutter and website branches. Enable on a synthetic pilot business only after the corresponding booking UI is updated. The separate Audacity website retains its existing localhost API URL and CORS configuration; production hosting needs an explicitly configured backend URL and allowed origin.
3. Run these automated tests with Node 24 and installed dependencies:

```sh
npx next typegen
npx tsc --noEmit
node --import tsx --test scripts/test-booking-questions.mjs scripts/test-whatsapp-admin.mjs scripts/test-whatsapp-delivery.mjs tests/public-sessions.test.mjs
npm run build
```

For the database test create a **new empty disposable local MySQL 8 schema** named `tanzeem_booking_questions_test` (not the business database). Set DB_HOST=127.0.0.1, DB_NAME=tanzeem_booking_questions_test, DB_PORT, DB_USER and DB_PASSWORD to a test-only account limited to that schema, and BOOKING_QUESTIONS_MYSQL_TEST=1. Run `node --import tsx --test scripts/test-booking-questions-mysql.mjs`. The test creates synthetic tables, leaves them for inspection and never sends WhatsApp requests. Use an empty test schema on every run.

## Manual acceptance checks

- Create two synthetic businesses. Enable questions for one only.
- As owner, configure "What would you like to drink?" (required one-choice), optional snack choices, a required yes/no question and a special requests text question. Restrict one question to a particular service. Try reordering and deleting.
- Confirm that the correct questions appear for each service and never on the disabled business. Required unanswered questions, unknown option values and outdated forms must not create appointments.
- Book with valid answers. Confirm the details in the Flutter app as the owner and the assigned staff member, and verify another business/staff cannot read those answers. Editing the question wording must not change the recorded answer. Reassigning the customer must clear the older customer's response.
- Verify the ordinary booking flow, appointment rescheduling, cancellation, reminder scheduling and public-session capacity still work.
- Run `flutter analyze` and Flutter tests/build on the app repository branch; verify owner question editing and the answers section on actual Android/iOS/web targets.

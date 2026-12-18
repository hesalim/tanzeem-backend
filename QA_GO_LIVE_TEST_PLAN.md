# Tanzeem First-Release QA & Go-Live Test Plan

**Document status:** Draft execution baseline  
**Product:** Tanzeem mobile app, backend API, public booking websites, and platform admin  
**Target:** First commercial release  
**Rule:** A test is not passed because a screen looks correct. Record the build, device, account, test data, actual result, evidence, date, and tester.

---

## 1. Release gates

Do not publish until all P0 and P1 tests pass, no unresolved critical/high defects remain, production configuration is verified, backups and recovery are tested, and store-policy requirements are complete.

- **P0 / Blocker:** data loss, cross-business data exposure, unauthorized access, double booking, incorrect payment state, account takeover, app crash preventing core use.
- **P1 / Critical:** major workflow broken, wrong business/staff permissions, payment/booking cannot complete, severe device-specific UI break.
- **P2 / Major:** workaround exists; important feature or layout degraded.
- **P3 / Minor:** cosmetic or low-impact issue.

Defect states: New → Triaged → In progress → Fixed → Retest → Closed. Reopen if reproduced.

## 2. Test environments and devices

Use a staging backend and staging database with synthetic data. Never run destructive tests against production or real client data.

| Platform | Required coverage |
|---|---|
| Samsung Android | Actual Samsung phone used by owner; current Android version; one smaller and one larger display if available |
| Other Android | At least one non-Samsung Android device or emulator |
| iPhone | At least one physical iPhone; include a small viewport (iPhone SE class) and a current mainstream iPhone |
| Android emulator | Small, standard and large logical screen sizes; current and minimum supported OS |
| iOS simulator | Small and current iPhone sizes; supported iOS versions |
| Web | Chrome desktop, Chrome Android, Safari iOS, Safari macOS if available |
| Network | Stable Wi-Fi, mobile data, slow network, offline, intermittent connection |

Record exact model, OS/build, app version, screen size, font/display scaling, language, timezone and network for every device run.

**Critical configuration check:** Flutter currently has a development base URL of `http://127.0.0.1:3000` in `lib/config/api_config.dart`. A physical phone's 127.0.0.1 refers to the phone itself, not the developer PC or production server. Before device/release tests, configure a secure production HTTPS API URL using release configuration; verify no localhost URL or development secret is shipped.

## 3. Test data and account matrix

Create isolated synthetic businesses:
- Business A: owner + two active staff, several services, business hours, customers, appointments, expenses and events.
- Business B: different owner + staff, used for tenant-isolation tests.
- Business C: no staff, no services, incomplete setup.
- Business D: suspended and then expired business.
- Staff account with login; staff record without login; inactive staff account.
- Customers with duplicate-looking names, different phone formats and different booking histories.
- Services with short, long, zero/invalid duration attempts, different prices and different staff assignments.
- Payment test records in sandbox/test mode only.

Never use a real customer's personal data in screenshots or test evidence.

## 4. Authentication, sessions and account security

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| AUTH-001 | P0 | Sign up with valid owner details | One owner account created; password stored hashed; response contains only intended fields |
| AUTH-002 | P1 | Sign up with missing/blank required fields | Validation error; no partial user/business records |
| AUTH-003 | P1 | Sign up with malformed email, overlong values and whitespace | Clear validation; normalized values; no malformed records |
| AUTH-004 | P0 | Sign up twice with same email | Duplicate rejected safely; no second account |
| AUTH-005 | P1 | Sign up with weak/short password | Rejected according to password policy |
| AUTH-006 | P0 | Login with correct credentials | Correct account and role loaded; session created |
| AUTH-007 | P1 | Login with wrong password or unknown email | Generic safe error; no information disclosure |
| AUTH-008 | P1 | Repeated failed logins | Rate limiting/abuse protection works; account not permanently locked by trivial abuse |
| AUTH-009 | P0 | Owner logs out | Refresh token revoked; app returns to login; protected API calls fail |
| AUTH-010 | P0 | Expired access token with valid refresh token | Refresh succeeds once; request retries safely |
| AUTH-011 | P0 | Expired/revoked refresh token | Session cleared; user must authenticate again |
| AUTH-012 | P0 | Multiple simultaneous API calls receive 401 | Only one refresh operation runs; no token race or accidental logout |
| AUTH-013 | P0 | Logout while refresh is in progress | Refresh cannot restore the logged-out session |
| AUTH-014 | P1 | Kill/restart app with valid session | Session restores safely; expired token refreshes correctly |
| AUTH-015 | P1 | Change device time/timezone | Server-side expiry decisions remain authoritative |
| AUTH-016 | P0 | Reset owner/staff password from admin | New password works; old password fails; existing sessions are invalidated |
| AUTH-017 | P1 | Reset inactive/unlinked account password | Operation is rejected safely with a clear message |
| AUTH-018 | P1 | Temporary password displayed once | It is not logged or persisted in plaintext; operator can copy securely |
| AUTH-019 | P1 | Try admin routes as owner/staff/anonymous | All denied; only authorized Super Admin succeeds |
| AUTH-020 | P0 | Change user ID/business ID in requests | Server never trusts client-supplied tenant or role identifiers |

## 5. Business setup, profile and hours

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| BUS-001 | P0 | Owner completes business setup with valid data | Business linked to correct owner |
| BUS-002 | P1 | Setup with missing/invalid fields | Validation; no partial business |
| BUS-003 | P0 | Owner A requests Business B profile | Forbidden/not found; no data leakage |
| BUS-004 | P1 | Edit business name, phone, address and details | Changes persist and display consistently |
| BUS-005 | P1 | Configure normal opening hours | Saved hours drive availability correctly |
| BUS-006 | P1 | Configure closed day | No slots offered |
| BUS-007 | P1 | Configure split shifts/breaks | Slots only within working intervals |
| BUS-008 | P1 | Configure overnight or cross-midnight hours if supported | Correct date/time handling; otherwise clearly rejected |
| BUS-009 | P1 | Invalid or overlapping business hours | Rejected or normalized according to documented rule |
| BUS-010 | P0 | Suspend business in admin | Owner/staff access blocked on login and protected API requests |
| BUS-011 | P0 | Set expiry in past | Business access blocked; public booking behavior matches the defined policy |
| BUS-012 | P0 | Renew expired business to future date | Access restored without recreating accounts or losing data |
| BUS-013 | P0 | Existing business with no expiry | Behavior matches documented migration policy |
| BUS-014 | P1 | Change expiry around midnight/timezone boundary | Server's timezone rule is consistent; no early/late accidental access |
| BUS-015 | P0 | Expired user keeps old JWT and calls API | Backend denies access; UI logout/session handling is safe |

## 6. Staff, roles, limits and availability

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| STAFF-001 | P1 | Owner adds staff without login | Staff record created; no login credentials created |
| STAFF-002 | P0 | Owner adds staff with valid login details | User and staff linked to same business |
| STAFF-003 | P1 | Duplicate staff email / existing user email | Safe validation; no duplicate or cross-linked records |
| STAFF-004 | P0 | Staff member attempts owner-only endpoint | Denied server-side |
| STAFF-005 | P0 | Staff attempts another staff member's private data | Denied |
| STAFF-006 | P1 | Edit staff name/contact | Changes persist |
| STAFF-007 | P0 | Deactivate staff with future appointments | Defined behavior applied; no orphaned/incorrect bookings |
| STAFF-008 | P0 | Reactivate staff below capacity | Reactivation succeeds |
| STAFF-009 | P0 | Reactivate staff at capacity | Rejected with clear message |
| STAFF-010 | P0 | Add staff at max_staff limit | Rejected; no partial user/staff record |
| STAFF-011 | P0 | Owner is not counted toward staff allowance | Count includes only active non-owner staff |
| STAFF-012 | P0 | Deactivate employee | Seat becomes available exactly once |
| STAFF-013 | P0 | Two simultaneous add-staff requests for last seat | Only one succeeds; limit is never exceeded |
| STAFF-014 | P1 | Admin changes allowance below current active staff count | Rejected; no invalid allowance stored |
| STAFF-015 | P1 | Admin increases/decreases allowance | New capacity applies consistently |
| STAFF-016 | P1 | Assign/unassign services to staff | Availability and service eligibility update correctly |
| STAFF-017 | P1 | Staff availability and time off | Slots exclude non-working/time-off periods |
| STAFF-018 | P1 | Staff account reset password | New password and session invalidation work |
| STAFF-019 | P1 | Staff with no linked user tries login | Safe rejection; no accidental account creation |

## 7. Services and pricing

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| SVC-001 | P1 | Create service with valid name, price and duration | Saved and available to the correct business |
| SVC-002 | P1 | Create service with zero/negative/invalid duration | Rejected |
| SVC-003 | P1 | Create service with zero/negative/large price | Validation follows business rules |
| SVC-004 | P1 | Edit service name, duration and price | Existing records retain correct historical values where required |
| SVC-005 | P0 | Business A accesses/edits Business B service ID | Denied |
| SVC-006 | P1 | Deactivate service | Not offered for new public bookings |
| SVC-007 | P1 | Service assigned to no staff | No staff slots returned |
| SVC-008 | P1 | Service assigned to multiple staff | Each eligible staff member's availability is correct |
| SVC-009 | P1 | Change duration after bookings exist | Existing appointment duration/history remains correct |

## 8. Appointment scheduling and booking engine

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| BOOK-001 | P0 | Create appointment in valid available slot | One appointment created with correct business/staff/service/customer |
| BOOK-002 | P0 | Two customers book same staff/time simultaneously | At most one booking succeeds |
| BOOK-003 | P0 | Two customers book different staff at same time | Both may succeed if resources are independent |
| BOOK-004 | P0 | Appointment duration overlaps next booking | Conflict prevented |
| BOOK-005 | P1 | Slot exactly before/after existing booking | Boundary logic correct; no accidental overlap |
| BOOK-006 | P1 | Booking outside business hours | Rejected |
| BOOK-007 | P1 | Booking during break/closed day | Rejected |
| BOOK-008 | P1 | Booking during staff time off | Rejected |
| BOOK-009 | P1 | Staff not assigned to selected service | Rejected |
| BOOK-010 | P1 | Inactive staff/service selected | Rejected |
| BOOK-011 | P1 | Past-date/past-time booking | Rejected according to policy |
| BOOK-012 | P1 | Invalid date, malformed date, leap day | Correct validation |
| BOOK-013 | P0 | Double tap / retry same booking request | Idempotent or duplicate prevention; no duplicate appointment |
| BOOK-014 | P0 | Network times out after server created booking; client retries | User sees actual booking state; no duplicate |
| BOOK-015 | P1 | Edit appointment to available slot | Old slot released and new slot reserved atomically |
| BOOK-016 | P0 | Two users edit/move same appointment concurrently | No lost update or double reservation |
| BOOK-017 | P1 | Cancel appointment | Status/history and slot availability update correctly |
| BOOK-018 | P1 | Complete appointment | Correct completed state and finance calculations |
| BOOK-019 | P1 | Change service price after appointment booked | Existing appointment's charged price follows documented snapshot rule |
| BOOK-020 | P1 | Appointment across midnight/timezone boundary | Correct local display and server storage |
| BOOK-021 | P1 | Public booking for unpublished/unknown slug | Safe 404; no internal business data |
| BOOK-022 | P0 | Public booking for suspended/expired business | Blocked according to policy |
| BOOK-023 | P1 | Public slot list stale after another booking | Booking endpoint revalidates availability; stale slot cannot double-book |
| BOOK-024 | P1 | Large service duration and day-end boundary | No slot extends beyond working hours |

## 9. Customers and customer records

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| CUST-001 | P1 | Create customer with valid details | Saved to current business |
| CUST-002 | P1 | Create with missing name/invalid phone | Validation shown |
| CUST-003 | P1 | Duplicate phone/email | Duplicate handling follows defined rule |
| CUST-004 | P1 | Edit customer details | Updates persist |
| CUST-005 | P0 | Business A tries to access Business B customer | Denied |
| CUST-006 | P1 | Delete/deactivate customer with booking history | Referential/history policy preserved |
| CUST-007 | P1 | Customer with same name as another customer | Correct record is selected |
| CUST-008 | P1 | Phone numbers with country code, leading zero and spaces | Normalization/display correct |

## 10. Payments and Whish flow

Execute only with approved sandbox/test credentials or controlled low-value test transactions. Never expose real card/payment secrets in test evidence.

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| PAY-001 | P0 | Create deposit/payment request for valid booking | Correct amount, currency, business and appointment association |
| PAY-002 | P0 | Submit valid Whish payment proof/reference | Payment enters correct pending/verification state |
| PAY-003 | P0 | Verify valid payment | Payment status changes once; booking/deposit state correct |
| PAY-004 | P0 | Verify same payment twice | Idempotent; no duplicate credit or state transition |
| PAY-005 | P0 | Submit invalid reference/proof | Rejected or flagged; no payment marked complete |
| PAY-006 | P0 | Payment amount differs from expected | Rejected or flagged for manual review |
| PAY-007 | P0 | Payment belongs to another business/appointment | Rejected; no cross-tenant payment access |
| PAY-008 | P0 | Client retries submit after timeout | No duplicate payment record |
| PAY-009 | P1 | Payment remains pending past timeout | Correct expiry/reconciliation behavior |
| PAY-010 | P1 | Cancel booking with pending deposit | Defined refund/forfeit/manual handling is clear |
| PAY-011 | P0 | Tamper with payment status from client | Server ignores client-supplied trusted status |
| PAY-012 | P1 | Payment notification/webhook repeated/out of order if used | Signature/authentication verified; idempotent processing |
| PAY-013 | P1 | Payment record list filtered by period | Correct date and business filtering |
| PAY-014 | P1 | Payment currency/rounding | No floating-point or currency display error |

## 11. Finances, expenses and reporting

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| FIN-001 | P1 | Add expense with valid date/amount/category | Expense saved to current business |
| FIN-002 | P1 | Negative/zero/invalid expense amount | Rejected |
| FIN-003 | P0 | Business A reads Business B finances | Denied |
| FIN-004 | P1 | Revenue from completed appointments | Matches source appointment/payment rules |
| FIN-005 | P1 | Pending/cancelled appointments | Excluded/included according to documented finance policy |
| FIN-006 | P1 | Deposit and final payment | No double counting in revenue/profit |
| FIN-007 | P1 | Today/week/month/all filters | Date boundaries and totals correct |
| FIN-008 | P1 | Month/year transition and leap year | Correct totals |
| FIN-009 | P1 | Expense edited/deactivated | Reports recalculate correctly |
| FIN-010 | P1 | Concurrent updates to expense/appointment | No stale or duplicated totals |

## 12. Events and registrations

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| EVT-001 | P1 | Create event with valid date, capacity and details | Event saved |
| EVT-002 | P1 | Register participant within capacity | Registration created once |
| EVT-003 | P0 | Two users register for final available place simultaneously | Capacity never exceeded |
| EVT-004 | P1 | Register duplicate participant | Duplicate handling is correct |
| EVT-005 | P1 | Cancel registration | Capacity released correctly |
| EVT-006 | P1 | Register after event closed/full | Rejected |
| EVT-007 | P0 | Business A accesses Business B event/registration | Denied |
| EVT-008 | P1 | Edit event date/capacity after registrations | Existing registrations remain consistent |

## 13. Reminders and WhatsApp

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| MSG-001 | P1 | Trigger reminder for eligible appointment | Correct recipient, time, business and content |
| MSG-002 | P1 | Reminder for cancelled appointment | Not sent |
| MSG-003 | P1 | Reminder for completed appointment | Not sent unless specifically intended |
| MSG-004 | P0 | Reminder job runs twice | No duplicate message |
| MSG-005 | P1 | Invalid/missing phone number | Logged safely; app remains stable |
| MSG-006 | P1 | WhatsApp provider unavailable | Retry/backoff and failure visibility; no app crash |
| MSG-007 | P1 | Timezone/DST boundary | Reminder sent at intended local time |
| MSG-008 | P1 | Business opt-out/preferences if supported | Preferences respected |
| MSG-009 | P0 | Reminder content for Business A accidentally includes Business B data | Never occurs |

## 14. Public business websites and booking journey

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| WEB-001 | P1 | Open published business slug | Correct business website loads |
| WEB-002 | P1 | Unknown/unpublished slug | Clean not-found page |
| WEB-003 | P0 | Slug collision or duplicate slug attempt | Unique slug enforced |
| WEB-004 | P1 | Service list and prices | Correct current business data only |
| WEB-005 | P1 | Select staff/service/date | Valid slots loaded |
| WEB-006 | P0 | Submit public booking while slot is taken concurrently | Conflict handled gracefully; no duplicate |
| WEB-007 | P1 | Refresh/back button during booking flow | No accidental duplicate booking or lost state |
| WEB-008 | P1 | Mobile Safari and Chrome Android booking | Full flow works on real phones |
| WEB-009 | P1 | Keyboard, autofill and phone input | Inputs usable and validated |
| WEB-010 | P1 | Business suspended/expired/unpublished | Public availability follows explicit business policy |
| WEB-011 | P2 | Slow image/font/network load | Content remains usable; no layout collapse |
| WEB-012 | P1 | Direct link/shared booking URL | Opens correctly from messaging apps |

## 15. Platform admin dashboard

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| ADM-001 | P0 | Super Admin login | Dashboard opens only for authorized admin |
| ADM-002 | P0 | Owner/staff attempts admin URL/API | Denied |
| ADM-003 | P1 | Create business and owner | Both linked correctly; no partial setup |
| ADM-004 | P1 | Edit business fields and staff allowance | Persisted correctly |
| ADM-005 | P0 | Staff limit concurrency and owner exclusion | Same rules as STAFF tests |
| ADM-006 | P0 | Set past expiry | Business and staff protected APIs blocked |
| ADM-007 | P0 | Extend expiry | Access restored |
| ADM-008 | P0 | Suspend/reactivate business | Access reflects status immediately |
| ADM-009 | P0 | Reset owner password | Old sessions invalidated; temporary password works |
| ADM-010 | P0 | Reset staff password | Old sessions invalidated; temporary password works |
| ADM-011 | P1 | Reset password on inactive or unlinked staff | Safe rejection |
| ADM-012 | P1 | Search/filter businesses | Correct results; no missing records |
| ADM-013 | P1 | Refresh dashboard after create/edit | State consistent with database |
| ADM-014 | P1 | Admin API network/server error | Clear feedback; no false success |
| ADM-015 | P1 | Admin session expires | Redirect to login; no sensitive screen remains accessible |

## 16. Mobile UI, device compatibility and accessibility

Run the core user journeys on a physical Samsung and a physical iPhone, not just emulators.

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| MOB-001 | P0 | Install and launch on Samsung device | No crash; correct first screen |
| MOB-002 | P0 | Install and launch on iPhone | No crash; correct first screen |
| MOB-003 | P1 | Login screen at small viewport | No clipped fields/buttons; keyboard does not hide submit |
| MOB-004 | P1 | Main navigation on small screen | Labels/icons readable; navigation reachable |
| MOB-005 | P1 | Calendar in portrait and landscape | No overflow; dates and actions usable |
| MOB-006 | P1 | Appointment form with keyboard open | Fields scroll into view; save accessible |
| MOB-007 | P1 | Long names, long service names, large amounts | Wrap/ellipsis gracefully; no overflow |
| MOB-008 | P1 | System font/display scaling 100%, 125%, 150% | Critical content remains accessible |
| MOB-009 | P1 | Dark mode/system appearance if supported | Correct contrast and no invisible elements |
| MOB-010 | P1 | Notch, status bar, gesture navigation and safe areas | No overlap |
| MOB-011 | P1 | Smallest supported phone screen | All core actions reachable |
| MOB-012 | P1 | Large phone/tablet layout | No stretched or awkward UI |
| MOB-013 | P1 | Rotate device during form/calendar | State retained or orientation intentionally locked |
| MOB-014 | P1 | Android back button / iOS swipe back | Navigation and unsaved changes handled correctly |
| MOB-015 | P1 | Screen reader labels and focus order | Important controls announced and reachable |
| MOB-016 | P1 | Touch target size and spacing | Buttons reliably tappable; no accidental adjacent action |
| MOB-017 | P1 | RTL/Arabic locale if supported | Layout and text direction correct |
| MOB-018 | P1 | App background/resume during request | No duplicate submissions or lost session |
| MOB-019 | P1 | Low memory/app process killed | Safe state restoration |
| MOB-020 | P1 | App update over previous version | Session/data migration safe |

## 17. Multi-user, concurrency, performance and resilience

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| LOAD-001 | P0 | Two owners from separate businesses use app simultaneously | Complete tenant isolation |
| LOAD-002 | P0 | Multiple staff book/view schedule concurrently | No cross-user state leakage or duplicate booking |
| LOAD-003 | P0 | 10–20 simulated concurrent users on core reads | No unhandled errors; latency recorded |
| LOAD-004 | P0 | Concurrent booking attempts for same staff/time | Only one valid booking |
| LOAD-005 | P0 | Concurrent last-seat staff creation | Staff limit never exceeded |
| LOAD-006 | P0 | Concurrent event registrations for final seat | Capacity never exceeded |
| LOAD-007 | P1 | Slow 3G/mobile connection | Loading and retry behavior clear |
| LOAD-008 | P1 | Network disconnect during read | Recoverable error; no stale success |
| LOAD-009 | P0 | Network disconnect during write after request reached server | Reconcile server state; avoid duplicate write |
| LOAD-010 | P1 | Backend restart during active app session | Client recovers safely |
| LOAD-011 | P1 | Database unavailable | Clear service error; no corruption/partial records |
| LOAD-012 | P1 | Large business dataset | Lists and calendar remain usable |
| LOAD-013 | P1 | Repeated navigation/refresh for extended session | No memory growth or progressive slowdown |
| LOAD-014 | P1 | API response timing and error rate under load | Establish baseline and agreed release thresholds |
| LOAD-015 | P0 | Run DB backup and restore to isolated staging | Data restored and integrity verified |

**Load-test scenarios must use staging data.** Define target concurrency and acceptable latency before the run; do not claim production capacity from a small manual test.

## 18. Security, privacy and data integrity

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| SEC-001 | P0 | Change business ID in every relevant API request | Server derives/validates tenant access; no IDOR |
| SEC-002 | P0 | Change appointment/customer/staff/service/event IDs | No cross-business read/write |
| SEC-003 | P0 | Send owner-only API call as staff | Server denies |
| SEC-004 | P0 | Send admin API call as owner | Server denies |
| SEC-005 | P0 | SQL injection strings in search and form fields | Parameterized queries; no query manipulation |
| SEC-006 | P1 | HTML/script payload in customer/business names | Safely encoded; no XSS |
| SEC-007 | P0 | Inspect app bundle and logs for secrets | No DB credentials, JWT secret or private API key shipped |
| SEC-008 | P0 | Production API over HTTP | Release uses HTTPS only |
| SEC-009 | P1 | Expired business with previously issued token | All protected APIs deny access |
| SEC-010 | P1 | Password reset invalidates tokens/refresh tokens | Old sessions cannot refresh |
| SEC-011 | P1 | Sensitive data in logs/errors | Passwords, tokens, payment secrets and private customer data not logged |
| SEC-012 | P1 | Privacy policy and data retention | Accurate, accessible and consistent with actual behavior |
| SEC-013 | P1 | Account deletion request | User can initiate deletion as required by store policy; retention exceptions documented |
| SEC-014 | P1 | Database backup access | Restricted, encrypted and recoverable |
| SEC-015 | P1 | CORS, cookie and admin session configuration | Production origins and secure cookie attributes correctly configured |

## 19. Build, deployment and release verification

| ID | Priority | Scenario / execution | Expected result |
|---|---|---|---|
| REL-001 | P0 | Backend production build | TypeScript/build succeeds |
| REL-002 | P0 | Flutter static analysis | No release-blocking analyzer errors |
| REL-003 | P0 | Flutter unit/widget tests | All automated tests pass |
| REL-004 | P0 | Release build for Android | Signed release AAB builds |
| REL-005 | P0 | Release build for iOS | Archive/signing succeeds on macOS/Xcode |
| REL-006 | P0 | Production environment configuration | Correct HTTPS API, DB, secrets, CORS and webhook URLs |
| REL-007 | P0 | Fresh install against production staging | Signup/login/core flow succeeds |
| REL-008 | P0 | Upgrade from previous app version | Existing user data/session remains valid or migrates safely |
| REL-009 | P0 | Production DB migration rehearsal | Backup, migration and rollback/recovery procedure verified |
| REL-010 | P1 | Crash/error monitoring | Release errors can be observed without exposing private data |
| REL-011 | P1 | Health check and uptime alert | Backend/database failure is detectable |
| REL-012 | P0 | Rollback to previous backend/app release | Recovery procedure documented and rehearsed |

## 20. Tuesday client onboarding — Miled / workshop website

Treat this as a real pilot acceptance test, not only a design meeting.

### Meeting discovery checklist
- Confirm workshop/atelier name, spelling and brand assets.
- Understand the desired visual style, colors, typography and reference websites.
- Obtain approved logo, photos, text and contact information.
- Confirm services/workshops, descriptions, prices, duration, capacity and schedule.
- Confirm whether users book appointments, register for group events, or both.
- Confirm staff/team and who manages bookings.
- Confirm customer contact and notification preferences.
- Confirm domain/subdomain and what content may be public.
- Agree who approves the final design and the acceptance date.

### Build and acceptance tests
- [ ] Website matches approved brief and assets.
- [ ] Correct business slug, branding and business details.
- [ ] Every service/event has correct content, price, duration and capacity.
- [ ] Booking/registration flow works from a fresh browser.
- [ ] Slots/capacity update after successful booking.
- [ ] Duplicate booking/registration is prevented.
- [ ] Mobile Safari and Samsung Chrome layout checked.
- [ ] Contact links and WhatsApp links open the correct destination.
- [ ] Owner/staff can see and manage incoming records.
- [ ] Client signs off on content and behavior before publication.

Do not promise functionality that has not been verified in the production backend.

## 21. App Store and Google Play preparation

### Start immediately — do not wait for the final test pass
- Confirm developer account ownership, legal entity/name and access.
- Confirm bundle ID / Android application ID and signing ownership.
- Prepare app name, description, keywords, screenshots and icon.
- Prepare privacy policy URL, support URL, contact email and data-safety disclosures.
- Prepare reviewer demo accounts for owner and staff roles, with seeded data and working backend.
- Explain the direct-to-business SaaS model and that business subscriptions are sold directly to business customers; validate the precise payment design against current Apple/Google policy before submission.
- Check account creation and account deletion requirements.
- Check permissions, SDK disclosures, age/content rating and data collection.
- Upload early builds to internal testing/TestFlight once a stable candidate exists.

### Apple
Apple currently reports that it reviews at least 50% of submissions in under 24 hours and 90% in under 48 hours, but incomplete submissions, new-app checks, policy questions and rejections can extend the calendar. Provide valid reviewer credentials and instructions. Official reference: https://developer.apple.com/app-store/review/

### Google Play
If the Play developer account is a **personal account created after 13 November 2023**, Google requires a closed test with at least 12 testers opted in continuously for 14 days before applying for production access. Google says production-access review usually takes seven days or less, but can take longer. Organization accounts are not subject to that specific new-personal-account requirement; check the actual account type and creation date. Official references:
- https://support.google.com/googleplay/android-developer/answer/14151465
- https://support.google.com/googleplay/android-developer/answer/9859751

### Store policy checks specific to Tanzeem
- Apple requires apps that support account creation to let users initiate account deletion in the app.
- Apple requires a privacy policy link in metadata and an accessible policy in the app.
- Apple requires a working demo account and complete review instructions for login-based apps.
- The business subscription/direct payment model must be described clearly and checked against current storefront/platform rules. Do not assume that calling the app "business software" automatically exempts every purchase from in-app purchase requirements.
- Google Play requires accurate Data safety disclosures, privacy policy, app access instructions and policy-compliant account/data deletion behavior.

## 22. Test execution record template

For each test record:
- Test ID:
- Build/version/commit:
- Environment:
- Device/model/OS:
- Account role/business:
- Preconditions/test data:
- Steps performed:
- Expected result:
- Actual result:
- Pass / Fail / Blocked / Not run:
- Defect ID and severity:
- Screenshot/video/log reference:
- Tester/date:
- Retest build/result:

## 23. Go-live sign-off

- [ ] All P0 tests passed.
- [ ] All P1 tests passed or formally accepted with documented mitigation.
- [ ] No unresolved critical/high defects.
- [ ] Samsung physical-device core journey passed.
- [ ] iPhone physical-device core journey passed.
- [ ] Multi-business tenant-isolation tests passed.
- [ ] Booking/payment concurrency tests passed.
- [ ] Production configuration has no localhost/development endpoints.
- [ ] Privacy, terms, account deletion and store disclosures completed.
- [ ] Apple review demo account and instructions tested.
- [ ] Google Play testing-track requirement confirmed and started if applicable.
- [ ] Backup/restore and rollback rehearsed.
- [ ] Monitoring and support contact are ready.
- [ ] Miled pilot website accepted, if included in first release.
- [ ] Owner gives final release approval.

**Do not mark the product “ready” based solely on a successful build.** A build proves that the code compiles; it does not prove tenant isolation, correct payments, concurrency safety, device compatibility, store compliance or production resilience.

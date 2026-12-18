# Per-business staff limits

## Rule

- `businesses.max_staff` stores the maximum number of **additional active employees** for that business.
- The owner is excluded from the allowance.
- Only active `staff` records with `is_owner = FALSE` count.
- Deactivated employees do not consume an active seat.
- Reactivating a deactivated employee requires an available seat.
- Both owner-facing and platform-admin staff creation APIs enforce the limit server-side.

## Database migration

Run `database/migrations/2026_12_18_add_business_staff_limit.sql` once against the Tanzeem database before using the updated APIs. Existing businesses receive a default allowance of five additional employees.

## Admin dashboard

The business creation form accepts a custom staff allowance. The business list displays active staff / allowed staff. The business editor can change the allowance, but the API refuses a new limit below the current active staff count.

## Concurrency

Staff creation and reactivation lock the business row with `SELECT ... FOR UPDATE` inside a transaction before counting active staff and making the change. This serializes seat allocation for a given business and prevents simultaneous requests from exceeding the allowance.

## Important

This is an employee-seat limit only. It is separate from subscription status and payment records. Do not treat an active business or a staff allowance as proof that a subscription has been paid.

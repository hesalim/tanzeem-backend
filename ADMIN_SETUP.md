# Tanzeem platform admin setup

The admin dashboard is separate from business-owner and staff accounts.

## 1. Bootstrap the platform administrator

1. Create the administrator's user account using the existing signup flow.
2. Run `database/admin-bootstrap.sql` after replacing `YOUR_ADMIN_EMAIL`.
3. Configure these backend environment variables:

```env
TANZEEM_ADMIN_EMAIL=your-admin-email@example.com
JWT_SECRET=your-existing-long-random-secret
```

The configured email must match the database account that has role `SUPER_ADMIN` and no business association.

## 2. Admin access

- Admin login: `/admin/login`
- Admin dashboard: `/admin`

The admin session is stored in an HTTP-only, SameSite=Strict cookie. The browser cannot read the session token through JavaScript. Admin APIs verify the signed session and re-check the administrator's active database record and role on every request.

## 3. Business and staff management

The dashboard can:
- List businesses and their owners.
- Create a business together with its owner login and owner staff record.
- Edit business details and activate/deactivate a business.
- View staff belonging to a selected business.
- Add staff members, optionally creating a staff login at the same time.
- Edit and activate/deactivate staff members.

Deactivating a business is enforced by the shared `requireActiveUser` check, so existing owner/staff API tokens cannot continue using the business APIs.

## 4. Important

This admin dashboard currently manages business records and staff access. Subscription billing, subscription history, and automatic renewal records are a separate next implementation phase; do not treat business activation as proof of payment.


## 5. Per-business staff allowance

Run `database/migrations/2026_12_18_add_business_staff_limit.sql` once before using the updated admin dashboard.

- Each business has its own `max_staff` allowance.
- The owner is excluded.
- Only active, non-owner staff records count.
- Existing businesses receive a default allowance of five additional employees.
- When creating a business, set the allowance in the admin form.
- The business list shows active employees / allowed employees.
- Use Edit on a business to change its allowance.
- The backend enforces the allowance for both owner-created and platform-admin-created staff.
- Deactivated employees do not use a seat; reactivation is blocked when the business has no free seat.

The allowance is a per-business operational limit. It is not yet connected to subscription plans or payment status.

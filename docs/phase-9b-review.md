# Phase 9b review: pricing config, cancellations, reversals, earnings

## Built
- Legacy refund key: `payment_refunds.stripe_key`. Rows from before 9a keep `refund:<payment intent>`. New rows use `refund:<row id>`. This lives in the 9a migration because only that migration can still tell the old rows apart.
- Migration `20261208120000_pricing_cancellations.sql` adds:
  - the 9b config, `hold_amount_tiers`, and protection availability and pricing
  - booking snapshots (`item_value_cents`, `protection_terms`, `tax_lines`) and `booking_tax_refund_cents`
  - `booking_cancellations` with cancel quote and cancel paid
  - the owner fee and limit, and `release_cancel_review`
  - `transfer_reversals`
  - the earnings functions
- Code: quote engine (minimum fee, liability, protection), the cancel, earnings and dashboard-link routes, reversals in the payouts cron, the cancel dialog, `/owner/earnings`, and the server note on the dashboard earnings tile.

## Tests to run
- DB: `refund-legacy-keys`, `pricing-config`, `protection-offer`, `tax-refunds`, `cancellation`, `owner-cancel`, `transfer-reversals`, `earnings`
- Routes: quote, `bookings/[id]/cancel` (owner route tested here too), `owner/earnings` (dashboard link tested here too), `cron/payouts`, `cron/handoffs`
- E2e (not run, needs a build): `booking-cancel`, `owner-earnings`, `renter-dashboard`
- `listing-wizard` failed once and passed on rerun, so it looks flaky.

## Decisions for you
1. I edited the committed 9a migration. If 9a is already applied to a shared database, you need a one-off backfill.
2. The database doesn't block protection on new bookings; the quote engine does.
3. No-show refund rows don't record their tax, so the tax cap only counts cancellation refunds.
4. The mock's minimum service fee is 0 so existing e2e amounts stay the same.

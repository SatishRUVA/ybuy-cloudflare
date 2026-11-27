# Phase 4b review: Stripe Checkout payments

Status: **done**. Typecheck, lint, class check pass. Setup and Stripe CLI guide: [payments-setup.md](./payments-setup.md).

## Built
- **DB** `20261128120000_payments.sql`: hold 35 min, `checkout_session_minutes` 30 (check: hold ≥ session + 2), email quota 100/day, 3,000/month. Tables `payment_customers`, `booking_payments` (amount, owner/platform share, transfer status), `checkout_sessions` (one open per booking), `payment_refunds`, `stripe_events`, `notification_emails`. Service-role functions: `checkout_context`, `record_checkout_session` (amount must equal snapshot), `apply_stripe_event` (event id + effect in one transaction), `payment_session_completed/closed`, `record_refund_result`, `payment_reconcile_candidates`, `claim_notification_emails`. Renter reads `get_booking_payment_status`. pg_cron + pg_net run reconciliation every 5 min (`_extension_` migration, URL and secret in Vault).
- **API**: `POST /api/bookings/:id/checkout` (reuses open session, idempotency key `checkout:<booking>:<attempt>:<expires>`, `setup_future_usage=off_session`, `transfer_group=booking_<id>`), `GET /api/bookings/:id`, `POST /api/bookings/:id/cancel` (expires the session), `POST /api/stripe/webhook`, `POST /api/cron/reconcile-payments`.
- **UI**: review → Checkout redirect; `/bookings/:id/success` polls until confirmed; `/bookings/:id/cancelled` (return to payment / change booking).
- **Email**: Resend, idempotent, quota-limited queue. **Script**: `pnpm db:concurrency --yes`.

## Charge model
Renters pay the platform, and `booking_payments.owner_share_cents` (rental − discount + delivery + installation) waits as `awaiting_connect`. In Phase 9 a Connect transfer (`transfers.create` with `source_transaction` and the booking's `transfer_group`) pays out that share once the owner is onboarded and the rental is done; fee, protection and tax stay on the platform.

## Tests to run
`supabase/tests/payments.test.ts`, `supabase/tests/bookings.test.ts`, `supabase/tests/listing-detail.test.ts`, `src/lib/payments/checkout.test.ts`, `src/app/api/stripe/webhook/route.test.ts`, `e2e/booking.spec.ts` (needs `pnpm build:e2e`).

## Decisions (made 2026-11-26)
1. **Cards only**, including Apple Pay and Google Pay. Set by a card-only Payment Method Configuration (`STRIPE_PAYMENT_METHOD_CONFIG`). The server also expires any session that offers non-card methods. Async-payment events are still handled defensively.
2. **No owner email for late-payment refunds.** It goes to the renter only, as already implemented.
3. **Sender:** a verified Resend domain, `bookings@mail.<domain>`. Use `onboarding@resend.dev` (your own address only) until then. Setup steps are in payments-setup.md.
4. **Tax and protection legal reviews** happen before launch (api-gaps `tax-review`, `legal-protection`).

## Still to do (you)
Create the card-only `pmc_` in test and live mode, buy and verify the domain, set the env vars, the webhook endpoint and the Vault secrets.

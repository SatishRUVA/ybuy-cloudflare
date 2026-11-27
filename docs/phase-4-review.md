# Phase 4 review: booking and payment

Phase 4 covers the path from dates to a paid, confirmed booking. Details: [phase-4a-review.md](./phase-4a-review.md), [phase-4b-review.md](./phase-4b-review.md).

## Flow
Listing → `/book/:id/review` (server quote with extras) → `POST /api/bookings` (`create_booking` under a row lock, 35-min hold) → `POST /api/bookings/:id/checkout` (Stripe Checkout from the snapshot, 30-min session) → Stripe → webhook confirms → success page. Cancel, expiry and missed webhooks are handled by the cancel route, `checkout.session.expired` and reconciliation. A payment that lands after the hold is refunded automatically.

## Guarantees
- Prices, fees, tax, hold and availability come from the server. The client never sends amounts. Checkout line items add up to `total_cents`, and the DB rejects any other amount.
- No overbooking. PGlite tests cover it, and `pnpm db:concurrency` (real Postgres, separate connections) passed 12→3 and 20→1 against `supabase/postgres:17.6` locally.
- Webhooks are idempotent and order-independent. A confirmed booking is never released.
- The service-role key and Stripe secrets stay on the server.

## Files changed in 4b
Migrations `20261128120000_payments.sql`, `20261128120100_extension_payments_reconcile_cron.sql`. `src/lib/payments/*`, `src/lib/notifications/email.ts`, `src/lib/env.server.ts`, `src/lib/queries/use-booking.ts`, `keys.ts`, `src/components/booking/review-view.tsx`, `payment-status.tsx`, new API routes and pages, `e2e/mock-supabase/server.mjs` (Stripe mock), `playwright.config.ts`, `scripts/db/booking-concurrency.mjs`, docs. Test updates for the 35-min hold: `bookings.test.ts`, `listing-detail.test.ts`.

## Decisions
- Card payments only (`card`; Apple Pay and Google Pay allowed). Enforced via `STRIPE_PAYMENT_METHOD_CONFIG` plus a fail-closed check in `checkout.ts`.
- Late-payment refunds email the renter only. No owner email.
- `EMAIL_FROM` is set once the domain is verified in Resend. Steps are in [payments-setup.md](./payments-setup.md).

## Open before launch
1. Tax review and protection legal review (api-gaps). Decided: these happen before launch.
2. Owner UI for delivery windows (Phase 6), security hold on the saved card (Phase 8), Connect payouts (Phase 9).
3. For each environment: a card-only `STRIPE_PAYMENT_METHOD_CONFIG`, a verified Resend domain, the webhook endpoint, the Vault secrets and `CRON_SECRET`.
4. Owners must finish Connect before publishing. That is enforced from Phase 9.

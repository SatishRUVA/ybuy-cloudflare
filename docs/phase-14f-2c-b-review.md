# Phase 14f-2c-b review

- Built the extension Checkout helper and renter-only checkout API; metadata is attached to both the Session and PaymentIntent. The extension row is recorded only after Stripe creates a valid card Checkout Session.
- Routed paid extension Checkout webhooks to `apply_extension_payment`; refund and email side effects use the shared handler. Payout reconciliation backfills missing extension charge IDs and fees.
- Extension UI supports instant payment, owner-approved payment, the hold deadline, and webhook-confirming return state. Added a signed mock Checkout flow for paid instant extensions.
- No migration changes. Confirmation remains webhook-authoritative; payment amounts and deadlines come from server/database data.
- UI checks: button loading/error states retain width; dialogs and actions remain keyboard-operable; pending and confirming states are announced through existing banners/status text.
- Tests: extension checkout/API and webhook unit tests; payout reconciliation and extension route tests; `e2e/handoff.spec.ts`.
- Validation: `pnpm build:e2e`, `pnpm q:e2e:file handoff.spec.ts`, `pnpm q:types`, and `pnpm q:lint` passed. Full `pnpm q:unit` completed with 4 unrelated 5-second timeouts (`control-views`, `support-views`, `data-table`, `date-range-picker`); those four files passed when isolated.
- Open questions: none.

## Audit fixes (Dec 12, 2026)

- **Retrying payment was impossible.** The Stripe idempotency key was the same for every attempt while the session
  expiry changed, so a second "Pay" (after closing the page, or after it expired) would be rejected by Stripe. Now an
  open, unpaid Checkout is reused (`pending_booking_extension` returns it to the renter), a paid one reports
  "Your payment is being confirmed", and a new attempt gets its own key (`extension:<id>:<expiresAt>`).
- **No service-role read in a user request.** `GET /api/bookings/:id/extension` no longer queries
  `booking_extensions` with the admin client; `pending_booking_extension` returns `approved` itself
  (edited in `20270108150300_rental_extensions.sql`, which has never been applied to a hosted database).
- Checked: an expired or failed extension Checkout reaches `payment_session_closed`, which ignores bookings that are
  not awaiting their first payment, so it cannot touch the original booking.
- Validation (clean Linux run): full unit suite 1324/1324 (no timeouts), `q:types`, `q:lint`, `build:e2e`,
  `e2e/handoff.spec.ts` + `e2e/safety.spec.ts` 7 passed.

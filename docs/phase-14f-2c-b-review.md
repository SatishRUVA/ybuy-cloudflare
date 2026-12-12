# Phase 14f-2c-b review

- Built the extension Checkout helper and renter-only checkout API; metadata is attached to both the Session and PaymentIntent. The extension row is recorded only after Stripe creates a valid card Checkout Session.
- Routed paid extension Checkout webhooks to `apply_extension_payment`; refund and email side effects use the shared handler. Payout reconciliation backfills missing extension charge IDs and fees.
- Extension UI supports instant payment, owner-approved payment, the hold deadline, and webhook-confirming return state. Added a signed mock Checkout flow for paid instant extensions.
- No migration changes. Confirmation remains webhook-authoritative; payment amounts and deadlines come from server/database data.
- UI checks: button loading/error states retain width; dialogs and actions remain keyboard-operable; pending and confirming states are announced through existing banners/status text.
- Tests: extension checkout/API and webhook unit tests; payout reconciliation and extension route tests; `e2e/handoff.spec.ts`.
- Validation: `pnpm build:e2e`, `pnpm q:e2e:file handoff.spec.ts`, `pnpm q:types`, and `pnpm q:lint` passed. Full `pnpm q:unit` completed with 4 unrelated 5-second timeouts (`control-views`, `support-views`, `data-table`, `date-range-picker`); those four files passed when isolated.
- Open questions: none.

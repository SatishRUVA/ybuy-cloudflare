# Phase 13g review — money

## Built
- `supabase/migrations/20261231000100_money_rpc.sql`: portal-safe `staff_transactions`, `staff_payouts_portal`, `staff_refunds_portal`, `staff_notifications`, `staff_refund_request` and `staff_refund_mark`. Every RPC calls `staff_assert()`, audits refusal/success and returns camelCase JSON with masked provider identifiers.
- Refund requests wrap `staff_authorize_refund`; over-limit requests create approval requests. `staff_refund_mark` requires a real provider ID and never invents a Stripe result. Payout retry only schedules another attempt.
- `src/components/portal/money-views.tsx`: transactions, payouts, refunds and notifications with reason-code dialogs and audited actions. No Stripe call or service-role key reaches the browser.

## Test files
- `pnpm q:unit:file supabase/tests/money-rpc.test.ts` — 4 passed.
- `pnpm q:unit:file src/components/portal/money-views.test.tsx` — 4 passed.
- `pnpm q:unit:file supabase/tests/admin-money.test.ts` — 7 passed (legacy contracts preserved).

## Decisions
The portal payout/refund reads use `_portal` names because the older `staff_payouts`/`staff_refunds` four-argument overloads with defaults make a one-argument named RPC ambiguous. The legacy migration and its tests stay untouched.

## Open questions
- The app worker still needs to consume approval/idempotency keys and call Stripe server-side; the portal only requests and records results.

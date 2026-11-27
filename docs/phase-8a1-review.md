# Phase 8a part 1 review: handoff, holds, windows (server)

Status: built. Typecheck and lint pass. The new DB, unit and route tests pass, and so do the DB and route tests for functions this change touched (bookings, payments, auctions, dashboards, listing-wizard, booking route, auction service). No UI.

## Built
- Migrations `20261204120000_booking_states_enum`, `20261204120100_handoff`, `_extension_handoff_cron` (Vault `app_base_url`, `handoff_pin_key`).
- `src/lib/payments/holds.ts`, `src/lib/handoff/*`, `src/lib/cron/auth.ts`; webhook handles `payment_intent.*`; refunds pass `amount`.
- Routes: `cron/holds`, `cron/handoffs`, `bookings/[id]/handoff[/action]`, `bookings/[id]/legs/[leg]/[action]`, `bookings/[id]/hold`, `listings/[id]/pickup-slots`, `owner/listings/[id]/pickup-hours`.
- Concurrency script: `--only pins` (not run).

## Decisions
- No-show refunds are computed in SQL, so there's no `no-show-refund.ts`.
- Listings without pickup hours book without windows, then get `needs_windows`.
- Any no-show releases the hold. A missed leg doesn't stop the booking going overdue.
- `record_early_return` runs on its own when the return happens early (not a client RPC).

## Open
- Owner dashboard lists and badges still filter `confirmed` only.
- A missed pickup that nobody reschedules stays `ready`.

## Test files to run
`supabase/tests/{handoff,holds,pickup-windows,no-show-refunds,early-return,window-backfill}.test.ts`, `src/lib/payments/holds.test.ts`, `src/app/api/cron/{holds,handoffs}/route.test.ts`, `src/app/api/bookings/[id]/legs/routes.test.ts`, `src/app/api/stripe/webhook/route.test.ts`.

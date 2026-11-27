# Phase 6a review: wizard server side + Stripe Connect

Status: **done**. Typecheck and lint pass. No UI (6b).

## Built
- Migration `20261202120000_owner_listings.sql`: config limits, new columns, `owner_payout_accounts`, `listing_auction_drafts`, `listing_review_events`, owner RPCs (save steps, publish, pause, locks, delete, archive; stale check via `updated_at`), 3-hour slot generation, `owner_payouts_changed`, `apply_connect_account_update`, `approve_listing` / `reject_listing` ([api-gaps](./api-gaps.md#listing-review)). Owners write listing tables directly only on drafts.
- `src/lib/payments/connect.ts`, Connect account/link/return/refresh routes, `/api/stripe/connect-webhook`, `payouts_disabled` email.

## Decisions
- The webhook applies flags and pauses/resumes in one DB transaction (not two route calls).
- Approving while payouts are off → `paused`/`payouts_disabled`.
- Past days of blocked ranges are dropped. Enabling bidding turns delivery off unless bookings rely on it.
- Added `listing_set_paused` for owner pauses.

## Open
- `src/lib/api/owner-listings.ts` + Zod and delete/archive routes → 6b/6c.
- `/owner/become` page doesn't exist yet.

## Run
`supabase/tests/listing-wizard.test.ts`, `supabase/tests/connect.test.ts`, `supabase/tests/listings-rls.test.ts`, `supabase/tests/bookings.test.ts`, `src/app/api/owner/connect/routes.test.ts`, `src/app/api/stripe/connect-webhook/route.test.ts`.

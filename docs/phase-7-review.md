# Phase 7 review: renter and owner dashboards

Status: built. Typecheck and lint pass; `dashboards.test.ts` (17) and both new specs pass on desktop.

## What was built
- Migration `20261203120000_dashboards.sql`: read-only `SECURITY DEFINER` functions that filter on `auth.uid()` (`dashboard_renter_bookings/bids/saved/counts`, `get_renter_booking_detail`, `dashboard_owner_summary/listings/bookings/auctions`, `dashboard_badges`). Anonymous callers are refused.
- `/activity` tabs Upcoming, Active, Past, Saved, Bids; `/owner` summary plus My listings, Bookings, My auctions. Tabs are links read on the server, 10 per page.
- `/bookings/[id]`: price breakdown, hold note, handoff. The exact address comes back only when the booking is confirmed and paid.
- Mode switch badges via `GET /api/me/badges`. Removed `dashboard-placeholder.tsx`.

## Test files to run
- `supabase/tests/dashboards.test.ts`
- `e2e/renter-dashboard.spec.ts`, `e2e/owner-dashboard.spec.ts` (needs `pnpm build:e2e` first; `next start` serves the build)
- Then `pnpm check` and `pnpm check:e2e` once. Mobile 390 was not run.

## Decisions for you
1. "Active" = confirmed and out today; days use the database date (UTC), not the user's zone.
2. Badges: Renting = confirmed rentals not started yet; Owning = confirmed bookings starting in the next 7 days.
3. Pending earnings = paid owner shares not yet transferred.
4. "Need to cancel? Contact support." is plain text. There is no support page or email yet.
5. Auction bookings hide Cancel, as the payment page already does.
6. Owner "Bookings" hides unpaid auction bookings (existing RLS rule) and expired/draft rows.
7. Dashboard e2e uses mock stand-ins; real scoping is only covered by the PGlite test.
8. One pagination test failed once on a race, then passed after waiting for the URL. Treated as flaky.

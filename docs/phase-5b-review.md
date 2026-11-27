# Phase 5b review: live bidding UI (screen 06)

Status: **done**. Auction DB tests 35/35, auction unit tests (view 10, service 11), and Playwright `auction.spec.ts` 7/7 plus `home.spec.ts` 9/9 (desktop) pass. Typecheck, lint and the class check pass. Playwright ran against `next dev` and the mock, not a build.

## Built
- **0. Payment start extends once** (`20261201120000_auction_payment_start_once.sql`): the first `auction_start_payment` sets the deadline. Retries reuse it, and a session that would run past it gets `hold_ending`. Tested.
- **DB** (`20261201120100_auction_live.sql`): each bid touches its auction row; `listing_auctions(uuid[])` returns card and page summaries; `viewer.offer.rank` tells the winner from the next bidder. `_extension_auction_realtime.sql` adds `auctions` to `supabase_realtime`.
- **API**: `GET /api/auctions/live?listings=…` (anon, cached 10 s) and `POST /api/auctions/:id/quote` (the winner's price with extras).
- **Page** `/listings/[id]/bid`: live state through Realtime (refetch on every change and on reconnect, polling while disconnected). Countdown uses server time and the offset from the fastest round trip. Bid form with a confirm step; it shows only server errors, including the `too_low` minimum. Covers all 13 states and the extension notice. Pay dialog: extras → existing pay route → Checkout. Announcements go to a polite live region only at milestones and status changes.
- **Cards**: homepage and search show the live bid and time left, and link to the bid page.

## Decisions for you
1. Cards poll every 30 s instead of using Realtime. One cached RPC per window is cheaper than a socket per visitor on the free plan (200 concurrent connections).
2. Auctions are pickup-only: the UI says so on cards, the bid page and the pay dialog, and the server rejects delivery with `pickup_only`.
3. Every pay request with no session yet applies exactly the extras chosen now (none included), so extras left over from a failed Stripe attempt are replaced.

## Run
`supabase/tests/auctions.test.ts`, `src/lib/auctions/view.test.ts`, `src/lib/auctions/service.test.ts`, `e2e/auction.spec.ts`, `e2e/home.spec.ts`.

## Notes
`home.spec` "hero search" was flaky on first dev compile and passed on rerun.

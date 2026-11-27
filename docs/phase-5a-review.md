# Phase 5a review: auctions and bidding (server)

Status: **done (server only, no UI)**. Auction tests 26/26, service and checkout tests, and the Phase 4 bookings/payments tests pass. Typecheck and lint pass.

## Built
- **DB** `20261129120000_auctions.sql`: `auctions`, `bids`, `auction_offers`, `auction_events` (audit log), view `auction_bids_public` ("Bidder n"). Config flags are in `platform_config.auction_*`: 3 bids, $1 increment, floor 30% and cap 130% (both off), 2-min extension window, +2 min per bid, 10-min cap, 60-min payment window, offer to the next bidder on.
- `place_bid` runs under a row lock and uses `now()`. Error codes: `not_eligible`, `auction_not_found`, `not_started`, `ended`, `own_auction`, `max_bids`, `below_floor`, `above_cap`, `too_low` (with `minBidCents`).
- `close_due_auctions` and `process_auction_offers` run every minute via pg_cron (`_extension_` migration). `get_auction_state` also closes auctions lazily when it reads them. When an offer booking is paid, a trigger marks the auction sold.
- `listing_units_available` now counts auction reservations.
- **API**: `GET /api/auctions/:id`, `POST /api/auctions/:id/bids`, `POST /api/auctions/:id/pay`. The pay route adds `sessionUntilHold` to `startCheckout`, so the session ends 2 min before the hold does.
- `scripts/db/booking-concurrency.mjs`: new simultaneous-bids test. Run it with `pnpm db:concurrency -- --yes --only bids`. Not run yet.
- Fixed the `q:unit:file` script: vitest 4 needs `--silent=true`.

## Tests to run
`supabase/tests/auctions.test.ts`, `src/lib/auctions/service.test.ts`, `src/lib/payments/checkout.test.ts`, `supabase/tests/bookings.test.ts`, `supabase/tests/payments.test.ts`.

## Decisions for you
1. A winning bid gets no multi-day discount, because the bid is the daily rate.
2. Extras can change only before a Checkout Session exists. After that, `extras_locked`.
3. Stripe sessions last at least 30 min. If the winner first clicks Pay more than about 28 min into the hour, they get `hold_ending`. The same rule means no offer is made when less than 32 min remain before the pickup cutoff.
4. Auctions hold their stock from creation. Normal bookings can't take those units.
5. Owners can see bidders only as labels. Should owners see who the winner is before payment?

## Open
Auction UI (design 06), an owner route for `create_auction`, and the real-Postgres bids run.

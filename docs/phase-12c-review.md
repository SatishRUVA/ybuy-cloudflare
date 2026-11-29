# Phase 12c review: live screen, bidding, renter side

## Built
- Small fix: title and description are edited only on Photos (title now required there); Details keeps category and value and saves the carried text.
- Publish goes to `/owner/listings/[id]/live?new=1`: confetti (skipped with reduced motion, not replayed on reload), Live / In review badge, What's next (open dates for bids, set up payouts, view listing, list another item).
- `/owner/listings/[id]/bidding` + `POST /api/owner/listings/[id]/bidding` on `listing_save_bidding`: quick picks, dates, units, lowest-bid slider, facts, renter preview, "How bidding works", earliest-date note; disabled with a reason when the window is too short. Limits come from `get_app_config.listing.bidding`.
- Renter: listing page shows "Available from", an "Open for bids" card (dates, highest bid, closes time, Book now, pickup only), closed listings as unavailable. Bid form has Book now.
- Dashboard: closed status, one-tap Reopen (`POST .../reopen`), payout banner when earnings are held.
- Migration `20261220120000_listing_live_renter`: `auction_state_json` (floor, cap, $1 step), `get_listing_detail` (closed + window, security definer, so RLS on `listings` is unchanged), owner summary `closed`, `paymentMinutes` in config.

## Tests
`src/lib/listing/bidding.test.ts` (new), `src/lib/api/owner-listings.test.ts`, `supabase/tests/listing-rules-v2.test.ts`. `listing-detail`, `hardening` and the listing page test still pass. `q:types` and `q:lint` pass.

## Decisions
- An open auction is read-only: `listing_lock_facts` locks it, so the screen shows it and offers no change or stop.
- Closed listings are exposed through `get_listing_detail` only; paused stay hidden.

## Open
- Search cards don't show "Available from" yet (search RPC has no `opens_on`).
- e2e specs and mock server: 12d.

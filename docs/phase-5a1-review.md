# Phase 5a.1 review: auction payment window

Status: **done**. Auctions 31/31, auction service, checkout, payments and bookings tests (84 total) pass. Typecheck and lint pass.

## Built
- **DB** `20261130120000_auction_payment_window.sql`
  - New config: `auction_pickup_margin_minutes` (15), `auction_min_offer_minutes` (10), `auction_min_end_before_cutoff_minutes` (90). A check makes sure the 90 leaves room for extension, the minimum offer, checkout and the margin. Dropped the "payment ≥ session + 2" check.
  - Each offer lasts 60 min. It is capped at cutoff − margin − (session + 4 min), so starting at the last moment still leaves a full session. If less than 10 min are left, the auction ends unsold.
  - `auction_start_payment` (service role) sets `payment_started_at` and extends the offer and the booking hold to the session end + 2 min. It never goes past cutoff − margin, and it does nothing if a session is already open. It is audited as `payment_started`. Errors: `no_offer`, `offer_expired`, `hold_ending`, `invalid_request`.
  - Owners can't read unpaid auction bookings (new `booking_visible_to_owner` in the bookings RLS policy). `get_auction_state.winner` gives owners "Bidder n" and adds first name + last initial once paid.
  - `create_auction` enforces the 90-min gap. `checkout_context` returns `auctionId`. `get_booking_payment_status` returns `auction.finishPaymentBy`.
- **Server** `startCheckout` calls `auction_start_payment` for auction bookings, so both pay routes behave the same. Removed `sessionUntilHold`.
- **UI** `payment-status.tsx` shows "Finish payment by <time>" for auction bookings once payment has started, and hides "Change booking" for auctions.
- `api-gaps.md`: Phase 6 wizard note.

## Decisions
1. The grace after the session ends is 2 min (fixed, as in Phase 4), so a last-second payment still confirms.
2. If Stripe fails after the extension, a retry can extend again. It is still capped at cutoff − margin.

## Open
Auction UI (design 06) should use `viewer.offer.finishPaymentBy`. The real-Postgres concurrency run is still pending.

# Phase 10a review: reviews, ratings, Popular, wishlist, item requests

## Built
- Migration `20261211120000_reviews_requests.sql`: `reviews` (per role), `rating_stats`, `submit_review`, `get_booking_review`, `list_reviews`, `public_profile`, `reveal_due_reviews` (cron), `listing_popularity`, `search_listings` (adds rating columns and `popular` sort), `saved_listing_cards`, `item_requests` + replies with create/list/reply/close/expire functions, `list_notifications` now carries `href`. All limits are `platform_config` columns (review window 14 days, popular weights, request radius/expiry/caps).
- Reviews stay hidden until both sides submit or the window closes; the handoffs cron reveals the rest and expires requests.
- UI: review panel on completed bookings (both views), Reviews tab and owner rating on listings, `/users/[id]`, `/wishlist`, `/requests` (Near you / My requests), card ratings, "Most popular" sort, Request-an-item button on empty search.

## Tests
- DB: `supabase/tests/reviews-requests.test.ts`. Unit: `src/app/api/requests/routes.test.ts`.

## Decisions
1. A renter's review rates the owner and the listing; an owner's review rates the renter. Ratings kept per role.
2. Popular = 3×bookings (90 days) + 1×saves + 2×rating·ln(1+count), weights in config.
3. Nearby requests use the viewer's profile ZIP centroid. Phone numbers in requests and replies are redacted.
4. Request replies notify in-app only (no email).

## Open
- No e2e added; run the full suite yourself.

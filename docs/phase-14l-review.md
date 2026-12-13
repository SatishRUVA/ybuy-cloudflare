# Phase 14l review

- Map preview passed at `7772ba5` and on the feature branch. Its test now waits for the
  filtered result and map preview. The owner confirmed the earlier timeouts passed on Linux.
- Development, with a saved location, reported a PageTransition opacity hydration mismatch on
  both home and a real listing, not a #418 text diff. Initial transition animation was deferred;
  a development recheck timed out. Mock production hydration with a location cookie passed,
  but home prefetch is disabled there, so #418 remains unverified.
- Enlarged home "See all" links; the phone sweep hit-tests stretched card links and skips
  paragraph and skip links.
- `pnpm build:e2e`, `home.spec.ts` + `search.spec.ts` (96 passed), type-check and lint passed.
  The earlier hero and map timeouts passed on rerun without the unit suite running.
- Full unit suite: 1,349 passed, 1 timed out (`supabase/tests/hardening.test.ts`, email slack);
  173 files passed, 1 failed. It ran concurrently with the earlier E2E run.
- No new motion, dialogs, primary actions, or dependencies; reduced motion was not retested.

Routes attempted at 375px and 1280px:
`/`, `/sign-in`, `/search`, `/safety`, `/requests`, `/payments/due`, `/wishlist`,
`/users/user-1`, `/bookings/booking-1/success`, `/bookings/booking-1/receipt`,
`/bookings/booking-1/messages`, `/owner/listings/listing-1/live`,
`/owner/listings/listing-1/edit`, `/bookings/booking-1/confirm/pickup`,
`/owner/listings/listing-1/bidding`, `/bookings/booking-1/cancelled`,
`/owner/listings/new`, `/owner/earnings`, `/bookings/booking-1`, `/activity`, `/account`,
`/book/listing-1/review`, `/owner/become`, `/bids`, `/onboarding`, `/help`,
`/legal/terms`, `/legal/privacy`, `/notifications`, `/messages`, `/listings/listing-1`,
`/listings/listing-1/bid`.

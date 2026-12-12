# Phase 14i review

- Home order is stable across hydration; signed-out phones visually place listings before the hero.
- Motion, toast timing, success feedback, button states, and flaky-test setup are complete (commit A).
- Touch-target, focus, and overflow sweep passed at 375px and 1280px. The date picker now constrains and scrolls within available viewport space.
- Full unit suite: 1338/1338 on a clean Linux run; Windows full runs time out under load (Session 9).

Route results (each passed at both 375px and 1280px): `/`, `/sign-in`, `/search`, `/safety`, `/requests`, `/payments/due`, `/wishlist`, `/users/user-1`, `/bookings/booking-1/success`, `/bookings/booking-1/receipt`, `/bookings/booking-1/messages`, `/owner/listings/listing-1/live`, `/owner/listings/listing-1/edit`, `/bookings/booking-1/confirm/pickup`, `/owner/listings/listing-1/bidding`, `/bookings/booking-1/cancelled`, `/owner/listings/new`, `/owner/earnings`, `/bookings/booking-1`, `/activity`, `/account`, `/book/listing-1/review`, `/owner/become`, `/bids`, `/onboarding`, `/help`, `/legal/terms`, `/legal/privacy`, `/notifications`, `/messages`, `/listings/listing-1`, `/listings/listing-1/bid`.

Open questions: none.

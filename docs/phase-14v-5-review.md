# Phase 14v-5 review

- Search config migration sets 12 results; the mock and pagination assertions match. Filter selects
  size to content, the search placeholder is shorter, and map pins are displaced on overlap.
- Listing adds the owner profile link, visible reviews and About cards, an Explore link, visible
  quote lines, and moves live bidding beside the booking card. Checkout adds prototype headings,
  a rental card and server-derived cancellation and hold timing. Existing booking, quantity,
  handoff, protection and payment flows remain.
- Captures: `.logs/parity/v5/`, signed-in prototype and app, 375/1280, reduced motion. The mock
  photos and reviews differ from the prototype. Gallery size, thumbnails, tabs, quantity, sticky
  mobile action, handoff controls and footer differ. The app has no pre-submission hold timer,
  saved-card/points selector, pre-booking messages or distance; see [API gaps](./api-gaps.md).
  Checkout still uses its existing window cards and Stripe-hosted payment, not prototype chips
  or Pay button. Full visual parity remains open.
- Checks: `pnpm build:e2e`, listing (11 passed), search (16 passed), `pnpm q:types` and
  `pnpm q:lint` passed. Booking: 8 passed, Google address attribution missing in one test.
  Balance-due: 1 passed, checkout failed because mock `checkoutAttempt` was missing.
  Auction: 8 passed, homepage live-bid card not found. `pnpm lint:classes` found 85 issues;
  three new arbitrary-class findings were subsequently removed (not rerun).
- Pin collision visibility at dense locations is not verified: the focused check was inadvertently
  nested and twice found no tests. If the map cannot fit displaced pins, its fallback can place
  pins outside the viewport. Phone select layout, keyboard access and motion were not checked.
  Full unit suite intentionally skipped.

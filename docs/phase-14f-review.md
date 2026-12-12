# Phase 14f review — in progress

## Built
- Added booking pricing snapshots, stale-quote checks in the booking RPC, and an internal extension-pricing helper; legacy auctions without a reliable snapshot require Support. Only the price-checked booking entry point is callable by the service role.
- Added the configurable minimum charge and an internal zero/waiver/charge classifier. It is not yet connected to extension confirmation, the ledger or payouts.
- Added configurable running-late options, messaging and notifications.

## Tests
- Passed: `pnpm q:unit:file` for `bookings.test.ts`, `auctions.test.ts`, `handoff.test.ts`, `messaging.test.ts`, `user-safety.test.ts` and `rental-extensions.test.ts`.
- Passed: booking-route and focused extension database tests, including stale pricing and $0/49¢/50¢ classification.
- Passed: `pnpm build:e2e` and the focused running-late test in `e2e/handoff.spec.ts` after correcting an ambiguous locator. `e2e/booking.spec.ts` had one Google attribution locator failure; that case passed on retry.
- `pnpm q:types` and `pnpm q:lint` passed after 14f-1 changes; the production E2E build passed before those changes.

## Decisions and open questions
- The snapshot trigger records terms without validating booking amounts; the booking RPC checks quoted pricing terms under lock.
- Extension availability, approval, payments, webhook reconciliation, ledger, payouts and pickup checklist remain unimplemented.
- Zero and sub-minimum extensions must be confirmed server-side; the latter need a platform-funded ledger waiver and the owner's share.
- UI checklist: running-late has a labelled choice, loading and error feedback, and a “What happens” list. Full mobile, keyboard, reduced-motion and contrast checks remain open.

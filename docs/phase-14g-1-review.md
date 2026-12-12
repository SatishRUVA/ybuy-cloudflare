# Phase 14g-1 review

## Built
- Added a renter-only receipt RPC, API and printable booking receipt with stored booking amounts,
  confirmed extensions, balance payments, refunds and card last four.
- Created refunds appear once; pending refunds are separate notes and failed refunds are excluded.
  Waived extensions show "No charge"; captured holds are not labelled uncharged.
- Added the receipt link to the renter's booking and marked `booking-receipt` built.

## Tests
- `pnpm q:unit:file supabase/tests/booking-receipt.test.ts src/lib/receipt/lines.test.ts` passed.
- `pnpm build:e2e` and `pnpm q:e2e:file e2e/receipt.spec.ts` passed.
- `pnpm q:unit` passed (170 files, 1330 tests); `pnpm q:types` and `pnpm q:lint` passed.

## UI checklist
- [x] Receipt amounts are static; no changing count, total or status needs animation.
- [x] One primary action; print button uses the shared minimum 44px target.
- [x] Print action invokes the browser immediately; there is no asynchronous submission.
- [x] No dialogs or new dependencies.
- [ ] Reduced motion and 375px layout not separately tested.

## Follow-ups
- Points on receipts: add when points redemption at checkout exists (booking quote/ledger must record points used).

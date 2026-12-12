# Phase 14g-1 review

## Built
- Added a renter-only receipt RPC, API and printable booking receipt with stored booking amounts,
  confirmed extensions, balance payments, refunds and card last four.
- Created refunds appear once; pending refunds are separate notes and failed refunds are excluded.
  Waived extensions show "No charge"; captured holds are not labelled uncharged.
- Added the receipt link to the renter's booking and marked `booking-receipt` built.
- Added paid late fees and damage charges, itemized by captured hold and card payment.
  Refunds identify their payment; unconfirmed extension payments and refunds are paired.
- The database calculates total paid, including captured hold funds but excluding authorized
  holds and unpaid charges. Pending refunds remain notes; created refunds reduce the total.
- Card brand is shown when available. Unconfirmed extension payments use the actual refunded
  payment amount, including when it differs from the original quote.

## Tests
- `pnpm q:unit:file supabase/tests/booking-receipt.test.ts src/lib/receipt/lines.test.ts` passed.
- `pnpm build:e2e` and `pnpm q:e2e:file e2e/receipt.spec.ts` passed.
- `pnpm q:unit` passed (170 files, 1330 tests); `pnpm q:types` and `pnpm q:lint` passed.
- Receipt follow-up: `pnpm q:unit:file supabase/tests/booking-receipt.test.ts`,
  `pnpm q:unit:file src/lib/receipt/lines.test.ts`, and `pnpm build:e2e` /
  `pnpm q:e2e:file e2e/receipt.spec.ts` passed; `pnpm q:types` and `pnpm q:lint` passed.
- Follow-up `pnpm q:unit`: 1330 passed, 3 failed in unrelated onboarding phone verification
  (`window.matchMedia` missing / focus) and portal support (timeout).

## UI checklist
- [x] Receipt amounts are static; no changing count, total or status needs animation.
- [x] One primary action; print button uses the shared minimum 44px target.
- [x] Print action invokes the browser immediately; there is no asynchronous submission.
- [x] No dialogs or new dependencies.
- [x] Receipt checked at 375px with reduced motion, including horizontal overflow and print.

## Follow-ups
- Points on receipts: add when points redemption at checkout exists (booking quote/ledger must record points used).

# Rules audit phase review

## Built

- Added the line-by-line checklist and focused findings in `rules-audit.md`.
- Updated rental-day documentation for the early-return proration, corrected the auction payment
  deadline rule, and clarified auction tie ordering.
- No application or test code changed.

## Validation

- `pnpm q:types` — passed.
- `pnpm q:lint` — passed.
- `pnpm q:unit:file supabase/tests/listing-wizard.test.ts` — 26 passed, 1 stale discount-cap
  assertion failed.
- `scripts/db/booking-concurrency.mjs` — booking and bid contention passed; PIN case could not run
  without local `handoff_pin_key`.

## Decisions and open questions

- Current config is used when the server creates a booking; the final total is displayed before
  payment. No explicit in-app re-acceptance is required.
- A P0 balance Checkout duplicate-charge path was found. Code and test changes are paused pending
  direction.
- Cancellation refunds, no-show outcomes, claim deadlines/capture, and weekend returns remain
  policy questions.

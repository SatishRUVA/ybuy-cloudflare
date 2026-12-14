# Phase 14f-1 review

## Built
- Restricted legacy booking entry points; the service role can call only the pricing-checked overload. Updated dependent callers and historical test fixtures.
- Included the pricing snapshot, extension amount classifier and running-late work already in progress.

## Tests
- Passed: `supabase/tests/rental-extensions.test.ts`, `bookings.test.ts`, `auctions.test.ts`, `handoff.test.ts`, `messaging.test.ts`, `user-safety.test.ts`, and `src/app/api/bookings/route.test.ts`.
- Passed: dependent `payments.test.ts`, `connect.test.ts`, `protection-offer.test.ts`, `config-engine.test.ts`, `listing-rules-v2.test.ts`, `refund-legacy-keys.test.ts` and `money-rpc.test.ts`; `pnpm q:types`; `pnpm q:lint`.
- Earlier: the running-late E2E passed; a booking Google attribution locator passed on retry.

## Decisions and open questions
- Internal security-definer callers retain owner access; external roles cannot call the old overload or its internal aliases.
- The classifier is not connected to extension confirmation, payments, ledger or payouts. Those and the pickup checklist remain for 14f-2 and 14f-3.
- Mobile, keyboard, reduced-motion and contrast checks remain open for the running-late UI.

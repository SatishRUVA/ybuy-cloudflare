# Phase 14f-2 review - in progress

## Built
- Added a private database helper that locks the listing and booking and checks the renter, booking state, dates, listing window, blocked days and existing booking/auction availability.
- Recorded the return-window decision in the listing rules.

## Tests
- `pnpm q:unit:file supabase/tests/rental-extensions.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Remaining
- Pending extensions must count toward stock and return-window availability before the helper can be used.
- Return-window reservation and release, owner approval, quote and dialog, payment and webhook handling, ledger, payouts and E2E are not implemented.
- Preserve the original return window until confirmation; release the new reservation on decline, expiry or payment failure.
- No extension flow is exposed. Keep the API gap planned.

# Phase 14f-2b review

## Built
- Added snapshot-priced quotes, return-window selection, extension requests, owner decisions and notifications.
- Zero and waived instant extensions confirm server-side; request-mode holds use `booking_request_hours`. Waived amounts and owner share are recorded and reconciled.
- Added the 14f-2a patched-function regression checks and copied the two booking-mode migrations verbatim.

## Tests
- `pnpm q:unit:file supabase/tests/rental-extensions.test.ts`
- `pnpm q:unit:file src/app/api/bookings/[id]/extension/routes.test.ts`
- `pnpm build:e2e`
- `pnpm q:e2e:file e2e/handoff.spec.ts`
- `pnpm q:types` and `pnpm q:lint`

## Decisions and follow-up
- Positive rental deltas use the configured percentage and minimum fee; a zero rental delta has no fee. The original return and listing windows bound approval expiry.
- Card-payment extensions are unavailable until 14f-2c adds verified webhook confirmation, expiry recovery and refunds. The service-only confirmation primitive currently refuses chargeable extensions.
- Merge `feat/booking-mode` after Phase 14; the two copied migrations will be no-ops in that diff.
- The zero-extension E2E locator was corrected after matching two windows; its targeted rerun passed.

## UI and motion checklist
- [x] Quote counts and totals animate on change.
- [x] One primary action; phone targets checked at 375px.
- [x] Loading feedback is shown.
- [x] Shared dialog supports desktop and phone layouts.
- [x] No new UI kit or dependency.
- [x] Reduced motion and keyboard operation checked.

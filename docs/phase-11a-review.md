# Phase 11a review: hardening

## Built
- Migration `20261213120000_hardening_config.sql`: `get_app_config()` + `GET /api/config` (config fixture removed), rate limits on bookings (30/h) and bids (20/min), `email_slack()` so ops and support mail use only quota left after customer emails, `place_bid` closed to anon, `listing_delivery_zip_check` only for published listings.
- Security audit as tests: `supabase/tests/hardening.test.ts` (RLS on every table, client write grants, anon-callable functions, signed-out refusals, service-only functions) and `src/lib/security/client-bundle.test.ts` (no server secrets reachable from a `"use client"` file).
- Performance: homepage is ISR (5 min) with server-rendered default sections.
- Tier-2 cancellation tests for delivery and installation: `supabase/tests/cancellation-tier2-extras.test.ts`.
- Bug fixes found on the way: `formatDateTime` caused hydration mismatches (now `<LocalTime>`), `/bids` was a 404, `/payments/due` link a11y.

## Flaky e2e
Stabilized, root cause of lost client clicks still open: see api-gaps `flaky-click`.

## Decisions
1. Sign-in rate limiting stays with Supabase Auth settings (launch checklist).
2. Shared-JS bundle size not changed (needs your Lighthouse run).
3. `e2e` build sets `NEXT_PUBLIC_DISABLE_HOME_PREFETCH=1`.

## Tests to run
`supabase/tests/hardening.test.ts`, `cancellation-tier2-extras.test.ts`, `src/lib/security/client-bundle.test.ts`; e2e `owner-earnings`, `owner-dashboard`, `owner-wizard`, `renter-dashboard`, `balance-due`, `home` pass here.

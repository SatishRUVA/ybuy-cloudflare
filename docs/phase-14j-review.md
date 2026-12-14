# Phase 14j review

- Existing happy paths cover 14c (`search.spec.ts`), 14d (`safety.spec.ts`), 14e (`messaging.spec.ts`),
  14f (`handoff.spec.ts`), 14g (`receipt.spec.ts`) and 14h (`safety.spec.ts`/`home.spec.ts`).
- Added blocked message, booking and request-reply refusals and owner-approved paid extension with a
  deferred signed Checkout webhook. The return date is verified after reload; automatic refresh did not
  update it in the first run. No migration changed.
- Bug found: booking's database `blocked_pair` error returned HTTP 502; it now returns 403 with the same code.
- A4: signed-out heart/Turnstile passed; distance tests initially failed on portal-scoped options. Fixed those
  locators and the any-distance fixture count; both passed on rerun.
- Reused one extension-test database with per-test transactions and failure savepoints: 37/37 tests retained.
  Date-picker tests use direct clicks. Four portal tests still timed out in the full rerun, so Windows
  Vitest workers are capped at two. No timeout increased.

## Windows baseline

Verbose baseline: 1,337 passed, four timed out (control, marketplace, rewards and date picker).
Slowest files below are sums of reported test durations, excluding unreported short tests and setup:

1. `rental-extensions.test.ts` 138.3s
2. `auctions.test.ts` 136.8s
3. `listings-rls.test.ts` 119.6s
4. `search.test.ts` 103.9s
5. `listing-wizard.test.ts` 95.9s
6. `bookings.test.ts` 86.0s
7. `listing-rules-v2.test.ts` 74.7s
8. `dashboards.test.ts` 72.3s
9. `rls.test.ts` 68.6s
10. `admin-foundation.test.ts` 63.5s

All are under `supabase/tests`. Final: `pnpm q:unit` 1,341 passed; `pnpm q:types`, `pnpm q:lint`,
`pnpm build:e2e`, and targeted `handoff.spec.ts`, `safety.spec.ts`, `search.spec.ts` passed.

## UI checklist

- No UI or motion changes; blocked-booking error is explicit. Investigate the stale automatic extension refresh.

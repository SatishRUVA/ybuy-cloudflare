# Phase 14d review — blocked

## Built so far
- Added a new migration for `user_blocks` and `user_reports`, with RLS, customer RPCs, block checks on bookings, messages and request replies, and server-side discovery filtering.
- Safety reports create `Safety`-tagged tickets in the existing support inbox.

## Validation
- `pnpm q:unit:file supabase/tests/user-safety.test.ts` — last run: 4 passed, 1 failed because the profile fixture was not eligible for `public_profile`. The fixture now sets city, but the correction was not rerun after the repeated failure.
- `pnpm q:types` and `pnpm q:lint` passed.

## Blocker and remaining work
- Stopped after the same profile-fixture failure recurred, per the stop rule. API routes, profile listing/badges, Report/Block dialogs, Account → Blocked people, messaging UX, and e2e coverage are not implemented. The API-gap rows remain Planned.
- No age-verification or Stripe Identity result exists in the current schema; do not display those badges without verified source data.

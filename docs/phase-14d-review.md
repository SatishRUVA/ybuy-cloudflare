# Phase 14d review — blocked

## Built and verified
- The follow-up migration keeps message history readable after blocking, refuses new messages, returns open bookings for the block warning, and limits report details.
- `pnpm q:unit:file supabase/tests/user-safety.test.ts`: 5 passed. The previously failing profile fixture also passed unchanged.
- `pnpm q:unit:file src/lib/safety/schema.test.ts` and `pnpm q:unit:file src/components/account/account-view.test.tsx` passed. The safety action test passed after correcting a report-label locator.
- `pnpm q:types` passed.

## Blocker and remaining work
- The isolated mock-backed browser test timed out twice while the development server compiled: first waiting for sign-in options, then during the post-sign-in navigation. Stopped under the repeated-problem rule; the safety flow and updated messaging spec have not passed end-to-end.
- `pnpm q:lint` failed on unescaped apostrophes in the unfinished safety components and on generated development-server files. The temporary server and generated files were removed after the run. Lint was not rerun.
- API routes, profile, search, block/report dialogs, blocked-people UI, messaging changes, and mock/e2e changes remain uncommitted and require validation. Phase 14d is incomplete; API-gap rows remain Planned.
- No verified age or Stripe Identity result exists; show neither badge.

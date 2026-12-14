# Phase 14f-2a review

## Built
- Added RLS-protected extension holds, configured expiry, and request, confirm, and release RPCs.
- Pending holds reserve stock and pickup or delivery return capacity without double-counting the original booking. Expired holds immediately stop consuming capacity.
- Confirmation moves the return reservation and booking end date; release preserves the original. Confirmation is idempotent and restricted to the service role.

## Verification
- `pnpm q:unit:file supabase/tests/rental-extensions.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and follow-up
- Holds expire at the earliest of the configured duration, original rental end, or proposed return window.
- Confirmation is a server-only primitive, not an authorization to skip payment. Sessions 14f-2b/2c must gate it on approval and zero/waived payment or a verified payment webhook, and handle payment failure or expiry by releasing the hold.
- UI and motion checklist (all N/A: database-only change):
  - [x] Changed counts, totals, and statuses.
  - [x] Primary action and phone targets.
  - [x] Loading feedback.
  - [x] Dialog/sheet motion.
  - [x] UI dependencies and component credits.
  - [x] Reduced motion and animation duration.

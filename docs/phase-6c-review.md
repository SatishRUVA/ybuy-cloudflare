# Phase 6c review: edit rules, manage menu, e2e

Status: **done, e2e not run**. `q:types`, `q:lint` and `lint:classes` pass. No `next build`, so `e2e/owner-wizard.spec.ts` is unverified.

## Built
- Routes: `DELETE /api/owner/listings/[id]` (removes Storage photos; cleanup failure doesn't fail the delete), `POST …/archive`, `POST …/pause {paused}`; service `deleteDraft`, `archiveListing`, `setListingPaused`; messages for `not_published`, `has_upcoming_bookings`, `auction_open`.
- `ListingActions` (under every wizard step): pause/resume, archive, delete draft, each with a confirm step. Archive is disabled with the server's reason when locks say so; refusals show the message.
- Lock banner now names what is frozen (quantity, value, delivery, booked dates, auction).
- Bidding bounds panel shows only when `auction_floor_enabled` / `auction_cap_enabled` are on (`WizardConfig.auctionBounds`, null when off).
- Availability: month calendar (`blocked-calendar.tsx`), day toggle buttons, past/locked days disabled. Small, so no api-gaps entry.
- Mock Supabase: owner wizard tables and RPC stand-ins.

## Test files to run
`src/app/api/owner/listings/[id]/route.test.ts` (use `q:unit:file listings/`), `src/components/owner/blocked-calendar.test.ts`, then `pnpm check:e2e` (`e2e/owner-wizard.spec.ts`).

## Decisions for you
1. Actions sit on the edit page; there is no owner listings list until Phase 7.
2. The e2e doesn't cover Connect onboarding, photo upload or the auction-gap error (mock lacks them; unit and DB tests cover).
3. Calendar blocks single days and merges them into ranges on save.

# Phase 6 review: owner listing wizard + Stripe Connect

Status: 6a, 6b, 6c built. Typecheck and lint pass; e2e written, not yet run.

## Summary
- **6a**: migration `20261202120000_owner_listings.sql` (config limits, RPCs, locks, delete/archive/pause, Connect payout state), Connect routes and webhook.
- **6b**: seven-step wizard, `/owner/become`, step and publish routes, Zod service.
- **6c**: manage menu, delete/archive/pause routes, lock banner, bounds panel, month calendar, `owner-wizard.spec.ts`.

## Test files to run
- `supabase/tests/listing-wizard.test.ts`, `connect.test.ts`, `listings-rls.test.ts`, `bookings.test.ts`
- `src/lib/api/owner-listings.test.ts`, `src/app/api/owner/connect/routes.test.ts`, `src/app/api/stripe/connect-webhook/route.test.ts`
- `src/app/api/owner/listings/[id]/route.test.ts`, `src/components/owner/blocked-calendar.test.ts`
- `pnpm check`, then `pnpm check:e2e` once (first run of the owner spec; expect possible selector fixes).

## Decisions for you
1. Add an owner listings list (Phase 7) so pause/archive aren't only on the edit page.
2. AI title drafting is flag-only; build or drop?
3. Admin review queue stays SQL-only (`api-gaps.md#listing-review`).
4. Photo compression test (`src/lib/photos/compress.test.ts`) and the full Connect e2e were not added; say if you want them.

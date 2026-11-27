# Phase 6b review: wizard UI + /owner/become

Status: **done**. `pnpm q:types` and `pnpm q:lint` pass; new unit test passes. No e2e or `next build` run (6c).

## Built
- `/owner/listings/new` (creates draft, redirects), `/owner/listings/[id]/edit?step=` (7 steps: item, photos, pricing, availability, handoff, bidding, review), `/owner/become` (Connect status, `?connect=` result banners, resume draft).
- Routes: `POST /api/owner/listings/[id]/steps/[step]`, `POST /api/owner/listings/[id]/publish`; orphan photos removed from Storage on commit.
- `src/lib/api/owner-listings.ts` (service, RPC error mapping) + `schemas/owner-listing.ts` (Zod shape checks, error messages); `src/components/owner/*`.
- List CTAs now point to `/owner/listings/new`.

## Decisions
- Server owns state: each save navigates, so the page reloads with a fresh `updatedAt` (stale check).
- Limits come from `platform_config`, categories and value tiers via `getWizardConfig`; none hard-coded.
- Photos: four WebP variants uploaded to `<owner>/<listing>/<uuid>/w{320..1280}.webp`.

## Deviations / open
- Availability uses date-range inputs, not the designs' calendar grid; AI title drafting not built (flag only).
- Bidding bounds panel (70%/130%) from 07b not shown; server derives them.
- Delete/archive menu, edit-lock e2e, `owner-wizard.spec.ts`, route tests → 6c.
- `supabase/tests/connect.test.ts` payouts-pause test passes; no DB change needed.

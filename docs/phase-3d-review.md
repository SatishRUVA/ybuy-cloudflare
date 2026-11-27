# Phase 3d review: homepage (screen 01)

Status: **done**. Tests: `e2e/home.spec.ts` (18 runs across 390 and 1280 px, axe included), `src/lib/home/sections.test.ts`.

## Built
- `/` replaces the Phase 1 placeholder: hero search (what, ZIP, pickup/return), category chips, **Near you**, **Popular**, **Live bidding**.
- Hero submits to `/search` with `q, zip, from, to`. ZIP is checked against `zip_centroids` first (`zipExists`); dates must come as a pair and return can't precede pickup.
- Chips come from `search_filter_options` (the `categories` table) and link to `/search?cat=`.
- Sections reuse `fetchSearch`, `/api/search` and `ListingCard`. Each has its own skeleton, empty state and error state with retry.
- Location: shared browser location (button only, never auto-prompted) > profile ZIP (signed in) > the configured default city, which the server applies.
- Live bidding uses `bidding=1`, shows "Viewing only. Bidding opens soon." and has no bid controls.

## Files
`src/app/(site)/page.tsx`, `src/components/home/{home-view,hero-search,listing-section}.tsx`, `src/lib/home/sections.ts`, `src/lib/queries/use-home.ts`, `e2e/home.spec.ts`, `scripts/verify-dev-mock-guard.mjs`.

## Decisions
- Page is a static shell with Suspense (the wishlist hook reads the URL); sections load in the browser, same as `/search`.
- Cards per section (4) is a layout constant in `lib/home/sections.ts`. Results are sliced client-side because the search API has no page-size parameter.
- `test:guard`: pnpm is spawned with `shell: true` on Windows; failures now print a message. Checked that the guard still fails when the production condition in `viewer.ts` is removed (restored afterwards).

## Open questions
- "Popular" has no popularity signal yet; it is best-match order. Needs booking counts (Phase 4+).
- Lighthouse performance is under 85 (see phase-3-review.md).
- Mock listings have no photos, so screenshots show placeholders.

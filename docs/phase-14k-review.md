# Phase 14k review

- Grouped home sections so the hero leads except for signed-out phones; search uses the shared
  detected/chosen ZIP unless the URL specifies a location. The location chip shows the city.
- Enlarged hero chips, quantity controls and listing breadcrumbs; added mobile bottom clearance.
  Removed duplicate page-title branding.
- Indexing is off by default. `ALLOW_INDEXING=1` enables robots and the public-page sitemap;
  production must also set `NEXT_PUBLIC_SITE_URL`.

## Validation
- `pnpm build:e2e`, `pnpm q:types`, `pnpm q:lint`: passed.
- `src/app/robots.test.ts`: 2 passed. `pnpm q:unit` was stopped after 19 minutes on Windows;
  it did not finish.
- `e2e/home.spec.ts` and `e2e/search.spec.ts`: priority order, detected-location and hydration
  checks passed. The search map-preview test failed; home sweep stopped after two failures.
- UI checklist: no new motion, primary action, dialog or dependency; reduced motion was not retested.

## Not done
- React #418 was not reproduced in the mock production build (home prefetch is disabled there);
  the differing text and a fix remain unverified.
- The all-anchor target sweep was not retained: it flagged 42px “See all” links and stretched
  card links whose text bounds are smaller than their actual pseudo-element hit areas. Resolving
  and rerunning the complete sweep needs more source files than authorized.
- Remaining home sweep cases were not run after those two failures; the map-preview failure
  needs investigation. Other worktree changes appeared concurrently and were left untouched.

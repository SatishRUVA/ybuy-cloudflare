# Phase 14v-4 review

- Search now has the prototype header, location picker, search, configured categories, inline
  URL-backed filters, list/map toggle, responsive cards and empty state. MapLibre keeps approximate
  areas and adds price buttons with a preview below the map. Shared home/wishlist cards keep their
  previous layout.
- Booking mode and the instant-book filter are hidden pending B1 search support; see
  [API gaps](./api-gaps.md). Results and prices remain server-driven.
- Parity captures: `.logs/parity/v4/`, list and map at 375 and 1280. The mock supplies three
  categories and no photos; the prototype uses eight categories and sample artwork. The app keeps
  its real footer, pagination, bidding/dates filters, approximate-area circles and map controls;
  pins can overlap. Mobile filters wrap differently because of 44px targets and actual labels.
  Prototype data and map geometry are not used in the app.
- Checks: `pnpm build:e2e`; `e2e/search.spec.ts` (15 passed, map test fixed and passed separately;
  final card/map/axe checks passed); `e2e/home.spec.ts` (81 passed); `e2e/shell.spec.ts`
  (14 passed); `pnpm q:types`; `pnpm q:lint`. `pnpm lint:classes` reports 82 existing findings.
  Full unit suite intentionally skipped.
- UI checklist: touch targets and axe exercised; no new dependencies or animation. Keyboard,
  reduced-motion and changing-count animation were not independently checked.

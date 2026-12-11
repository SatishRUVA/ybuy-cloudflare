# Phase 14c review

- Added Recommended, Nearest, Lowest price, and Top rated sorting to the shared filter panel. Max price and distance remain URL-backed and are applied by the server; removed the hardcoded slider fallback while search options load.
- Added a new migration for server-side rating order (average descending, review count as tie-breaker, unrated last). Saved count and Requests links now appear in search; the empty state links to “Post a request.”
- Map area selection now opens an accessible preview card with a View link. Approximate locations remain unchanged.
- Updated the Phase 14 `search-sort` API-gap row to Built in 14c.
- Tests: filter/service unit file passed (18); PGlite search SQL file passed (29); new sort/max/map e2e passed in the search run. A targeted shortcut test passed.
- The full e2e file had 3 remaining pre-existing failures: two scoped Radix distance-option locators and a duplicate Turnstile locator. No production service or data was used.
- Open question: those unrelated e2e failures remain for a separate fix.

# Phase 14c review

- Added Recommended, Nearest, Lowest price, and Top rated sorting to the shared filter panel. Max price and distance remain URL-backed and are applied by the server; removed the hardcoded slider fallback while search options load.
- Added a new migration for server-side rating order (average descending, review count as tie-breaker, unrated last). Saved count and Requests links now appear in search; the empty state links to “Post a request.”
- Map area selection now opens an accessible preview card with a View link. Approximate locations remain unchanged.
- Updated the Phase 14 `search-sort` API-gap row to Built in 14c.
- Tests: filter/service unit file passed (18); PGlite search SQL file passed (29); route-transition unit file passed (1). The search e2e follow-up ran once: 12 passed and 3 failed.
- The two distance-option locators are pre-existing on main: they scope Radix-portal options to the filter sidebar. They were not changed.
- The duplicate Turnstile was not present in the main route-transition implementation. Removed the exiting page overlap while retaining the incoming fade and rise; the e2e was not rerun under the one-run instruction.
- Open question: re-run the search e2e in a later session to verify the Turnstile change; the two main-branch locator failures remain.

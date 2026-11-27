# Phase 3b review: search (screen 02)

Status: **done**. Written from the code (no git history here).

## Built
- **Server search:** `GET /api/search` (strict zod params, 400/502/503, short shared cache) and `/api/search/options`, backed by Postgres functions `search_listings` and `search_filter_options` (security invoker, published only). Full-text (`search_vector`, GIN) plus PostGIS distance on the rounded location. Filters: text, dates (blocked ranges), price, distance, category, delivery, bidding; sorts: relevance, price asc/desc, distance, newest; pagination.
- **ZIP search:** `zip_centroids` (Census ZCTA Gazetteer, loaded by `pnpm db:load-zips <file>`; no external API), `GET /api/search/zip`, `zip` URL param, ZIP field in the filters.
- **UI:** `/search` static shell, cards (photo, title, $/day, distance, "No reviews yet" placeholder, heart), desktop sidebar, mobile bottom sheet, map (MapLibre + OpenFreeMap, lazy, approximate areas only), skeleton, empty and error states. Filters live in the URL.
- **Wishlist:** hearts use `saved_listings`; signed-out goes to sign-in and returns to the same URL.
- **Performance:** Supabase browser client lazy-loaded (`src/lib/supabase/lazy.ts`).

## Files
Migrations `…140000_extension_postgis.sql`, `…140100_search.sql`, `…150000_zip_centroids.sql`; `src/lib/search/*`, `src/app/api/search/**`, `src/components/search/*`, `src/lib/queries/use-search.ts`, `use-wishlist.ts`; `supabase/tests/search.test.ts`, `e2e/search.spec.ts`, mock additions in `e2e/mock-supabase/server.mjs`.

## Decisions (yours)
- ZIP lookup from the Census Gazetteer loaded by script, not an API.
- Applying a filter, sort or page uses `router.push`; only typing in the text box uses `replace`.
- "Instant delivery" and "Request an item" stay omitted (Request an item: Phase 10, see `api-gaps.md`).

## Notes
- PGlite has no PostGIS: SQL tests use a haversine stand-in (`supabase-shim.sql`); run once against `supabase start`.
- Availability only excludes owner-blocked dates until bookings exist (Phase 4).
- Default search centre, radius and page size are in `platform_config`.

## Open questions
- Load the Gazetteer in each environment (ZIP search returns nothing until loaded).
- Map tiles depend on OpenFreeMap availability; set `NEXT_PUBLIC_MAP_STYLE_URL` to self-host.

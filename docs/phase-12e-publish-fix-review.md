# Phase 12e follow-up review: publish after saving a pickup address

## Built
- New migration `20261222130000_keep_zip_location.sql`: `sync_listing_approx_location()` keeps the ZIP-centroid coordinates when the exact address has no lat/lng (Google coordinates are deliberately not stored). Backfills listings whose coordinates the old trigger cleared.
- Regression test in `supabase/tests/listing-wizard.test.ts`: save handoff + exact address, assert approx coordinates remain and publish succeeds.
- Applied the migration to the hosted dev project (`pchowdsutookdorsprec.supabase.co`) via the dashboard SQL editor; verified the function body and the repaired draft (`approx_lat 32.85`, `approx_lng -96.96`).

## Tests
- `pnpm q:unit:file supabase/tests/listing-wizard.test.ts` — 27 passed.
- `pnpm q:types`, `pnpm q:lint` pass.

## Decisions
- Kept the sync trigger: tests and seed scripts write real lat/lng and rely on it. Only the null-clobbering behaviour changed.
- No app-code change: `listing_publish` was right to reject; the stored location was wrong.

## Deployment
- Recorded `20261222130000` in `supabase_migrations.schema_migrations` on the hosted dev project.
- Added `.vercelignore` (the first upload exceeded 100 MB: `.next-e2e`, `.tmp`, `design`, screenshots). Added the missing `OPENROUTER_API_KEY` and `GOOGLE_MAPS_API_KEY` to Vercel Production and Preview.
- Production deploy: https://ybuy-cloudflare.vercel.app — home 200, listings load from hosted Supabase, no console errors.

## Open
- No end-to-end publish was run against hosted data (it would mutate a real draft); the repaired row now satisfies the publish check.

# Phase 3 review: discovery, listing detail, homepage

Combined summary of 3a to 3d. Details are in `phase-3a-review.md` to `phase-3d-review.md`.

## Built
- **3a data model**: categories (reference migration), listings and child tables, private address (owner-only), rounded public location, saved listings, `platform_config` and value tiers, `listing-photos` bucket.
- **3b search**: `search_listings` RPC, filters, sorts, pagination, URL sync (push on apply, replace while typing), ZIP lookup from `zip_centroids`, lazy approximate-area map, wishlist heart with sign-in return.
- **3c listing detail**: ISR page with SEO and JSON-LD, gallery (max 4), owner card (first name, last initial), `/api/quote` (server-priced; 1 day at $5 = $5.89), unavailable/sold-out states.
- **3d homepage**: hero search, chips, Near you, Popular, read-only Live bidding.

## Verified (Windows)
typecheck, lint, check-classes, test:guard pass. Unit 241/241 (one PGlite test timed out once under load, passed on re-run). Playwright 128/128 at 390 and 1280 px with axe. `cf:build` not run (WSL).

## Lighthouse (mobile, local prod build, mock data)
| Page | Accessibility | Performance |
|---|---|---|
| / | 100 | 66 |
| /search | 100 | 55 |
| listing | 100 | 60 |

Under 85 because content is client-fetched: FCP is 0.8 s, but LCP is 4.1 to 4.9 s (cards appear after hydration plus an API call) and one shared JS chunk costs 0.4 to 1.7 s of scripting under 4x CPU throttling (TBT 0.6 to 2.1 s). CLS is about 0. Not a regression from one change; measure again on a deployed build.

## Confirmations
- **RLS tests** cover all 12 Phase 3 tables (`listings-rls.test.ts`, `search.test.ts`, `listing-detail.test.ts`). Gap: the `listing-photos` bucket test only checks the 3 MB limit, not the storage object policies.
- **No seed data in the build**: grep of `.next` for seed owners, emails and `dev-seed` found nothing.

## Follow-ups done
- listing-photos storage policies added (20261126180000_listing_photos_policies.sql) with tests (supabase/tests/listing-photos-storage.test.ts): anon reads published listings' photos only; owners write/delete only in their own listings' folders; others cannot write or delete; drafts are not readable by others. The bucket is public, so a known object URL is still CDN-served; draft paths are unguessable UUIDs.
- uild:e2e uses cross-env (works on Windows and Linux).
- Performance, bundle and "Popular" ranking are logged in pi-gaps.md for Phase 11.

## Decisions I need from you
1. Tax: confirm the 7% rule (pi-gaps.md#tax).
2. Make listing-photos private (signed URLs) so draft photo URLs are never public? Costs CDN caching.
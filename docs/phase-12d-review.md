# Phase 12d review: fixes, e2e, seed, docs

## Built
- Migration `20261221120000_closed_photos_available_from`: renters can read photos of `closed` listings (both folder layouts, via security-definer `listing_photos_are_public`, since `listings` RLS only shows published rows); `search_listings` returns `available_from`; cards show "Available from <date>".
- Review step: `dl` markup fixed (axe).
- e2e mock (`e2e/mock-supabase/server.mjs`): rules v2 config, owner RPCs and tables (pricing, window, handoff presets, round-trip delivery, publish without payouts, bidding, reopen), Book now cap, opens-later and closed catalog listings.
- Seed: Dre has live listings without payouts; Maya has one listing opening next month and one closed; Priya's auction goes through `listing_save_bidding`. Demo seed matches.
- Docs: listing-rules (unchanged, matches), api-gaps, runbook (cron name), launch-checklist, local-testing, demo; README marks Phase 12 done.

## Tests
`supabase/tests/hardening.test.ts` (reviewed list gains `listing_photos_are_public`), `supabase/tests/auctions.test.ts`, `supabase/tests/listing-rules-v2.test.ts`, `supabase/tests/listing-photos-storage.test.ts`, `supabase/tests/search.test.ts`; e2e: `owner-wizard`, `owner-dashboard`, `auction`, `listing`, `search`.

Results: wizard 18/18, dashboard, auction (incl. Book now) and the new listing/search cases pass. Four older cases fail, and they also fail on the pre-Phase-12 commit (baseline checked; see api-gaps `known-e2e-pre12`): `listing.spec` "unavailable dates" (clicks a now-disabled day) and axe `aria-allowed-attr`; `search.spec` Distance option and city suggestion (selectors).

## Decisions
- A `pnpm dev` server shares `.next` with `build:e2e` and corrupts it. `build:e2e`, `test:e2e`, `q:e2e` and `q:e2e:file` now set `NEXT_DIST_DIR=.next-e2e` (git-ignored).
- `create_auction` is revoked from `authenticated`/`anon` (migration `20261222120000_revoke_create_auction`); only `listing_save_bidding` reaches it. `auctions.test.ts` calls it as the table owner with the user's claims and has a permission-denied test.
- Mock listings seed as complete by default; `complete: false` gives an empty draft.
- Mock dates are local, like the browser.
- Continue stays clickable while a reason shows (`aria-disabled:pointer-events-auto`), so inline errors appear; photo input got a label.
- `next build` rewrites `tsconfig.json` (adds `.next-e2e` include); restore it before committing.

## Open
- Seed scripts not run against a live Supabase here.

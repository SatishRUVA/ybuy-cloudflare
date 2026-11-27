# Phase 3a review: discovery data model

Status: **done**. Tests: `supabase/tests/listings-rls.test.ts` (35, PGlite). No git history in this folder; written from the code.

## Built
- **Config:** `platform_config` (single row: service fee, tax, hold, photo min/max/bytes, max delivery fee) and `listing_value_tiers` (publish / review / reject by item value). Public read, service-role write.
- **Listings:** `categories`, `listings`, `listing_photos`, `listing_pricing`, `listing_discount_tiers`, `listing_availability` (blocked/available ranges), `listing_handoff`, `saved_listings`.
- **Private address:** `listing_private_address` is owner-only. A trigger writes a rounded (2 decimals, about 1 km) `approx_lat/lng` onto `listings`; that is all the public sees.
- **Publish rules (trigger):** needs address, pricing, handoff and min photos; value tier decides publish, `pending_review` or reject; photo cap and trip-fee cap come from config.
- **Duplicate accounts:** `account_has_related_data()` (service role only). `src/lib/auth/post-sign-in.ts` deletes a duplicate only if created in this sign-in (2 min) and it owns no data; fails closed.
- **Dev seed:** `pnpm db:seed` (`scripts/seed/`), 30 Omaha listings; refuses non-local URLs; never in migrations.
- **Logos:** `public/brand/google.svg`, `facebook.svg` (from memory; compare with brand kits).

## Files
Migrations `20261126130000_platform_config.sql`, `…130100_listings.sql`, `…130200_account_related_data.sql`; tests `supabase/tests/listings-rls.test.ts`; `src/lib/auth/post-sign-in.test.ts`; README build order (11 phases).

## RLS
Public reads published listings and child rows; owners manage their own; `saved_listings` own rows only, published listings only; exact address owner-only; clients cannot write server-managed columns or `pending_review`.

## Decisions
Money in cents, fees in basis points. Categories exist only in the dev seed. Placeholder config: fee 10%, tax 0%, hold $50, photos 1–4 / 10 MB, trip fee max $50, tiers $1,000 / $5,000 (from design 07a).

## Open questions
- Real values for fee, tax, hold.
- Production categories: reference migration or admin-loaded?
- Public owner info (first name, avatar) needs a limited public view.
- Listing photo bucket and storage policies arrive in Phase 6.

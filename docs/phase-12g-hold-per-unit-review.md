# Phase 12g — refundable hold per unit

Built: the refundable hold is `platform_config.hold_bps` (default 3000) of the declared item
value **per unit**, multiplied by the units in the quote. `get_listing_detail` and
`get_quote_inputs` report one unit's hold; `computeQuote`, auction winner quotes and the listing
card report the booked total. Legacy `hold_amount_cents` / `hold_amount_tiers` remain for old
snapshots but are no longer read. New migration `20261223120000_hold_bps_per_unit.sql` adds the
config column and redefines the two SQL functions; it is idempotent on repeat.

The booking card now shows a read-only `1` (no editable quantity) for single-unit listings and
labels the pre-quote hold "per unit" when more units exist.

Tests to run:
- `pnpm q:unit:file src/lib/quote/engine.test.ts src/app/api/quote/route.test.ts src/app/api/bookings/route.test.ts` — passing (93).
- `pnpm test:db supabase/tests/pricing-config.test.ts supabase/tests/listing-detail.test.ts supabase/tests/auctions.test.ts` — needs local Supabase; not run here.
- `pnpm build:e2e` then `pnpm q:e2e:file e2e/listing.spec.ts e2e/booking.spec.ts` — not run here.

Decisions: confirmed with the user — "unit price" means the declared replacement value of one
unit (not the daily rental rate), so a $200 item has a $60 hold per unit, × units booked. Mock
keeps its $15/unit fixture so existing e2e money assertions stay stable. Migration was pushed to
hosted Supabase with approval; live `get_listing_detail` now returns 5400 for an 18000-value item.

Open questions: none.

# Phase 12a review: listing rules v2 (database)

## Built
- Migrations `20261219120000_listing_closed_enum`, `20261219120100_listing_rules_v2`, `20261219120200_extension_listing_window_cron` (hourly).
- New `platform_config` keys, all exposed in `get_app_config.listing.{pricing,window,handoff,bidding}`. Delivery windows now 2 h; default capacity is 1.
- Listing window, notice, weekdays and turnaround on `listings`. Status `closed`, set by `listing_window_jobs` (which also sends the reminder notice and email). New RPC `listing_reopen`.
- Weekly and monthly discounts (existing tiers copied once). One round-trip `delivery_fee_cents`. Pickup presets.
- Rules enforced in `create_booking`, the calendar, slot RPCs, `get_quote_inputs.bookingRuleError` and the quote engine.
- Publishing doesn't need payouts; only lost payouts pause. Bidding runs on live listings only, with floor/cap and Book now.

## Tests
`supabase/tests/listing-rules-v2.test.ts` (new) and `src/lib/quote/engine.test.ts`. Updated: `listing-wizard`, `bookings`, `pickup-windows`, `listing-detail`, `listings-rls`, `hardening`, `owner-cancel`. All pass.

## Decisions
- `pickup_window_minutes` doubles as `pickup_slot_minutes`.
- Listings without a window get today + 30 days when published. Legacy published listings keep no window.
- Bidding no longer makes the whole listing pickup-only.

## Open
- The wizard UI still sends `p_tiers`/`p_trip_fee_cents` until 12b.
- `auctions.test` "nobody writes…" fails; so did owner-cancel's service-role check. Both started with `20261215_service_role_grants`.
- RLS still hides `closed` listings from renters (12c).

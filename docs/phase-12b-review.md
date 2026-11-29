# Phase 12b review: owner wizard UI

## Built
- Small fixes: `auctions.test` "nobody writes…" now checks `authenticated` and `anon` only. New migration `20261219130000_backfill_listing_windows` gives published/paused listings without a window `opens_on = current_date`, `closes_on = current_date + listing_max_open_days - 1`. Dev seed listings get a 30-day window.
- Six steps (Photos, Details, Price, Availability, Handoff, Review), "Step N of 6", reason next to Continue, inline errors after a Continue attempt, live preview card (toggle sheet below `lg`). Bidding step removed.
- Price: suggested price, weekly/monthly discounts, "what a renter pays". Availability: day presets, start, length, notice, away-days calendar, summary line, "discount won't apply" note. Handoff: preset cards or own hours, 1 h pickup / 2 h delivery windows, capacity and time between rentals, one round-trip delivery fee, radius, setup help.
- Review no longer blocks on payouts; it shows the held-earnings note.
- `get_app_config.listing.{pricing,window,handoff}` feeds all limits (`schemas/config.ts`). Value tiers are no longer loaded or shown.
- Handoff step saves pickup hours (presets or custom) then handoff in one request (`saveHandoff`).

## Tests
`src/lib/listing/window.test.ts` (new), `src/lib/api/owner-listings.test.ts`, `src/components/owner/blocked-calendar.test.ts`, `supabase/tests/auctions.test.ts`. `q:types` and `q:lint` pass.

## Decisions
- Title and description stay editable on the Details step too (photos step still drafts them with AI).
- Delivery days and hours follow the pickup hours.
- Blocked days outside the schedule are dropped on save.

## Open
- `e2e/owner-wizard.spec.ts`, `owner-dashboard.spec.ts` and `e2e/mock-supabase/server.mjs` still use the old shapes (tiers, trip fee, bidding step): 12d.
- `saveBidding` and its input schema were removed; 12c adds a bidding route on the new RPC.
- Live screen with confetti is 12c; the review step shows a simple success card.

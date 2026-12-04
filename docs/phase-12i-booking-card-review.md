# Phase 12i — Booking card redesign

## Built
- Booking card rebuilt: price/discount/rating header, Pickup/Return ticket, quantity stepper, collapsed quote, `Book for $X`, reassurance list. Compact.
- All money/policy facts from `POST /api/quote`; added policy dates and hold hours from config plus migration `20261224120000_quote_policy_config.sql`.
- Prototype/old image in `public/`; `DateRangePicker` supports custom triggers.
- Hero requests location on load: badge `Nearby/Near you · N mi` or `Locating…`; decline opens a one-per-session location/ZIP prompt.
- ZIP entry removed from hero and filters; both offer 5/10/25/50 miles plus "Any distance" (configured max). The radius updates the badge and survives search.
- Playwright grants Omaha geolocation to avoid the prompt in tests.

## Tests to run
- `pnpm q:e2e:file e2e/listing.spec.ts` — 11 passed; home/search specs updated, unrun.
- Quote/bookings/auctions units — 107 passed; `filters.test.ts` — 16 passed.
- `pnpm q:lint` passed; `pnpm q:types` blocked by stale `.next/types` pending dev-server regeneration.

## Decisions
- Cancellation = pickup minus config hours; hold = quote per-unit × units.
- Quote lines behind a disclosure; no `aria-required` on button trigger (axe). Mock-only `/__mock/quote-blocked` covers a rejected range.
- Stored radius loads after mount (SSR-safe); "Any distance" = configured max.

## Open questions
- Migration not applied to hosted Supabase; live `/api/quote` rejects new fields until then.
- Exact Claude artifact required sign-in; local prototype used.

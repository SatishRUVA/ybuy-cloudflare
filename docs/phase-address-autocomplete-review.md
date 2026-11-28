# Address autocomplete: review

## Built
- Shared `AddressAutocomplete` (combobox ARIA, live-region announcements, "Powered by Google"). Used on: wizard handoff (exact private pickup address + neighborhood), booking review delivery address, onboarding city, search filter and homepage hero.
- Server routes `POST /api/places/autocomplete`, `GET /api/places/details` (Google Places API New, key server-only `GOOGLE_MAPS_API_KEY`). Session tokens, Essentials fields only, per-user/IP rate limit, failures fall back to typing.
- Migration `20261218120000_places_autocomplete.sql`: `platform_config.places_*`, `places_rate_hit`, `listing_save_pickup_address` (stores address + place ID, lat/lng null), `listing_delivery_point_check`, `nearest_zip`, `get_app_config.places`.
- Docs: CLAUDE.md rule, .env.example, api-gaps (address-autocomplete, zip-accuracy, google-data-storage, privacy note), launch-checklist, runbook, local-testing, privacy placeholder.

## Tests
- `pnpm q:unit:file src/app/api/places/routes.test.ts` (passes)
- e2e (**not run**, needs `pnpm build:e2e`): `booking.spec.ts`, `onboarding.spec.ts`, `search.spec.ts`; mock server has a Google stand-in.
- Types and lint pass.

## Decisions
- No Google coordinates stored; ZIP centroids stay the binding check. Advisory radius hint only.
- City picks without a ZIP map to the nearest ZIP centroid on the server.

## Open questions
- Auction pay dialog has no address (pickup-only), so nothing added there.
- Place ID is not stored on bookings (`create_booking` signature change needed).
- Attribution is text; confirm with Google's rules or add the logo.
- No DB test for the new RPCs. Migration not applied locally.

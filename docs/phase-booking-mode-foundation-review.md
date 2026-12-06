# Booking mode foundation review

## Built
- Added listing booking-mode and request-status types, and the configurable reply window.
- Added booking mode to listing-detail and quote inputs, and reply hours to app config without
  removing existing fields.

## Tests
- `pnpm q:unit:file supabase\tests\listing-rules-v2.test.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions
- Instant booking remains the default; no request-mode UI or payment flow is enabled yet.
- Request bookings must have a pickup time; listings without pickup hours must set them first.
- The approval cutoff uses `same_day_min_lead_minutes`.

## Remaining
- Implement booking-mode saving and the complete authorization, stock, owner-decision,
  expiry, notification, reconciliation, renter and owner UI, and auction-bypass paths.
- Add the requested lifecycle, Stripe mock, wizard and renter tests; update listing rules and
  the flows guide when the behavior exists. Run the requested full suites before committing.
- Do not deploy or commit the incomplete feature.

# Rental and auction flows review

## Built
- Added an end-to-end guide for owners creating listings, direct rentals, payments, pickup and
  return handoffs, bidding, inventory overlap, and positive/negative paths.
- Linked the guide from the canonical listing rules and clarified that weekdays validate pickup.
- Documented that the current handoff-hours setup can prevent weekend returns when only weekdays
  are selected.
- Updated the discount ceiling in listing rules to match the current 99% config.

## Test files
- Documentation-only change; no tests run.
- Related behavior is covered in `supabase/tests/listing-rules-v2.test.ts`,
  `supabase/tests/bookings.test.ts`, `supabase/tests/pickup-windows.test.ts`,
  `supabase/tests/auctions.test.ts`, and `supabase/tests/handoff.test.ts`.

## Decisions
- Described current weekend-return behavior and flagged separate pickup and return schedules as a
  product decision, rather than changing behavior as part of a documentation request.

## Open questions
- Should owners be able to configure return handoff days independently from pickup weekdays?

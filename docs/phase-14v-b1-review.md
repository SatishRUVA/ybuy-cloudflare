# Phase 14v B1: data for the redesigned screens

B1 adds the read-only data the redesigned customer screens were waiting for, and updates the
tests that still expected the old layouts. It adds no money movement, no new money definition and
no writes, and edits no existing migration.

## Database

One new migration: `supabase/migrations/20270108150900_owner_parity_data.sql`. Every function in it
is `security definer`, `search_path = ''`, scoped to `auth.uid()`, revoked from `public` and `anon`,
and granted to `authenticated` only.

| Function | Used by | Definition reused |
|---|---|---|
| `owner_booking_earnings(booking)` | Owner booking page, "Your earnings" | The same expressions as an `owner_earnings_bookings` row, including the balance late fee and damage patch. A test checks every shared field matches. |
| `owner_listing_metrics()` | Owner listing cards | Upcoming uses the dashboard's active statuses and owner visibility. Paid out is transferred less reversals. |
| `owner_listing_calendar(listing, from, to)` | Owner listing calendar and upcoming bookings | Bookings and pending extension requests that overlap the range, plus owner-blocked ranges. The range is capped at 400 days. |
| `owner_earnings_history(months)` | Earnings chart and "By item" | Each month calls `owner_paid_out_cents` over the profile time zone's calendar month. A test checks the current month equals the Activity card. |

The claims list, the Help requests list and the booking times use reads that already exist: row-level
security on `damage_claims`, `bookings` and `booking_legs`, and `customer_help()`.

Listing distance is computed in the browser, from the search area's ZIP centroid
(`GET /api/search/zip`) and the listing's approximate location, so the listing page keeps its
cache.

## Screens

- **Booking detail (renter and owner):** progress shows the real booked, confirmed, pickup, return
  and completion times. Where a time is missing, it shows the pickup window or the scheduled date,
  labeled "Scheduled".
- **Owner booking:** adds a "Your earnings" card (rental, delivery, refunds, extensions, fees, "You
  get" and the payout status). There is no owner fee in the money model, so none is shown.
- **Owner listings:** each card shows the price per day, upcoming bookings and the amount paid out.
  Views are hidden (Phase 15) because there is no listing-views data.
- **Owner listing:** the calendar shows booked, extension-requested and blocked days, has month
  navigation (up to 12 months either way) and a key, and is followed by an upcoming bookings list.
- **Earnings:** a "Last 6 months" paid-out chart and a "By item" card.
- **Claims:** a new page at `/activity/claims`, linked from the Activity "Claims and disputes"
  shortcut. It lists damage claims and booking disputes; each one opens its booking or Help case.
- **Help:** a "Your requests" list with status, replacing the old count sentence.
- **Listing:** shows "· N mi from <area>" next to the area.

Each new read returns `null` when it is unavailable. The section is then hidden, and the rest of the
page still loads.

## Tests

- `supabase/tests/owner-parity-data.test.ts`: amounts, scoping, the anonymous denial, the time-zone
  month boundary, and parity with `owner_earnings_bookings` and `activity_overview`.
- `src/lib/location/distance.test.ts`: distance and formatting.
- `e2e/owner-parity.spec.ts`: each screen against the mock, with axe checks.
- Updated for the new layouts: `e2e/onboarding.spec.ts`, `e2e/safety.spec.ts` and
  `e2e/location-popup.spec.ts`.

## Phase 15 (owner decision)

These stay hidden until Phase 15: booking mode, points, the checkout hold timer, pre-booking
messaging, presence history and listing views.

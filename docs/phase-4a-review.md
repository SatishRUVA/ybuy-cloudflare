# Phase 4a review: bookings, availability, review page

Status: **done**. Unit 300/300, Playwright 136/136 (390 + 1280, axe), typecheck, lint, test:guard pass.

## Built
- **DB** (`20261127120000_bookings.sql`): `bookings` (quote snapshot in cents, `expires_at`, total check, renter ≠ owner), `booking_extras`, `delivery_slots`, `delivery_slot_reservations`. Config: `booking_hold_minutes` 15, `protection_rate_bps` 10%, coverage $150, `tax_includes_protection/installation` false.
- **Writes** only via `create_booking` (service role). It locks the `listing_pricing` row (`FOR UPDATE`), then rechecks: own listing, dates, quantity, blocks, units, delivery enabled, trip fee ≤ max, ZIP radius (`zip_centroids`), slot date/capacity (slot rows locked). Trigger enforces status flow and freezes money/terms. `cancel_booking` (renter, unpaid). `expire_stale_bookings` + pg_cron (`_extension_` migration); reads ignore expired holds anyway.
- **Engine**: delivery type (1 or 2 trips, round-trip discount only if set), installation (flat, needs drop-off), protection; tax base from config.
- **API**: `POST /api/bookings`, `GET /api/listings/:id/delivery-slots`. **Page** `/book/[id]/review`: pickup/delivery, types, address, windows (full disabled), installation, protection, sticky summary, hold; held-booking placeholder.

## Worked quotes ($5/day, 3 units, 1 day; fee 10%, tax 7% on rental + fee)
| | Pickup + protection | Both ways + installation |
|---|---|---|
| Rental | $15.00 | $15.00 |
| Service fee | $1.50 | $1.50 |
| Protection (10%) | $1.50 | – |
| Delivery (2 × $15 − 10%) | – | $27.00 |
| Installation | – | $10.00 |
| Tax (on $16.50) | $1.16 | $1.16 |
| **Total** | **$19.16** | **$54.66** |
Hold $15 is separate in both.

## Tests
`src/lib/quote/engine.test.ts` (all 12 extra combinations + tax/validation), `src/app/api/bookings/route.test.ts`, `supabase/tests/bookings.test.ts` (20: availability, concurrency, expiry, rules, RLS), `e2e/booking.spec.ts`.

## Open questions
1. PGlite has one connection, so the concurrency tests check serialized parallel calls, not real lock contention. Re-run against `supabase start` Postgres.
2. Should installation be taxed? (Default: no.) Protection price and coverage are placeholders.
3. Owners have no UI yet for delivery windows (Phase 6). Mock data is used until then.

# Phase 12 plan: listing rules v2

Implement `docs/listing-rules.md`. Reference UI: `public/ybuy-list-item-prototype.html`.
Four sub-phases, one per session. Each ends with `docs/phase-12x-review.md`.

## 12a: database
New migration(s) only; never edit applied ones.
- `platform_config`: add the keys named in listing-rules.md (weekly/monthly discount days,
  suggested rate, `listing_max_advance_days` 180, `listing_max_open_days` 30, notice options,
  `same_day_min_lead_minutes` 120, handoff presets, `pickup_slot_minutes` 60,
  `delivery_slot_minutes` 120, `default_slot_capacity` 1, `max_turnaround_days` 2,
  `bid_min_start_days` 2, `bid_floor_bps` 7000, `bid_cap_bps` 13000, `bid_increment_cents` 100,
  `bid_close_before_pickup_hours` 24, `listing_close_reminder_days` 3). Expose them in `get_app_config`.
- `listings`: `opens_on date`, `closes_on date` (check 1..max_open_days, opens_on <= today+180),
  `notice_days`, `available_weekdays smallint[]`, `turnaround_days`; status `closed`.
- Pricing: `weekly_discount_bps`, `monthly_discount_bps` (0..max, monthly >= weekly); quote and
  `create_booking` use them; drop use of generic tiers (keep the table, stop writing it).
- Booking checks in `create_booking` / availability RPC / slot RPCs: inside window, open weekday,
  notice, same-day lead, max 30 days, blocked days, turnaround.
- Handoff: pickup hours as multiple ranges per weekday from presets or custom; 1-hour pickup
  slots, 2-hour delivery slots; delivery is one round-trip fee (`delivery_fee_cents`), remove
  one-way trip fee + round-trip discount from new writes; setup only with delivery.
- Publishing no longer needs Connect: remove `connect_required` from `listing_publish`; remove
  the payouts-disabled pause for owners who never set up payouts. Transfers for owners without a
  ready payout account stay `scheduled`/held and are sent by the payouts cron once
  `owner_payouts_changed(enabled=true)` runs. Keep pausing for accounts that become disabled later.
- Bidding: `listing_save_bidding` callable only on `published` listings; bids are per day,
  floor 70% / cap 130% of the daily rate, owner minimum >= floor, Book now at cap closes the
  auction, closes 24h before the first pickup, dates inside the window and >= 2 days out,
  pickup only. Migrate existing open auctions safely (leave them as they are).
- Cron: close listings at `closes_on`, queue the reminder notice + email 3 days before.
- RPC `listing_reopen(target)`: new window of the same length starting today.
- DB tests (Vitest + PGlite) for every new check.

## 12b: wizard UI
Match the prototype: 6 steps (Photos, Details, Price, Availability, Handoff, Review), progress
"Step N of 6", Continue shows the reason when something is missing, inline errors after a
Continue attempt, defaults that let owners continue, live preview card (sheet on mobile).
Availability: day presets, opens Right away/On a later date, length 1 week/2 weeks/30 days/end
date with the plain-language line, notice (same day default), one-month calendar for days away,
summary sentence. Handoff: multi-select time-of-day cards + "Set my own hours instead", visible
pickup/delivery windows, More options (capacity, time between rentals), delivery round trip,
setup help. Remove the bidding step. Use existing ui components and tokens.

## 12c: live screen, bidding, renter side
- Publish lands on a live screen: confetti (respect reduced motion), Live / In review badge,
  "What's next": Open dates for bids, Set up payouts, View listing, List another item.
- Bidding screen (from the live screen and the owner listing page): quick picks, dates, units,
  "Lowest bid you'll accept" slider in dollars, facts, renter preview, "How bidding works",
  earliest-date explanation, disabled with a reason when the window is too short.
- Renter listing page and bid page: per-day bids, Book now, closes time, pickup-only, "Available
  from" for listings that open later; closed listings show as unavailable.
- Owner dashboard: closed listings with "Reopen", payout setup banner when earnings are held.

## 12d: docs and e2e
Update e2e specs for the wizard, bidding and publish-without-payouts. Update seed data
(`scripts/seed`) so demo owners include one without payouts and one listing opening later.
Confirm docs: listing-rules, api-gaps, runbook, launch-checklist, local-testing, demo.

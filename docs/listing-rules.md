# Listing rules

The source of truth for how owners list items and how renters book and bid on them. The clickable
reference is `public/ybuy-list-item-prototype.html` (served at `/ybuy-list-item-prototype.html`,
noindex). Prototype copy and behavior win over older design files for this flow.

All numbers below are defaults. They live in `platform_config` and are read from there; never
hardcode them in app code. The database enforces every rule; the UI explains them.

Owners never see internal rules: no value tiers, review thresholds or limits written as ranges.
They only see plain messages at the moment a rule applies.

## Flow

1. **Photos** (1 to 4, JPG/PNG/WebP, 3 MB each). The first photo is the cover; any photo can be
   made the cover. After the first upload the AI draft starts on its own.
2. **AI draft**: title and description written from the photos (OpenRouter, server-only key),
   required, always editable, limited regenerations. Failure falls back to typing.
3. **Details**: category (pre-picked from the AI draft, shown as tiles) and replacement value
   ("Renters don't see this").
4. **Price**: daily price, units, discounts. A suggested daily price is shown from the value.
5. **Availability**: when the listing opens, how long, which days, notice, days away.
6. **Handoff**: pickup address, handoff times, delivery, setup help.
7. **Review and publish.**
8. **Live screen** with confetti, then two next steps: open dates for bids, and set up payouts.

Bidding is never part of the wizard. It is offered only after the listing is live.

## Price

| Rule | Default | Config |
|---|---|---|
| Rentals | 1 to 30 days (days = return date - pickup date, min 1) | `max_rental_days` |
| Weekly discount | applies to 7+ day rentals, suggested 10% | `weekly_discount_min_days` |
| Monthly discount | applies to 30-day rentals, suggested 25% | `monthly_discount_min_days` |
| Discount limits | each 0 to 50%; monthly >= weekly | `max_discount_bps` |
| Suggested daily price | about 4% of the item value, at least $5 (a hint, not a rule) | `suggested_rate_bps`, `suggested_rate_min_cents` |
| Refundable hold | 30% of the declared item value, per unit (× units booked) | `hold_bps` |

The two discounts replace the generic discount tiers. Renters pay the service fee on top; the
owner keeps the full listed price. The refundable hold is shown separately, never added to the
total, and released after the item comes back.

## Listing window (availability)

| Rule | Default | Config |
|---|---|---|
| Listing opens | today ("Right away") or a chosen date | |
| Furthest opening date | 180 days from today | `listing_max_advance_days` |
| How long it stays open | 1 to 30 days: 1 week, 2 weeks, 30 days or an end date | `listing_max_open_days` |
| Notice | same day (default), 1 day or 2 days | `listing_notice_options` |
| Same-day booking | allowed; pickup must start at least 2 hours from now | `same_day_min_lead_minutes` |
| Days of the week | any day, weekdays, weekends or chosen days | |
| Days away | owner taps days on a calendar to block them | `max_blocked_ranges` |

- The window starts on the opening date even when notice is longer; notice only limits how soon
  a renter can pick up.
- A rental must fit inside the window (pickup on an open day; return no later than the day after
  the window ends). So a rental can't be longer than the window, and discounts that can't apply
  are called out to the owner ("Your 30-day discount won't apply").
- A listing that opens later shows in search as soon as it is published, with
  "Available from <date>", so renters can book ahead.
- When the window ends the listing closes (status `closed`). The owner gets a reminder
  3 days before (`listing_close_reminder_days`) and can reopen it with one tap for another window
  with the same details. Existing bookings are never affected.

## Handoff

| Rule | Default | Config |
|---|---|---|
| Handoff times | multi-select: Mornings 8–12, Afternoons 12–5, Evenings 5–9, or own hours | `handoff_presets` |
| Pickup window | 1 hour | `pickup_slot_minutes` |
| Delivery window | 2 hours | `delivery_slot_minutes` |
| Handoffs at the same time | 1 (owner can raise it) | `default_slot_capacity`, `max_slot_capacity` |
| Time between rentals | none, 1 day or 2 days | `max_turnaround_days` |
| Delivery | always both ways: drop off and pick up again, one fee for both trips | `max_delivery_fee_cents` |
| Delivery distance | default 10 miles, up to 25 | `default_delivery_radius_miles`, `max_delivery_radius_miles` |
| Setup help | only with delivery, owner sets the fee | `max_installation_fee_cents` |

Handoff times apply to the days the listing is available. Renters see the neighborhood only;
the exact address is shared after booking. Address entry uses `AddressAutocomplete`.

## Bidding (after publishing)

| Rule | Default | Config |
|---|---|---|
| Bid dates | inside the listing window, 1 to 30 days | |
| Earliest first day | 2 days from today | `bid_min_start_days` |
| Bid unit | price per day | |
| Lowest allowed bid | 70% of the daily price | `bid_floor_bps` (7000) |
| Book now price | 130% of the daily price; ends bidding at once | `bid_cap_bps` (13000) |
| Owner's lowest bid | owner picks, from 70% up to 130% (default 70%) | |
| Bid step | $1 more than the current top bid | `bid_increment_cents` |
| Anti-sniping | a bid in the last 2 minutes adds 2 minutes, at most 10 minutes in total | `anti_snipe_*` |
| Closes | 24 hours before the first day's pickup | `bid_close_before_pickup_hours` |
| Winner | highest bid; card saved when bidding, charged automatically on win | |
| Winner can't pay | dates offered to the next-highest bidder at their bid, 1 hour to pay; then back to normal booking | `auction_offer_minutes` |
| No bids | dates go back to normal booking at the daily price | |
| Delivery | not offered on bid dates (pickup only) | |

Owners see bids in dollars: lowest allowed, Book now, "You get at least", "If someone books now",
and a preview of what renters see. If the window closes before any date is 2 days away, bidding
is not offered and the live screen says why. Renters keep booking other dates as usual.

## Publishing, review and payouts

- Publishing does **not** require payout setup. Payout setup (Stripe Connect) is required before
  the **first payout**. Until then earnings are recorded and held; they are sent once setup is
  done. The live screen and the owner dashboard prompt for it ("Set up payouts").
- Listings above the review value go to review on publish (`pending_review`): the owner sees
  "We're taking a quick look" and gets an email within 1 business day. Listings above the maximum
  value are refused with "We can't list items of this value right now." The values are never shown.
- Bidding can only be opened once the listing is live.

## Open questions

- Winner payment: saving a card at the first bid and charging it on win, and offering the dates
  to the next-highest bidder, are proposed and not yet confirmed. Until confirmed, keep the
  current flow (winner has `auction_payment_window_minutes` to pay, then the next bidder is offered).
- Suggested price formula (4% of value) is a placeholder until real rental data exists.
- Tax on delivery and setup fees: see api-gaps `tax-review`.

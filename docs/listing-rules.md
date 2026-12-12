# Listing rules

The source of truth for how owners list items and how renters book and bid on them. The clickable
reference is `public/ybuy-list-item-prototype.html` (served at `/ybuy-list-item-prototype.html`,
noindex). Prototype copy and behavior win over older design files for this flow.
For end-to-end owner, renter, pickup/return, auction, and overlap examples, see
[Owner, renter, rental, and auction flows](./flow/owner-renter-rental-auction-flows.md).

All numbers below are defaults. They live in `platform_config` and are read from there; never
hardcode them in app code. The database enforces every rule; the UI explains them.

Owners never see internal rules: no value tiers, review thresholds or limits written as ranges.
They only see plain messages at the moment a rule applies.

## Flow

Three screens, with a live preview of the search card and listing page beside them. Each screen
saves its parts in order when the owner presses Continue; nothing is saved by a separate "Save"
action.

1. **Item**
   - Photos (1 to 4, JPG/PNG/WebP, 3 MB each). Upload, drop, or take a photo on phones. The first
     photo is the cover; any photo can be made the cover.
   - AI draft: after the first upload, the title, description and category are written from the
     photos (OpenRouter, server-only key) and shown as a "Draft by AI" card with **Edit** and
     **Regenerate**. Title, description and category are required and always editable.
     Regenerations are limited. If the AI fails, the fields open empty to type.
   - Replacement value ("Private": renters don't see it).
2. **Price**: daily price (with a suggestion), weekly and monthly discounts (whole %, typed or
   ±1), quantity, then availability: when the listing opens, how long, which days, notice,
   days away.
3. **Pickup**: pickup address, handoff times, delivery, setup assistance, then a review with Edit
   links and **Publish listing**.
4. **Live screen** with confetti, then two next steps: open dates for bids, and set up payouts.

Bidding is never part of the wizard. It is offered only after the listing is live.

## Price

| Rule | Default | Config |
|---|---|---|
| Rentals | 1 to 30 days | `max_rental_days` |
| Weekly discount | applies to 7+ day rentals, suggested 10% | `weekly_discount_min_days` |
| Monthly discount | applies to 30-day rentals, suggested 25% | `monthly_discount_min_days` |
| Discount limits | each 0 to 99%; monthly >= weekly | `max_discount_bps` |
| Suggested daily price | about 4% of the item value, at least $5 (a hint, not a rule) | `suggested_rate_bps`, `suggested_rate_min_cents` |
| Refundable hold | 30% of the declared item value, per unit (× units booked). A card authorization, never a charge at checkout; see [Refundable hold](#refundable-hold) | `hold_bps` |

### Rental days (one rule everywhere)

- **Rental days** = `max(1, return date − pickup date)`. A same-day pickup and return is 1 day.
- **Occupied dates** = pickup date through `max(pickup date, return date − 1)`, computed by the
  SQL function `rental_last_day(start, end)` and stored on bookings as `last_day`.
- The return date itself is free for the next pickup or an owner block (unless a turnaround
  buffer applies).
- Pricing, discounts (7+ and 30-day thresholds), inventory, blocked-date conflicts, turnaround
  and the maximum length use these values. Early-return refunds use the remaining occupied-day
  count (`last_day - freed_from_date + 1`) prorated against `max(1, return - pickup)` and capped
  at the discounted rental amount; the inventory end date is shortened separately.

| Pickup | Return | Rental days | Occupied dates |
|---|---|---|---|
| Mon | Mon | 1 | Mon |
| Mon | Tue | 1 | Mon |
| Mon | Wed | 2 | Mon, Tue |

The two discounts replace the generic discount tiers. Renters pay the service fee on top; the
owner keeps the full listed price. The refundable hold is shown separately and never added to the
total.

The booking stores its quote (rental, discounts, service fee, delivery, setup, tax, hold amount) in
cents when it is created. Later changes to `platform_config` never change an existing booking or
an open auction's floor and cap. If the server's re-quote at booking creation is higher than the
total shown on the review page, no Checkout session is opened until the renter confirms the new
total; an equal or lower total proceeds.

## Refundable hold

The hold and the checkout payment are separate money movements and are tracked separately.

| Step | What happens | Config |
|---|---|---|
| Checkout | Renter pays the amount due (rental, fees, services, tax) and saves the card. No hold yet. | `booking_hold_minutes` (units held while paying) |
| Before pickup | The server authorizes the hold on the saved card: a manual-capture, off-session Stripe PaymentIntent, with extended authorization where the card allows it | `hold_lead_hours` (24 h before pickup) |
| Bank asks for action | Renter must complete it before a pickup PIN is issued; reminders are sent | `hold_action_deadline_hours`, `hold_reminder_hours`, `hold_max_attempts` |
| Not authorized in time | No pickup PIN; the booking follows the missed-hold outcome | `hold_missed_outcome` (`renter_no_show`) |
| Long rentals | The authorization is renewed before it expires | `hold_auth_validity_hours` (144), `hold_renew_margin_hours` (24) |
| Return accepted | The hold is released | |
| Damage claim | The hold is not released while a claim is open; what is captured follows the claim outcome (to be written in the claims policy) | `hold_capture_fee_payer` |

Every hold call uses a database-issued idempotency key, so a retry can never create a second hold.

## Listing window (availability)

| Rule | Default | Config |
|---|---|---|
| Listing opens | today ("Right away") or a chosen date | |
| Furthest opening date | 180 days from today | `listing_max_advance_days` |
| How long it stays open | 1 to 30 days: 1 week, 2 weeks, 30 days or an end date | `listing_max_open_days` |
| Notice | same day (default), 1 day or 2 days | `listing_notice_options` |
| Same-day booking | allowed; pickup must start at least 2 hours from now | `same_day_min_lead_minutes` |
| Pickup weekdays | any day, weekdays, weekends or chosen days | `available_weekdays` |
| Days away | owner taps days on a calendar to block them | `max_blocked_ranges` |

- The window starts on the opening date even when notice is longer; notice only limits how soon
  a renter can pick up.
- A rental must fit inside the window (pickup on an open day; return no later than the day after
  the window ends). So a rental can't be longer than the window, and discounts that can't apply
  are called out to the owner ("Your 30-day discount won't apply").
- The weekday rule validates the pickup/start day, not the return date. However, when handoff hours
  are configured, the renter must also select a return handoff window. The wizard currently
  creates those windows only on the selected pickup weekdays, so a weekend return after choosing
  weekdays-only availability has no return slot and cannot proceed through checkout. See the
  [end-to-end flow guide](./flow/owner-renter-rental-auction-flows.md#weekday-and-weekend-example).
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
| Setup assistance | only with delivery (turning it on turns delivery on), owner sets the fee | `max_installation_fee_cents` |

Handoff times apply to the days the listing is available. Renters see the neighborhood only;
the exact address is shared after booking. Owners must select a street address from
`AddressAutocomplete`; the suggestion fills its city, state and ZIP along with read-only public
neighborhood and pickup-area text. ZIP is never entered separately.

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
| Anti-sniping | a bid in the last 2 minutes adds 2 minutes, at most 10 minutes in total, and never past the close cutoff below | `auction_extension_window_seconds`, `auction_extension_seconds`, `auction_max_extension_seconds` |
| Closes | 24 hours before the first day's pickup (the hard cutoff; extensions stop there) | `bid_close_before_pickup_hours` |
| Close boundary | a bid is accepted only while `now < ends_at`; a bid at or after `ends_at` is rejected | |
| Ties | higher amount wins; equal amounts go to the earlier bid (`placed_at`), then the lower sequence number | |
| Bidding charges nothing | placing a bid never charges or authorizes the card | |
| Winner | highest eligible bid gets an offer and pays in Checkout within the payment window; the booking is confirmed only by the Stripe webhook | `auction_payment_minutes` |
| Winner can't pay | the offer lapses and the dates go to the next eligible bidder at their own bid, with a new payment window; if nobody pays, the dates go back to normal booking | `auction_payment_minutes` |
| Payment window | offer expiry is the earlier of the configured payment duration and the pickup cutoff minus the pickup margin, Checkout-session lifetime, and 4-minute safety buffer; starting Checkout extends the hold through the session and webhook grace, still before the pickup margin. If the minimum offer window cannot fit, the auction is unsold. | `auction_payment_minutes`, `auction_pickup_margin_minutes`, `checkout_session_minutes`, `auction_min_offer_minutes` |
| No bids | dates go back to normal booking at the daily price | |
| Delivery | not offered on bid dates (pickup only) | |

Owners see bids in dollars: lowest allowed, Book now, "You get at least", "If someone books now",
and a preview of what renters see. If the window closes before any date is 2 days away, bidding
is not offered and the live screen says why. Renters keep booking other dates as usual.

## Rental extensions (Phase 14f)

The renter can push the return date later on a confirmed or active booking, before the current return
date. The new dates must fit the listing window, the maximum length and availability (re-checked in the
RPC). Instant-book listings extend at once; request-mode listings go to the owner (approval window from
config). Delivery and the refundable hold are unchanged.

**Price terms come from the booking, never from the listing's current values.**

- **Snapshot:** every new booking stores `pricing_terms` (jsonb) at creation: `kind` (`standard` or
  `auction`), `daily_rate_cents`, `weekly_discount_bps`, `monthly_discount_bps`,
  `weekly_discount_min_days`, `monthly_discount_min_days`. New migration; existing rows stay null.
- **Standard bookings with a snapshot:** extension rental = quote(original pickup → new return) minus
  the booking's stored rental, both after discounts, using the snapshot. If the longer rental crosses
  the 7- or 30-day threshold, the discount covers the whole rental, so the renter pays only the
  difference. The result is never below 0. Example: $20/day, 10% weekly, 5 days ($100) extended to 7 days
  → 7 × $20 × 0.9 = $126, charge $26 (not $40).
- **Older bookings without a snapshot:** extra days at the booking's daily rate (stored rental before
  discounts ÷ original rental days) with the same discount % the booking already got (stored discount ÷
  stored rental before discounts; 0 if none). No re-tiering, no change to the original days, integer
  cents, round half up.
- **Auction bookings:** the winning bid applies only to the auctioned dates, and multi-day discounts
  never apply to winning bids. Extra days are charged at the listing's daily price captured when the
  auction closed (stored as `pricing_terms` with `kind = auction` and both discounts 0). Older auction
  bookings without that snapshot can't be extended automatically: the Extend button explains why and links
  to Support (error `extension_needs_support`). Pickup only, as before.
- **Fees and records:** service fee from config on the extension rental only. Separate `money_ledger`
  rows (`extension_rental`, `extension_service_fee`), one Stripe charge with an idempotency key per
  extension. Receipts show "Extension (+N days)" as its own line and never re-add the original rental.
  The owner keeps the full extension rental, as with any booking.
- **Return window:** the Extend dialog asks for a return window on the new date (pickup hours or delivery
  return slots, same rules as booking). It preselects the same time as the original return when that window
  is free; otherwise nothing is preselected. The new window is reserved in the extend RPC under the same
  lock as availability. The original window is released only when the extension is confirmed (payment
  webhook, $0/waived confirmation, or owner approval); if the extension is declined, expires or the payment
  fails, the new window is released and the original stays.
- **Small or zero totals:** if the extension total (rental + service fee) is $0, it is confirmed
  server-side at once (availability and owner approval still apply) with no Stripe call. If it is above $0
  but below the Stripe minimum (`stripe_min_charge_cents` in config, 50 for USD), YBuy waives it: the
  renter pays $0, the booking is confirmed server-side, and `money_ledger` records the waived amount as an
  `extension_waiver` row (platform-funded). The owner still receives their share. The renter sees
  "No charge for this extension." Never round a charge up.

## Publishing, review and payouts

- Publishing does **not** require payout setup. Payout setup (Stripe Connect) is required before
  the **first payout**. Until then earnings are recorded and held; they are sent once setup is
  done. The live screen and the owner dashboard prompt for it ("Set up payouts").
- Listings above the review value go to review on publish (`pending_review`): the owner sees
  "We're taking a quick look" and gets an email within 1 business day. Listings above the maximum
  value are refused with "We can't list items of this value right now." The values are never shown.
- Bidding can only be opened once the listing is live.

## Times

- Store UTC. Display in the viewer's time zone (browser `Intl`) for renters, owners and staff.
- Exception: pickup, return and handoff windows and owner handoff hours display in the listing's
  time zone, with the zone abbreviation appended when it differs from the viewer's zone. Window
  payloads carry the listing's `timezone` for this.
- Anything that may be read elsewhere shows a zone abbreviation: emails, admin/staff screens,
  Stripe `custom_text`, callback confirmations.
- Admin and audit lists: local time, with the exact UTC timestamp in the tooltip.
- Server-rendered text (emails, Stripe `custom_text`, notifications) uses `profiles.time_zone`
  (the browser reports its zone once per session and a change is saved; IANA names only), then the listing's zone,
  then America/Chicago, and always prints the abbreviation.
- Calendar dates (`YYYY-MM-DD`: rental days, availability) have no zone and are never shifted.
- All formatting goes through `src/lib/time/format.ts` (`<LocalTime>` / `<AdminTime>` in UI).
  Server-rendered HTML never formats in the server's zone; the viewer's zone is applied on the
  client after hydration.

## Decisions

- **Auction payment (decided 2026-12-04):** bidding charges nothing; the winner pays in Checkout
  within `auction_payment_minutes`; if unpaid, the next eligible bidder is offered; if nobody pays,
  the dates return to normal booking. Saving a card at the first bid and charging it on win is
  **not** used.
- **Rental days (decided 2026-12-04):** one formula, see [Rental days](#rental-days-one-rule-everywhere).

- **Extension pricing (decided 2026-12-11):** priced from the booking's own terms, discounts re-tiered
  over the whole rental for standard bookings, no discounts on auction bookings (older auction bookings without a snapshot go to Support), older bookings without
  a snapshot keep the discount % they already got on the extra days. See [Rental extensions](#rental-extensions-phase-14f).

## Open questions

- Suggested price formula (4% of value) is a placeholder until real rental data exists.
- Tax on delivery and setup fees: see api-gaps `tax-review`.
- Cancellation refunds, no-show outcomes and damage-claim deadlines need written policy numbers
  (owner and renter side). The code supports them; the values must be confirmed.
- Weekend returns for weekday-only listings (see the flows guide): allow or not.

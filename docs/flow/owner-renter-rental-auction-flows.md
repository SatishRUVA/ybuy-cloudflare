# Owner, renter, return, and auction flows

This guide describes the end-to-end behavior implemented by YBuy, including successful paths,
rejections, and recovery paths. The detailed rules and configurable defaults remain in
[Listing rules](../listing-rules.md). Examples use illustrative dates and inventory; prices, fees,
limits, and cutoffs come from the server and platform configuration.

## Core concepts

- One account can own listings and rent from other owners. Switching between Renting and Owning
  changes the interface, not permissions.
- A rental is continuous. Rental days = `max(1, return − pickup)`; occupied dates run from pickup
  to `max(pickup, return − 1)` (`rental_last_day`). A same-day pickup and return is one rental day
  that occupies the pickup date. See [Rental days](../listing-rules.md#rental-days-one-rule-everywhere).
- The return date is not directly checked against the listing's `available_weekdays` rule. That
  rule validates the rental's start/pickup date.
- A separate handoff-window check applies to each self-service leg. If the owner has pickup hours,
  the renter must choose a valid pickup window and a valid return window. The standard wizard saves
  those hours only for the listing's selected available weekdays. Consequently, a weekday-only
  listing has no standard Saturday/Sunday return window, even though its weekday rule does not
  reject a weekend return date by itself. See [Weekday and weekend example](#weekday-and-weekend-example).
- Owner-blocked dates are inclusive. A block conflicts if it intersects an occupied rental date;
  it does not conflict with a return date alone.
- Availability is per unit and per occupied date. Bookings, active payment holds, and auctions
  reserve units. A date-range request succeeds only when enough units are free on every occupied
  date, and any configured turnaround buffer is also respected.
- The calendar and quote are guidance. The database rechecks availability, listing rules, slots,
  and amounts at booking time. Booking and auction creation lock the listing's pricing row
  (`SELECT … FOR UPDATE`), so competing requests for the last unit are serialized and only one
  succeeds.
- The rental payment and the refundable hold are separate: checkout charges the amount due; the
  hold is a later card authorization (see [Refundable hold](../listing-rules.md#refundable-hold)).

## 1. Owner creates and publishes a listing

1. **Start a draft.** The owner creates a listing draft and uploads photos. The first photo is the
   cover. AI can suggest a title, description, and category; the owner reviews and edits the text.
   If AI is unavailable, the owner enters the text manually.
2. **Describe the item.** The owner selects an active category and enters the item value. The
   renter does not see the declared value.
3. **Set the price and quantity.** The owner sets the daily rate and units offered. Weekly and
   monthly discounts are optional; the server validates their configured limits and ordering.
4. **Set the availability window.** The owner chooses when the listing opens, how long it remains
   open, the weekdays on which a rental can start, how much notice is required, and dates to block.
   The listing's window controls the pickup date and the latest permitted return boundary.
5. **Set handoff details.** The owner sets their time zone, pickup address, neighborhood shown
   before booking, handoff hours, and optional delivery and setup services. Pickup hours create
   handoff slots for each selected weekday. Exact address details are shared only after a booking
   is confirmed and paid.
6. **Review and publish.** The server checks required sections and business rules. A listing may
   publish immediately or be held for review according to configured policy. Owners can publish
   without connecting payouts; earnings are held until payout setup is ready.
7. **Open bidding separately (optional).** Bidding is never part of the listing wizard. After the
   listing is live, the owner can select eligible dates and quantity for an auction.

**Positive example:** An owner completes the required listing details, sets a rate and available
units, opens the listing for future pickups, blocks a planned vacation, configures handoff hours,
and publishes. The listing becomes visible with its availability and neighborhood. If its value
requires review, it remains pending review until an authorized reviewer acts.

**Negative examples:**

- Publishing an incomplete draft is rejected with the missing sections; it does not become bookable.
- A past opening date, invalid window, empty or invalid weekday selection, blocked dates in the
  past, invalid pickup hours, or invalid category is rejected by the server.
- An item above the configured maximum is refused. A value in a review band is routed to review;
  those internal thresholds are not shown to owners.
- Payout setup is not a publish prerequisite. If payouts are not ready, the listing can still
  publish, but owner earnings remain held until setup is completed.

**After publishing:** Upcoming bookings lock fields that could invalidate those commitments, such
as booked dates, the quantity needed for existing bookings, item value, and services already used.
An open auction also locks its reserved dates and the auction terms. A listing with upcoming
bookings or an active auction cannot be archived.

## 2. Renter books dates directly

1. **Choose a live listing and dates.** The renter chooses a pickup date and a return date on or
   after it. The rental remains continuous between them. The pickup must fit the listing window,
   be on a permitted weekday, satisfy notice rules, and not be blocked.
2. **Choose quantity and handoff.** The renter chooses a quantity that is available for every
   occupied date. For self-pickup, the renter selects pickup and return handoff windows when the
   owner has configured hours. For delivery, the renter supplies a delivery address and chooses
   the required delivery-leg windows. Delivery availability, radius, fees, and setup options are
   validated by the server.
3. **Review the server quote.** The quote includes the configured rental price, applicable
   discounts, service fee, tax, optional services, and refundable hold. The hold is displayed
   separately and is not added to the amount due at checkout.
4. **Create the payment hold and pay.** The server rechecks the listing, date range, units,
   blocked dates, slots, and quote. If the new total is higher than the review total, the renter
   must confirm the new amount before a booking or Checkout session is created; equal or lower
   totals continue. The server then creates a time-limited pending booking and Stripe Checkout
   session. The units are held during this payment window.
5. **Wait for payment confirmation.** A verified Stripe webhook confirms the booking. A browser
   redirect alone never confirms it. Each Stripe event is recorded once by its event id
   (`stripe_events`), so a repeated or retried event cannot confirm, refund or pay out twice. The booking then appears in both parties' activity and the
   exact pickup address is available to the confirmed renter.

**Positive example:** A renter chooses a permitted weekday pickup, a return date inside the
listing's allowed window, and a quantity that remains free throughout the rental. They choose
available handoff windows, review the server quote, and pay. When the webhook confirms payment,
the dates and units are booked.

**Negative examples:**

- The owner cannot rent their own listing, and a draft, paused, closed, or otherwise unavailable
  listing cannot be booked.
- A pickup on a disallowed weekday, a pickup that violates notice, dates outside the listing
  window, a blocked rental date, or a rental longer than the configured maximum is rejected.
- A return on the day before pickup is invalid. The return must be the same date or later; same-day
  return is treated as one rental day.
- A request for more units than are free on any occupied date is rejected. Two renters racing for
  the last unit cannot both succeed.
- A full or invalid handoff slot, out-of-area delivery address, unsupported delivery option, or
  missing required slot prevents checkout.
- If the renter leaves Checkout, the same session can be resumed while the hold is valid, or the
  renter can cancel/change the booking. When the hold expires, its units are released.
- If payment arrives after the booking hold has expired, the booking is not resurrected; the late
  payment is routed for refund.

## 3. Pickup, use, and return

After payment confirmation, the booking has a pickup leg and a return leg. A security hold may
need bank authorization before pickup; if the bank requires action, the renter must complete that
step before a pickup PIN can be issued.

### Pickup

1. The renter and owner use the scheduled pickup window (or choose windows later if the listing
   had no hours configured).
2. The renter, as the receiver, shows their pickup PIN. The owner, as the giver, enters it to
   record the handoff.
3. The renter can accept the item's condition or flag an issue with notes and evidence photos.

**Positive example:** The hold is authorized, both parties arrive in the selected pickup window,
the renter shows the PIN, and the owner verifies it. The booking moves into the rental period.

**Negative and recovery examples:**

- No authorized hold means no pickup PIN.
- The wrong party cannot issue or verify a PIN. Wrong attempts are limited; expired, replayed, or
  locked PINs are rejected. The parties can use the supported two-party fallback when the PIN
  flow cannot be completed.
- If neither party arrives, the handoff can be rescheduled. If it remains unresolved, the system
  reminds both parties and later marks the case unresolved for support; it does not silently mark
  the item returned or refund the booking.
- A no-show can be reported only after the handoff window and grace period, and only when the
  reporting party arrived. If both arrived, a no-show claim is rejected. The resulting refund and
  hold handling depend on which party missed the handoff and configured policy.

### Return

1. On the scheduled return date/window, the renter returns the item. The owner, as the receiver,
   shows the return PIN; the renter, as the giver, verifies it.
2. The owner completes the return review. Once accepted, the booking completes and the refundable
   hold is queued for release, unless a claim or other valid charge is still in progress.
3. If the renter is late, the booking can become overdue and configured late-fee rules may apply.
   If the owner misses the return handoff, the renter is not treated as late; the renter can choose
   a later return window and the unit remains reserved until returned.
4. An early return can free the remaining dates after the return is recorded. Any refund for
   unused rental days depends on the configured early-return policy.
5. A damage claim keeps the booking under review while the claim and renter response are handled.
   The declared item value is a cap, not an automatic claim payout.

**Positive example:** The renter and owner complete pickup, the renter uses the item continuously,
then returns it in a scheduled window. The renter verifies the owner's return PIN; the owner
completes review, and the hold release is queued.

**Negative examples:**

- An attempted return before the rental ends is handled through the early-return flow, not by
  changing the original booking dates in the browser.
- If the renter misses the return, the booking may remain overdue and late-fee rules may apply.
- If the owner misses the return, the renter can reschedule without being marked overdue; the
  stock remains unavailable until the later return is completed.
- A reported damage issue prevents the normal clean-completion path until it is resolved.

## 4. Auction participation

### Owner opens bidding

The owner opens bidding from a live listing, chooses dates and quantity that pass the same
availability, blocked-date, window, and pickup-start rules, and sets a starting bid within the
configured range. The auction is pickup-only. Creating an open auction reserves its chosen units
for those dates; ordinary bookings cannot consume those reserved units.

**Positive example:** A live listing has unreserved units on eligible dates. The owner opens an
auction for part of its inventory. The auction becomes visible, and the remaining unreserved
inventory can still be booked if enough units remain.

**Negative examples:**

- An unpublished listing cannot start an auction.
- Dates that are blocked, outside the listing window, too soon, too long, or already fully reserved
  are rejected.
- Delivery is not available on auction dates.
- An open auction or bids lock its terms; the owner cannot change the reserved dates or archive
  the listing until the auction is resolved.

### Renter bids and pays if selected

1. The renter signs in, completes onboarding, and bids a per-day amount while bidding is open.
   The current minimum, increment, per-bidder limit, and any configured floor/cap are supplied by
   server rules.
2. Placing a bid does not charge the renter. The owner cannot bid on their own auction.
3. A qualifying late bid may extend the close time, within configured extension limits and never
   beyond the pickup cutoff (24 hours before the first pickup). Once the cutoff is reached, no
   further extension happens and the auction closes on time.
4. At close, the highest eligible bid is offered the dates at that bid. Equal bids are ordered by
   earlier `placed_at`, then lower sequence number. A bid at or after the close time is rejected. The winner starts payment
   in Checkout during the offer window. Payment confirmation still requires the Stripe webhook.
5. If that offer expires unpaid, the next eligible bidder may receive an offer. If no eligible
   bidder pays, the auction becomes unsold and its reservation is released back to normal booking.
   A Book now action at the configured cap ends bidding immediately and creates the winner offer.

**Positive example:** Two eligible renters bid. The higher eligible bid wins at close, pays during
the offer window, and receives a confirmed pickup-only booking after the payment webhook.

**Negative and recovery examples:**

- A signed-out, not-onboarded, or owner bidder is rejected. A bid before the open time, after
  close, below the current minimum, above an enabled cap, or over the configured bid count is
  rejected without charging the bidder.
- An auction's reserved units count against overlapping ordinary booking requests. A renter may
  book another date or remaining units only if enough inventory is still free on every occupied
  date.
- If a winner does not pay, the offer lapses and the next eligible bidder gets their configured
  payment window. If no offer is paid, the reserved dates return to normal listing availability.

## Weekday and weekend example

Suppose an owner selects **Weekdays** in availability and publishes handoff hours through the
standard wizard:

- **Friday pickup -> Monday return:** The weekday rule accepts Friday as the pickup day. Monday
  also has a configured handoff window, so the renter can choose a return window and continue to
  checkout.
- **Friday pickup -> Saturday return:** The weekday rule does not reject the Saturday return date.
  However, standard wizard handoff hours were generated only for weekdays, so the Saturday return
  slot list is empty. When pickup hours are configured, the renter must select both self-handoff
  windows; the review page cannot continue without a valid return window. Thus the current
  end-to-end flow does **not** support the weekend return in this setup.
- **Any day selected with handoff hours on every day:** A Saturday return can proceed if a valid,
  unfilled Saturday return window is available.

This is a distinction between the database's **pickup weekday rule** and the booking flow's
**handoff-slot requirement**. The combined behavior is covered in
`supabase/tests/pickup-windows.test.ts`: the return date passes the weekday rule, but booking is
rejected with `pickup_slot_invalid` because no weekend return slot exists. If the intended product
policy is "weekday pickups, but weekend returns are okay," pickup-day availability and return
handoff hours need to be configured separately. Changing only the weekday check would not create a
weekend return slot.

## Overlap examples

Assume a listing has three identical units and no turnaround buffer:

- Renter A books two units from **Monday pickup to Wednesday return**. Those units are occupied
  Monday and Tuesday; Wednesday is the return date and is available for another pickup.
- Renter B requests two units from **Tuesday pickup to Thursday return**. Tuesday overlaps A's
  occupied dates, when only one unit remains. The request is rejected for insufficient inventory.
- If B requests one unit instead, the overlapping request can succeed. Availability is evaluated
  per occupied day, not by adding all bookings across the entire range.
- An owner-blocked Tuesday conflicts with either rental above because Tuesday is occupied. A
  block on Wednesday alone does not conflict with A's rental, because Wednesday is A's return date.
- An unexpired payment hold or an open auction consumes inventory just like a confirmed booking.
  An expired payment hold, cancelled booking, or resolved unsold auction releases its reservation.
- A configured turnaround buffer keeps units unavailable around the rental. This can prevent a
  next pickup on the return date even though that date is otherwise excluded from the rental.

## Source of truth and related tests

The database and server are authoritative for prices, dates, fees, availability, holds, bids,
auction offers, payment confirmation, and handoff state. The browser only collects choices and
formats server results. Relevant behavior is covered by:

- `supabase/tests/listing-wizard.test.ts` and `supabase/tests/listing-rules-v2.test.ts`
- `supabase/tests/bookings.test.ts` and `supabase/tests/pickup-windows.test.ts`
- `supabase/tests/auctions.test.ts`
- `supabase/tests/handoff.test.ts`, `supabase/tests/early-return.test.ts`,
  `supabase/tests/no-show-refunds.test.ts`, and `supabase/tests/unresolved-handoffs.test.ts`
- `e2e/listing.spec.ts`, `e2e/booking.spec.ts`, `e2e/auction.spec.ts`, and `e2e/handoff.spec.ts`

The weekend-return limitation above is verified current behavior and remains a product policy
question; `supabase/tests/pickup-windows.test.ts` covers weekday-only availability with a weekend
return request.

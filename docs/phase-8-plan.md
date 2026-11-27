# Phase 8 plan: handoff, deposit hold, messaging, notifications

Every timing, limit and fee is a `platform_config` key. Rules live in `SECURITY DEFINER` functions using `now()` and `auth.uid()`. Times are stored in UTC and shown in the listing's timezone.

## 8a: Windows, handoff, deposit hold

### Booking states
New `booking_status` values: `ready`, `in_progress`, `return_due`, `overdue`, `owner_review`, `completed`, `no_show`. Allowed transitions:
- `confirmed → ready`: the hold is authorized.
- `ready → in_progress`: the pickup leg is done. With installation, the renter also confirms "Set up and working", or the flag window lapses.
- `in_progress → return_due`: cron, when the return window opens.
- `return_due → overdue`: cron, at return window end + grace.
- `return_due | overdue → owner_review`: the return leg is done.
- `owner_review → completed`: the review window ends with no damage report, or the owner marks it OK.
- `confirmed | ready → no_show` (`no_show_party`) or `cancelled`.

Damage keeps the booking in `owner_review` with `damage_reported_at` set (capture is Phase 9).

### Config
- **Windows:** `pickup_window_minutes` (60), `default_listing_timezone` (`America/Chicago`), `max_rental_days`, `window_autoassign_hours` (24).
- **Early return:** `early_return_refund_enabled` (off; any refund logic is Phase 9).
- **Hold:** `hold_lead_hours` (24), `hold_action_deadline_hours`, `hold_reminder_hours` ([24, 6]), `hold_renew_margin_hours`, `hold_missed_outcome` (`renter_no_show`).
- **Handoff:** `handoff_grace_minutes` (15), `pin_attempt_limit` (5), `pin_expiry_grace_minutes`, `condition_flag_minutes` (15), `owner_review_hours` (24), `reschedule_response_hours`, `overdue_reminder_hours`, `handoff_photo_min/max`.

### Tables
- **`listings.timezone`:** new column, defaults from config.
- **`listing_pickup_hours`:** `weekday`, `open_time`, `close_time`, `capacity`. The owner sets these in the wizard. Capacity is handoffs per window across all units; unit availability stays governed by listing quantity.
- **`pickup_slot_reservations`:** `listing_id`, `slot_start` (UTC), `booking_id`, `leg`. A capacity check runs under lock, reusing the delivery-window pattern.
- **`booking_holds`:** `payment_intent_id`, `amount_cents`, `status` (pending, requires_action, authorized, released, failed, replaced), `extended` (bool), `capture_before`, `action_deadline`, `replaces_id`. One live hold per booking.
- **`booking_legs`:** `leg` (pickup, return), `mode` (self, delivery), `giver_id`, `receiver_id`, `traveler_id`, window, `status` (scheduled, en_route, arrived, completed, missed), timestamps, `completed_via` (pin, fallback).
- **`handoff_pins`:** `pin_hash` (an HMAC keyed by a Vault secret and the leg id), `expires_at` (window end + grace), `attempts`, `used_at`. Issuing a new PIN voids the old one.
- **`condition_reports` and `condition_photos`:** kinds are pickup_condition, renter_accept, renter_flag, return_review, damage, fallback and overdue. Photos go in a private `handoff-photos` bucket that only the two parties can read.
- **`bookings.needs_windows_at`:** set on existing confirmed bookings that have no windows.
- **`early_returns`:** `requested_by`, `returned_at`, `freed_from_date`. Recording one frees the units for the remaining days.
- **`booking_legs.owner_missed_at`:** set when the owner misses the return pickup.
- **`reschedule_proposals`** and **`booking_events`** (an append-only timeline, read by 8b).

**Roles:** the receiver shows the PIN and the giver enters it. At pickup the renter shows; at return the owner shows. With delivery the owner travels and taps "On my way" and "I've arrived".

### Functions
- **Client:**
  - Windows: `pickup_slots(listing, date)`
  - Handoff: `get_handoff_state`, `mark_on_my_way`, `mark_arrived`, `issue_handoff_pin` (only to the receiver, only while a hold is authorized), `verify_handoff_pin`, `confirm_handoff_fallback`
  - Condition: `submit_condition_report`, `respond_condition`, `confirm_installation`
  - Problems: `report_no_show`, `report_overdue`
  - Reschedule and early return: `propose_reschedule`, `respond_reschedule`, `request_early_return`, `record_early_return`
  - Windows for existing bookings: `choose_booking_windows`
  - Review: `complete_owner_review`, `report_damage`
- **Service role:** `hold_candidates`, `record_hold_result`, `hold_renewal_candidates`, `hold_release_candidates`, `hold_reminder_candidates`, `advance_booking_states`, `expire_reschedules`, `autoassign_windows`.
- **Changed:** booking creation and auction pay take `pickup_slot` and `return_slot` and reject full or closed slots. `max_rental_days` is enforced.

### Deposit hold
- **Placing it:** cron places the hold `hold_lead_hours` before the pickup window. It is a manual-capture, off-session PaymentIntent on the card saved at checkout, with `request_extended_authorization: if_available`. The idempotency key is `hold:<booking>:<n>`. If the window is already closer than the lead time, the hold is placed at confirmation.
- **Bank asks for confirmation:** the hold goes to `requires_action`, and the renter gets `/bookings/[id]/hold`. Reminders go out at 24h, 6h and at the deadline. A missed deadline means a renter no-show. No hold, no PIN.
- **Long rentals:**
  - If extended authorization is granted, `capture_before` comes from Stripe.
  - Otherwise cron renews before `capture_before − margin`: it places the new hold, then cancels the old one.
  - If renewal fails, both parties are notified and the owner can request an early return.
- **Release:** after `owner_review_hours` with no damage report, on an owner no-show, or on cancellation. If damage is reported, the hold is kept and renewed.
- **Webhook:** `amount_capturable_updated`, `requires_action`, `payment_failed` and `canceled`, all through `apply_stripe_event`.

### Missed windows and late returns
- **Who can report:** a party who tapped "I've arrived" during the window, after window end + grace.
- **Owner didn't show:** full refund through the existing refund path, and the hold is released.
- **Renter didn't show:**
  - Kept: the rental and the service fee. The owner also keeps the actual fee for the delivery leg they attempted.
  - Refunded: protection, installation and the unused return leg.
  - Tax is refunded only on the refunded items. I'll add a note to api-gaps `tax-review` in 8a.
- **Neither arrived:** the leg becomes `missed` and both sides get a reschedule prompt.
- **Reschedule:** either side proposes an open slot. If the other side doesn't accept by `respond_by`, the original stands. Accepting reissues the PIN and moves the hold timing.
- **Overdue:** the renter gets reminders every `overdue_reminder_hours`. The owner can file a report. Late fees are Phase 9.
- **Owner misses the return pickup:**
  - Who reports: the renter, after window end + grace.
  - The renter keeps the item. They are never charged extra days and are never moved to `overdue`.
  - The renter picks a new return window from the open windows.
  - The return-leg delivery fee is refunded.
  - The hold stays (renewed if needed). It is tagged `owner_missed_at`, so Phase 9 cannot use it for lateness the owner caused.
- **Early return:** no refund for unused days while `early_return_refund_enabled` is off.
- **Existing bookings without windows:**
  - The migration sets `needs_windows_at` and the renter is prompted to pick pickup and return windows.
  - If none are chosen by `window_autoassign_hours` before start, cron assigns the first open windows and notifies both parties.

### Screens
- **Wizard handoff step:** pickup hours, capacity and timezone.
- **Review page and auction pay dialog:** pickup and return slot pickers. The same picker serves the "needs windows" prompt on `/bookings/[id]` and the dashboard banner.
- **`/bookings/[id]` handoff panel:** a timeline and the actions for the viewer's role.
- **PIN screen:** 6 digits and a QR code. The giver types the PIN or scans it (`BarcodeDetector`).
- **Condition and review:** photo capture, renter accept/flag countdown, owner damage form.
- **Problems:** no-show and overdue dialogs, reschedule sheet, early-return request.
- **`/bookings/[id]/hold`:** card confirmation (Stripe.js).

### Edge cases
- **PINs:** too many attempts, expired, or replayed.
- **Holds and refunds:** a hold succeeds after cancellation (release it); a renewal races a release; a no-show refund races a hold placement.
- **Windows:** the slot fills during checkout; a booking's window is less than `hold_lead_hours` away; no open window exists when cron auto-assigns (notify both parties, keep the booking flagged).
- **Owner-missed return:** the new return window falls after the original end date. Those days stay booked, but they are never charged or counted as late.
- **Other:** both sides use the fallback at once; client clocks are never trusted.

### Tests (8a)
- **Supabase:** `supabase/tests/pickup-windows.test.ts`, `booking-states.test.ts`, `handoff.test.ts`, `holds.test.ts`, `no-show-refunds.test.ts`, `early-return.test.ts`, `window-backfill.test.ts`
- **Unit:** `src/lib/payments/holds.test.ts`, `src/lib/payments/no-show-refund.test.ts`
- **Routes:** `src/app/api/cron/holds/route.test.ts`, `src/app/api/cron/handoffs/route.test.ts`, `src/app/api/bookings/[id]/legs/routes.test.ts`, `src/app/api/stripe/webhook/route.test.ts` (new cases)
- **E2e:** `e2e/handoff.spec.ts`, plus slot-picker cases in `e2e/booking.spec.ts` and `e2e/owner-wizard.spec.ts`

## 8b: Messaging and notifications

### Tables
- **Messaging:** `message_threads` (one per booking), `messages` (`sender_id`, `body`, `redacted`), `message_reads`, `message_reports`.
- **`notification_types`:** columns `critical`, `default_in_app` and `default_email`. Critical email types:
  - hold needs confirmation
  - day-before handoff reminder
  - no-show outcomes
  - damage reported
  - booking cancelled or refunded
  - return overdue

  Everything else is in-app only.
- **`notifications`:** `user_id`, `type`, `booking_id`, `payload`, `read_at`.
- **`notification_preferences`:** critical email can't be turned off.

### Functions
- `send_message`: checks the sender is on the booking, applies a rate limit, and redacts phone numbers.
- `list_messages`, `mark_thread_read`, `report_message`, `mark_notifications_read`, `get_viewer_unread`.
- `notify`: fired from `booking_events`. It queues critical email in the existing `notification_emails` quota.

Role labels come from the booking. Phone numbers are never returned.

### Routes
- `GET/POST /api/bookings/:id/messages`
- `POST /api/messages/:id/report`
- `GET /api/me/summary` (closes the `viewer-summary` gap)
- `GET/PATCH /api/me/notifications`
- `GET/PUT /api/me/notification-preferences`

### Screens
- `/bookings/[id]/messages` (Realtime under RLS)
- `/notifications`
- Notification preferences on the account page
- Header counts, updated through Realtime

### Tests (8b)
- **Supabase:** `supabase/tests/messaging.test.ts`, `supabase/tests/notifications.test.ts`
- **Unit:** `src/lib/messaging/redact.test.ts`
- **Routes:** `src/app/api/me/summary/route.test.ts`
- **E2e:** `e2e/messaging.spec.ts`, `e2e/notifications.spec.ts`

## Open questions
None. All decisions are recorded above.

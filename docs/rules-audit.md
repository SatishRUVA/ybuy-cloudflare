# Listing and rental rules audit

Audit of [`listing-rules.md`](./listing-rules.md) and
[`owner-renter-rental-auction-flows.md`](./flow/owner-renter-rental-auction-flows.md), treated as
the 2026-12-04 specification. Database behavior is authoritative. References below are repository
paths and 1-based line numbers.

## Status key and execution

- **Built + tested**: enforcing code and a focused automated test exist.
- **Built, untested**: enforcing code exists; no focused test was found.
- **Docs only (code differs)**: the documented behavior is not enforced as written.
- **Missing**: neither enforcement nor a focused test was found.

The local concurrency script passed against local Supabase: 3 units booked and 9 requests rejected;
one of 8 simultaneous bids accepted; the Book now/close-window race produced exactly one offer;
and the PIN race counted 5 failed attempts and completed exactly one handoff.
`pnpm q:unit:file supabase/tests/listing-wizard.test.ts` passes all 27 cases, including the
configured 99% discount cap. The generated `handoff_pin_key` remained only in local Supabase Vault.

Checklist status counts: **Built + tested 127; Built, untested 7; Docs only (code differs) 0;
Missing 0** (134 rows).

## Follow-up verification

The counts describe the local source with the new forward migrations; they do not establish the
state of any deployed database. `20261226120000_config_engine.sql:495` overwrote quote inputs
previously patched by `20261219120100_listing_rules_v2.sql:583`: the booking-rule result,
weekly/monthly tiers, round-trip flag and delivery fee were lost. The earlier
`20261224120000_quote_policy_config.sql` replacement had already dropped those listing-rule
fields; the final config-engine replacement kept its cancellation and hold-lead policy fields
and added the delivery flag and fee-maximum field. The local
`20270105120000_restore_quote_inputs.sql` restores those values while retaining the flag and
config fields. If the overwritten definition is deployed without the restore, quote estimates
can omit discounts and weekday/window validation and misprice or reject round-trip delivery;
booking-time database validation remains separate. Deployment state was not queried.

The balance start lease and expired-session recovery are in
`20270105120100_balance_checkout_lease.sql`; the real local two-connection race returned one
creation lease and one `in_progress`. The UI retries once; a paid prior session is never replaced.
`20270105120200_restore_handoff_dashboard_fields.sql` restores `needsWindows` and the owner
dashboard's live/terminal statuses overwritten by `20261228120000_reference_numbers.sql`.

Other overwritten-function findings: `20270101130002_config_payment_minutes.sql` removed
`environment` and `featureFlags` from `get_app_config`; an earlier replacement also omitted
`features.aiListingDraft`. The new forward migration `20270106120000_restore_app_config_flags.sql`
restores them, `AppConfigSchema` requires them, and the migration-backed config test parses the
entire app schema. The listing form does not read `aiListingDraft`; the backend still enforces the
feature flag. Missing keys did not itself switch off AI drafting, but the now-required config
contract returns an error until this migration is applied with the code.
`staff_payout_retry` still collapses `reason_or_code_required` and `not_failed` into
`invalid_retry`; neither the staff UI nor tests branch on those error codes, so restoring them is
a product/API decision. The UI's success status type now matches SQL's `failed` response.
`create_booking`, `place_bid`, `auction_start_payment` and `staff_search` delegate to renamed
earlier implementations; literal-only comparisons incorrectly suggest their delegated
checks/fields were lost.
The inventory identified 78 directly redefined signatures; dynamic `pg_get_functiondef` patches,
renames, overloaded signatures and changed predicates require further semantic review, so this is
not a completed comparison of every function. Other literal differences inspected include
`booking_holds_stock` replacing explicit booking statuses in availability/slot functions;
refund, tax, charge-fee and earnings wrappers delegating to newer helpers; and `listing_publish`
removing payout-required and internal-tier responses as specified by listing rules.

Main-baseline test corrections: damage-claim and dispute tests now assert anon and authenticated
are denied while service-role access reaches the function, as granted by
`20261215120000_service_role_grants.sql:8`. The listing-detail fixture declares a 20,000-cent item
value and expects `hold_for_item_value(20000)` rather than a stale fixed hold. No hold logic changed.
The branch-only hardening failure was a missing reviewed allowlist entry for public feature-state
functions; unresolved-handoff failure was the dashboard overwrite above.

After a clean local reset, `pnpm test:db` passed all 554 tests across 57 files. `pnpm q:unit`
finished with 1,065 passed, one owner pause-route failure (expected 409, received 422), and two
Vitest worker-start timeouts for portal tests. The three portal tests pass individually on this
branch; their files and portal source folder are absent from main, so main-baseline comparison
and a definitive load-only classification are unavailable. The owner pause mismatch fails alone
on both branch and main and is pre-existing: the route documents 409, while unchanged
`OwnerListingError.status` maps it to 422. `pnpm q:types` and `pnpm q:lint` passed.

## Checklist: `listing-rules.md`

| Spec item (source line) | Enforcing code | Test evidence | Status |
|---|---|---|---|
| Prototype and source-of-truth flow (15-18) | `src/components/owner/*`; server rules in `supabase/migrations/20261202120000_owner_listings.sql` | `supabase/tests/listing-wizard.test.ts` | Built + tested |
| Photos, cover, and AI draft/edit flow (21-27) | `src/components/owner/step-item.tsx`; owner listing APIs | `supabase/tests/listing-photos-storage.test.ts`; AI route tests | Built + tested |
| Daily price, discounts, quantity and availability wizard (29-32) | `supabase/migrations/20261202120000_owner_listings.sql`; `20261219120100_listing_rules_v2.sql` | `supabase/tests/listing-wizard.test.ts` (27 passing, including 99% cap) | Built + tested |
| Bidding is only offered after publish (34-36) | `supabase/migrations/20261129120000_auctions.sql`; `20261202120000_owner_listings.sql` | `supabase/tests/auctions.test.ts` | Built + tested |
| Rental duration 1-30 days (42) | `supabase/migrations/20261126170200_rental_day_counting.sql:9`; `20261219120100_listing_rules_v2.sql` | `supabase/tests/bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Weekly discount threshold (43) | `supabase/migrations/20261202120000_owner_listings.sql`; quote engine | `supabase/tests/pricing-config.test.ts`; `listing-wizard.test.ts` | Built + tested |
| Monthly discount threshold (44) | Same quote/config path | `supabase/tests/pricing-config.test.ts`; `listing-wizard.test.ts` | Built + tested |
| Discount bounds and monthly >= weekly (45) | `supabase/migrations/20270103120100_discount_config_validation.sql`; owner listing validation | `supabase/tests/listing-wizard.test.ts` (27 passing, including 99% cap) | Built + tested |
| Suggested price is hint, not a restriction (46) | `src/components/owner/step-pricing.tsx`; server accepts owner-entered price | `supabase/tests/listing-wizard.test.ts` | Built + tested |
| Refundable hold amount and per-unit scaling (47) | `supabase/migrations/20261204120100_handoff.sql`; `20261209120000_late_fees_damage_claims.sql` | `supabase/tests/holds.test.ts`; `damage-claims.test.ts` | Built + tested |
| Billable-day formula, including same-day rental (51) | `src/lib/dates/range.ts:39`; `src/lib/quote/engine.ts:62`; SQL `rental_last_day` | `supabase/tests/bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Occupied-date formula and `last_day` snapshot (52-53) | `supabase/migrations/20261126170200_rental_day_counting.sql:9`; booking creation | `supabase/tests/bookings.test.ts`; `auctions.test.ts` | Built + tested |
| Return date free absent turnaround (54-55) | `rental_last_day`; inventory views | `supabase/tests/bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Pricing, discounts, inventory, blocks, turnaround and max length share date rules; early-return exception (56) | Standard interval uses `max(1,end-start)` and `rental_last_day`; early refund uses a separate remaining-day proration in `supabase/migrations/20261209120000_late_fees_damage_claims.sql:1245-1288` | `supabase/tests/early-return.test.ts`; `bookings.test.ts` | Built + tested |
| Same-day example (61) | Shared quote and SQL date functions | `supabase/tests/bookings.test.ts` | Built + tested |
| Pickup-to-next-day example (62) | Shared quote and SQL date functions | `supabase/tests/bookings.test.ts` | Built + tested |
| Two-day/occupied-date example (63) | Shared quote and SQL date functions | `supabase/tests/bookings.test.ts` | Built + tested |
| Discounts replace generic tiers; service fee added and owner gets listed price (65-67) | Quote service and `create_booking` snapshot | `supabase/tests/pricing-config.test.ts`; `payments.test.ts` | Built + tested |
| Booking stores quote; config changes do not mutate existing booking/auction (69) | `src/lib/booking/service.ts:99-114`; `supabase/migrations/20261129120000_auctions.sql` | `supabase/tests/bookings.test.ts`; `auctions.test.ts` | Built + tested |
| Checkout charges rental/fees/services/tax; no deposit charge (79) | `supabase/migrations/20261128120000_payments.sql`; Checkout snapshot in `src/lib/payments/checkout.ts` | `supabase/tests/payments.test.ts`; `holds.test.ts` | Built + tested |
| Hold authorization lead time and manual capture (80) | `supabase/migrations/20261204120100_handoff.sql`; cron hold route | `supabase/tests/holds.test.ts` | Built + tested |
| Required action, reminders and attempt limit before PIN (81) | `supabase/migrations/20261204120100_handoff.sql`; `/api/cron/holds` | `supabase/tests/holds.test.ts`; `handoff.test.ts` | Built + tested |
| Missed authorization outcome and no PIN (82) | Handoff state and hold expiry functions | `supabase/tests/holds.test.ts`; `handoff.test.ts` | Built + tested |
| Renew authorization for long rentals (83) | Hold renewal worker and replacement authorization | `supabase/tests/holds.test.ts` | Built + tested |
| Release after accepted return (84) | Return review queues release; hold worker releases it | `supabase/tests/holds.test.ts`; `handoff.test.ts` | Built + tested |
| Open claim prevents release; settlement/capture policy (85) | `supabase/migrations/20261209120000_late_fees_damage_claims.sql:185-205,1167-1189` | `supabase/tests/damage-claims.test.ts`; `holds.test.ts` | Built + tested |
| Hold operations use idempotency keys (87) | Hold/payment intent idempotency records | `supabase/tests/holds.test.ts`; `payments.test.ts` | Built + tested |
| Listing opening date (93) | `listing_booking_rule_error` and listing window config | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Furthest opening date (94) | Listing window validation/config | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Listing open duration (95) | Listing window validation/config | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Notice choices (96) | Listing notice config and server validation | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Same-day lead time (97) | `listing_booking_rule_error` | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Weekdays gate pickup/start date (98, 103-106) | `listing_booking_rule_error` in `supabase/migrations/20261219120100_listing_rules_v2.sql` | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Blocked-date limits and inclusive conflicts (99, 103-106) | Owner block validation and `rental_last_day` conflict checks | `supabase/tests/listing-wizard.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Window starts on open date; notice is separate (101) | Listing window and notice validations | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Rental must fit in window; unavailable discounts called out (103-106) | `listing_booking_rule_error`; quote discounts | `supabase/tests/listing-rules-v2.test.ts`; pricing tests | Built + tested |
| Future listings visible with available-from date (111) | Search/listing projection | `supabase/tests/search.test.ts`; `listing-detail.test.ts` | Built + tested |
| Listing close, reminder and reopen without affecting bookings (113-115) | `listing_window_jobs` in `20261219120100_listing_rules_v2.sql` | No focused cron integration test found | Built, untested |
| Handoff presets and time zone (121) | `supabase/migrations/20261204120100_handoff.sql`; owner wizard | `supabase/tests/pickup-windows.test.ts`; `handoff.test.ts` | Built + tested |
| Pickup slot length (122) | Pickup grid SQL | `supabase/tests/pickup-windows.test.ts` | Built + tested |
| Delivery slot length (123) | Delivery leg/window SQL | `supabase/tests/pickup-windows.test.ts` | Built + tested |
| Slot capacity and configured maximum (124) | Slot capacity checks | `supabase/tests/pickup-windows.test.ts` | Built + tested |
| Turnaround days (125) | `supabase/migrations/20261219120100_listing_rules_v2.sql:389-459` | `supabase/tests/listing-rules-v2.test.ts` | Built + tested |
| Delivery both ways and one fee (126) | Booking quote and both delivery legs | `supabase/tests/bookings.test.ts`; `pickup-windows.test.ts` | Built + tested |
| Delivery radius limits (127) | Server address/radius validation | `supabase/tests/bookings.test.ts` | Built + tested |
| Setup requires delivery and has configured fee (128) | Owner listing validation and quote service | `supabase/tests/listing-wizard.test.ts`; `bookings.test.ts` | Built + tested |
| Neighborhood-only before booking; exact-address boundary (132) | Private address RLS; live paid booking detail in `supabase/migrations/20270104120000_payment_auction_privacy_regressions.sql` | `supabase/tests/listings-rls.test.ts`; `supabase/tests/dashboards.test.ts` (confirmed, ready, other user, anon) | Built + tested |
| Auction date range and duration (137) | `create_auction` validations | `supabase/tests/auctions.test.ts` | Built + tested |
| Earliest auction start (138) | `create_auction` and config | `supabase/tests/auctions.test.ts` | Built + tested |
| Per-day bid unit (139) | Bid quote and auction model | `supabase/tests/auctions.test.ts` | Built + tested |
| Bid floor (140) | `place_bid` and configuration | `supabase/tests/auctions.test.ts` | Built + tested |
| Book now cap and immediate close (141) | `place_bid` immediately creates an offer at the configured cap; auction row lock serializes bids | `supabase/tests/auctions.test.ts`; `scripts/db/booking-concurrency.mjs` races Book now with a close-window bid | Built + tested |
| Owner minimum bid range (142) | Auction creation validation | `supabase/tests/auctions.test.ts` | Built + tested |
| Minimum increment (143) | `place_bid` | `supabase/tests/auctions.test.ts` | Built + tested |
| Anti-sniping extension and cap (144-145) | Auction bid function and pickup cutoff | `supabase/tests/auctions.test.ts` | Built + tested |
| Reject bid at `now() >= ends_at` (146) | `place_bid` in `20261129120000_auctions.sql` | `supabase/tests/auctions.test.ts` (expired close boundary); `scripts/db/booking-concurrency.mjs` (concurrent close-window calls) | Built + tested |
| Tie order amount desc, `placed_at`, `seq` (147) | `auction_next_candidate` at `supabase/migrations/20261129120000_auctions.sql:270-282` | `supabase/tests/auctions.test.ts` forces earlier `placed_at` and exact timestamp tie resolved by `seq` | Built + tested |
| Bid does not charge or authorize card (148) | Bid RPC has no payment call | `supabase/tests/auctions.test.ts` | Built + tested |
| Winner offered and webhook confirms (149) | Auction offer + Stripe webhook handlers | `supabase/tests/auctions.test.ts`; `payments.test.ts` | Built + tested |
| Unpaid winner advances to next bidder (150) | `auction_offer_next` / offer worker | `supabase/tests/auctions.test.ts` | Built + tested |
| Offer/payment deadline and cutoff constraints (151) | `supabase/migrations/20261130120000_auction_payment_window.sql:88-100,164-180` | `supabase/tests/auctions.test.ts` | Built + tested |
| No-bid auction returns to normal price/availability (152) | Auction close function releases reservation | `supabase/tests/auctions.test.ts` | Built + tested |
| Auctions pickup-only (153) | Auction creation and booking quote | `supabase/tests/auctions.test.ts` | Built + tested |
| Owner display and bid preview (155-157) | Owner auction UI and auction state RPC | `supabase/tests/auctions.test.ts`; no focused UI test found | Built, untested |
| Publish does not require payout setup; earnings held (161-163) | Listing publish and payout ledger | `supabase/tests/listing-wizard.test.ts`; `payouts.test.ts` | Built + tested |
| Review and maximum value behavior without revealing internal tiers (164-165) | `listing_publish`/`approve_listing` and owner UI | `supabase/tests/listing-wizard.test.ts` | Built + tested |
| Bidding opens only on live listing (167) | `create_auction` status guard | `supabase/tests/auctions.test.ts` | Built + tested |
| Auction payment decision (171-173) | Checkout/webhook and offer worker | `supabase/tests/auctions.test.ts`; `payments.test.ts` | Built + tested |
| Shared rental-day decision (175) | SQL date function and TS quote helpers | `supabase/tests/bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Suggested rate and tax policy questions (179-180) | Suggested-rate UI; tax service/config | `pricing-config.test.ts`; tax tests | Built + tested |
| Cancellation, no-show and claims policy numbers (181-182) | Configurable cancellation/no-show/claim paths; human policy still open | cancellation/no-show/damage claim tests | Built, untested |
| Weekend return policy question (183) | Pickup weekday check plus independently required handoff slot | `listing-rules-v2.test.ts`; no weekday-only/weekend-return end-to-end test | Built, untested |

## Checklist: owner/renter/auction flows

| Spec item (source line) | Enforcing code | Test evidence | Status |
|---|---|---|---|
| One account can own and rent; mode switch changes UI only (10-11) | Auth user and role-specific dashboard queries | `supabase/tests/rls.test.ts`; `dashboards.test.ts` | Built + tested |
| Continuous rental, same-day one day, occupied dates (12-14) | Date helpers and SQL function | `bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Weekday validates pickup, not return (15-16) | `listing_booking_rule_error` | `listing-rules-v2.test.ts` | Built + tested |
| Pickup and return each need valid windows; wizard only creates selected weekdays (17-20) | `step-handoff.tsx`; `listing_pickup_grid` | `supabase/tests/pickup-windows.test.ts` (weekday-only weekend return has no slot) | Built + tested |
| Owner blocks inclusive; only occupied-date intersection conflicts (22-23) | Block conflict query using `rental_last_day` | `listing-rules-v2.test.ts`; `bookings.test.ts` | Built + tested |
| Availability per unit/day; bookings, holds and auctions reserve; turnaround applies (24-26) | `listing_units_available` and listing availability checks | `bookings.test.ts`; `holds.test.ts`; `auctions.test.ts` | Built + tested |
| UI calendar/quote advisory; server rechecks and locks pricing row (27-30) | `create_booking` lock at `20261204120100_handoff.sql:720-739`; `create_auction` lock at `20261129120000_auctions.sql:375-379` | `scripts/db/booking-concurrency.mjs` (booking contention; Book now/close-window race passed locally) | Built + tested |
| Checkout payment distinct from later hold (31-32) | Payments and hold lifecycle | `payments.test.ts`; `holds.test.ts` | Built + tested |
| Owner draft, photos and cover (36-38) | Owner listing APIs and photo storage | `listing-wizard.test.ts`; `listing-photos-storage.test.ts` | Built + tested |
| Category/item value private (39-40) | Listing validation and private value fields | `listing-wizard.test.ts`; `listings-rls.test.ts` | Built + tested |
| Daily rate, units, discounts (41-42) | Pricing/owner listing RPCs | `listing-wizard.test.ts`; pricing tests | Built + tested |
| Opening window, weekdays, notice and blocks (43-45) | Listing rule validation | `listing-rules-v2.test.ts`; `listing-wizard.test.ts` | Built + tested |
| Time zone, private address, hours, delivery/setup (46-49) | Handoff listing APIs and address RLS | `pickup-windows.test.ts`; `listings-rls.test.ts` | Built + tested |
| Publish review and payout readiness (50-52) | `listing_publish`; payout ledger | `listing-wizard.test.ts`; `payouts.test.ts` | Built + tested |
| Bidding configured after live (53-55) | `create_auction` | `auctions.test.ts` | Built + tested |
| Owner positive listing path (56-61) | Listing draft/publish and availability paths | `listing-wizard.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Owner negative: incomplete draft and invalid date/window/weekday/block/hours/category (63-65) | Owner listing validation | `listing-wizard.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Owner negative: value maximum/review band and hidden limits (66-67) | Publish/review functions and owner response | `listing-wizard.test.ts` | Built + tested |
| Owner negative: publish without payout setup; earnings held (68-69) | Publish plus payout ledger | `listing-wizard.test.ts`; `payouts.test.ts` | Built + tested |
| Post-publish edits protect commitments and active auction terms (70-74) | Listing edit guards in `20261202120000_owner_listings.sql`; auction guards | `listing-wizard.test.ts`; `auctions.test.ts` | Built + tested |
| Renter selects valid pickup/return and dates (78-80) | Quote + `create_booking` validation | `bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Quantity and pickup/return/delivery windows (81-85) | Availability and slot RPCs | `bookings.test.ts`; `pickup-windows.test.ts` | Built + tested |
| Quote components and separate hold (86-88) | Quote service and booking snapshot | `pricing-config.test.ts`; `payments.test.ts` | Built + tested |
| Server recheck, pending booking and payment hold (89-91) | Booking service and `create_booking` | `bookings.test.ts`; `payments.test.ts` | Built + tested |
| Webhook-only confirmation, event dedupe and exact address (92-96) | Stripe webhook functions and live paid renter detail RPC | `payments.test.ts`; `dashboards.test.ts` (confirmed, ready, other user, anon) | Built + tested |
| Renter positive direct booking (98-102) | Quote, booking, checkout, webhook | `bookings.test.ts`; `payments.test.ts` | Built + tested |
| Renter negative: own listing and non-live listing (104-105) | `create_booking` authorization/status guard | `bookings.test.ts` | Built + tested |
| Renter negative: pickup weekday, notice, window, blocked date, max duration (106-107) | Listing booking rules | `listing-rules-v2.test.ts`; `bookings.test.ts` | Built + tested |
| Invalid return-before-pickup and same-day behavior (108-109) | Date-range validation | `bookings.test.ts` | Built + tested |
| Insufficient units and racing requests (110-111) | Pricing row lock and availability query | `scripts/db/booking-concurrency.mjs`; `bookings.test.ts` | Built + tested |
| Full slot, invalid address, delivery, missing slot (112-113) | Handoff/address/quote guards | `pickup-windows.test.ts`; `bookings.test.ts` | Built + tested |
| Checkout abandonment and release/retry behavior (114-115) | Checkout session expiry and stale booking job | `payments.test.ts`; `bookings.test.ts` | Built + tested |
| Late payment after expiry routed to refund (116-117) | Webhook late-payment path | `payments.test.ts`; `refunds-multi.test.ts` | Built + tested |
| Pickup hold, PIN roles, condition report (119-135) | Handoff state/PIN functions and condition APIs | `holds.test.ts`; `handoff.test.ts` | Built + tested |
| Pickup negative/recovery: no hold, wrong/expired/replay PIN, fallback (138-141) | Handoff/PIN RPCs | `handoff.test.ts`; PIN portion of concurrency script blocked by missing local Vault key | Built + tested |
| Unresolved handoff and reminders (142-143) | `handoff-states` and notification jobs | `unresolved-handoffs.test.ts`; no cron/pg_net integration test | Built, untested |
| No-show timing/arrival and policy outcome (145-147) | No-show RPC and policy config | `no-show-refunds.test.ts`; policy decisions remain open | Built + tested |
| Return PIN and accepted review releases hold (151-154) | Handoff return and hold release worker | `handoff.test.ts`; `holds.test.ts` | Built + tested |
| Late return and owner-missed return (155-157) | Overdue and late-fee rules | `late-fees.test.ts`; `handoff.test.ts` | Built + tested |
| Early return frees dates; refund follows config (158-160) | `record_early_return` and `booking_early_return_refund_cents` | `early-return.test.ts` | Built + tested |
| Damage claim holds booking and item value is cap (160-161) | Damage claim settlement and hold capture cap | `damage-claims.test.ts`; `holds.test.ts` | Built + tested |
| Early/late return, missed return and claim negative examples (169-174) | Early-return, overdue, owner-missed and claim state functions | `early-return.test.ts`; `late-fees.test.ts`; `damage-claims.test.ts` | Built + tested |
| Auction owner eligibility, reservation and pickup-only (178-188) | `create_auction` and availability query | `auctions.test.ts` | Built + tested |
| Auction negative: unpublished, unavailable dates, delivery, locked terms (191-196) | Auction RPC guards | `auctions.test.ts` | Built + tested |
| Bid eligibility, onboarding, owner exclusion and no immediate charge (200-203) | `place_bid` | `auctions.test.ts` | Built + tested |
| Anti-sniping limits and pickup cutoff (204-206) | Auction extension function | `auctions.test.ts` | Built + tested |
| Winner ordering and close boundary (207-209) | `auction_next_candidate`; `place_bid` | `supabase/tests/auctions.test.ts` (earlier timestamp, seq tie, expired close); `scripts/db/booking-concurrency.mjs` | Built + tested |
| Next bidder must skip suspended/ineligible accounts (210-211, 225-227) | `auction_next_candidate` and `auction_advance` check current account eligibility and log skipped bidders | `supabase/tests/auctions.test.ts` (suspended top bidder advances to next) | Built + tested |
| Auction positive winner/payment path (212-217) | Offer creation and Stripe checkout/webhook | `auctions.test.ts`; `payments.test.ts` | Built + tested |
| Auction negative: rejected bidder/bid and no charge (219-221) | `place_bid` | `auctions.test.ts` | Built + tested |
| Overlap with auction inventory (222-224) | Availability query includes auction reservations | `auctions.test.ts`; `bookings.test.ts` | Built + tested |
| Unpaid offer and all-unpaid release (225-227) | Offer worker marks unsold/releases reservation | `auctions.test.ts` | Built + tested |
| Friday-to-Monday return example (233-235) | Weekday rule and generated handoff slots | `listing-rules-v2.test.ts`; `pickup-windows.test.ts` | Built + tested |
| Friday-to-Saturday weekday-only negative example (236-240) | Weekday rule permits return date, but generated slots omit weekend and booking requires return window | `supabase/tests/pickup-windows.test.ts` asserts empty weekend slots and `pickup_slot_invalid` | Built + tested |
| All-week handoff slots allow weekend return (241-243) | Pickup-grid slot query and handoff validation | `pickup-windows.test.ts` | Built, untested |
| Overlap: two units booked Mon-Wed, occupied Mon/Tue (253-254) | Per-date inventory view | `bookings.test.ts`; `listing-rules-v2.test.ts` | Built + tested |
| Overlap: insufficient Tuesday units reject second request (255-256) | Availability query and booking lock | `bookings.test.ts`; concurrency script | Built + tested |
| Overlap: one remaining unit permits request (257-258) | Per-date availability query | `bookings.test.ts` | Built + tested |
| Overlap: Tuesday block conflicts; Wednesday return-only block does not (259-260) | Block overlap uses `rental_last_day` | `listing-rules-v2.test.ts` | Built + tested |
| Holds and auctions reserve; expiry/cancel/unsold release (261-262) | Booking/auction inventory state queries | `bookings.test.ts`; `payments.test.ts`; `auctions.test.ts` | Built + tested |
| Turnaround can block next pickup on nominal return date (263-264) | Turnaround-expanded inventory query | `listing-rules-v2.test.ts` | Built + tested |
| Related test list claims (266-277) | Referenced tests exist; some listed cases lack direct coverage as noted above | See row-specific test columns | Built, untested |

## Focused findings

| Check | Result and evidence |
|---|---|
| 2a Rental-day arithmetic | Standard day count is `max(1,end-start)` in `src/lib/dates/range.ts:39` and `src/lib/quote/engine.ts:62`; SQL `rental_last_day` is in `supabase/migrations/20261126170200_rental_day_counting.sql:9-16`. Inventory/block/turnaround/auction checks use the SQL helper. Separate intentional early-return formula: `days=max(end-start,1)`, `unused=last_day-freed_from_date+1`, refund is rounded prorata and capped by discounted rental at `supabase/migrations/20261209120000_late_fees_damage_claims.sql:1245-1260`; `stock_last_day` is shortened separately at 1278. `listing-rules.md` now documents that exception. No other rental-day formula was found in the SQL/TS search. |
| 2b Concurrency | `create_booking` locks `listing_pricing` before availability at `supabase/migrations/20261204120100_handoff.sql:720-739`; auction creation does likewise at `supabase/migrations/20261129120000_auctions.sql:375-379`. Bid/Book now/close/offer paths serialize on the auction row; auctions already reserve inventory, so offer creation does not run a fresh unit check. Early return updates a booking's `stock_last_day`; it does not check units, and a later booking still takes the listing pricing lock. The local concurrency script passed booking contention (3/12), simultaneous bids (1/8), Book now/close-window race (one offer), and PIN concurrency (one handoff; attempt count capped at 5). Focused early-return contention is not covered. |
| 2c Stripe | Checkout/connect/money handlers insert event IDs into `stripe_events` with unique conflict handling (`supabase/migrations/20261128120000_payments.sql:394-412`, `supabase/migrations/20261207120000_payouts_ledger.sql:785-813`, `supabase/migrations/20261228120000_reference_numbers.sql:497-536`, `supabase/migrations/20261210120000_balances_disputes.sql:695-728`). Duplicate delivery is tested in `supabase/tests/payments.test.ts`, `supabase/tests/connect.test.ts`, `supabase/tests/renter-balances.test.ts`, and `supabase/tests/disputes.test.ts`. Booking state guards and late payment refund are covered. Refunds support multiple/partial amounts and idempotency (`supabase/tests/refunds-multi.test.ts`); failures are surfaced/alerted, not automatically retried (`supabase/migrations/20261207120000_payouts_ledger.sql:720-778`). The forward migration stores refund event time, ignores older events, preserves succeeded status against stale failed/canceled events, and alerts; verified by `supabase/tests/refunds-multi.test.ts`. Duplicate balance payments queue one idempotent refund and ledger record; verified by `supabase/tests/renter-balances.test.ts`. `charge.dispute.*` handlers and tests exist. |
| 2d Holds | Lead-time authorization, action deadline/reminders, missed outcome, retries, renewal, release and claim deferral are implemented in `supabase/migrations/20261204120100_handoff.sql` and `supabase/migrations/20261209120000_late_fees_damage_claims.sql`; tests: `supabase/tests/holds.test.ts`, `supabase/tests/handoff.test.ts`, `supabase/tests/damage-claims.test.ts`. Capture is DB-capped at authorized `amount_cents` (`booking_holds_capture_cap`); damage payable is `least(documented_loss,item_value,claimed_amount)` (`supabase/migrations/20261209120000_late_fees_damage_claims.sql:1167-1189`). Hold capture can cover assessed late-fee/damage amounts; excess is charged off-session or moved to balance as the configured path allows. Missed auth defaults to renter no-show. Release retry cap/alert behavior and full scheduled-job retry behavior are not integration-tested. |
| 2e Quote vs config | `useQuote` retains a quote for 30 seconds (`src/lib/queries/use-quote.ts:36-43`). On submit, server `createBooking` calls `quoteListing` again (`src/lib/booking/service.ts`); Checkout charges the created booking snapshot. The request now includes the displayed total. If the new total is higher, booking creation returns `price_changed` and both totals; the review UI requires explicit confirmation before retrying. Equal or lower totals continue. Covered by `src/app/api/bookings/route.test.ts` and the review flow. |
| 2f Auctions | Amount-desc/`placed_at`/`seq` order, `now() >= ends_at` rejection and extension bounds are in `supabase/migrations/20261129120000_auctions.sql:270-282,432-514`; offer window is capped by payment minutes, cutoff, pickup margin, session duration and four-minute buffer in `supabase/migrations/20261130120000_auction_payment_window.sql:88-100`; starting payment extends within the same cutoff at 164-180. Tests now force placed-at and sequence ties, exercise Book now, race Book now against a close-window bid in `scripts/db/booking-concurrency.mjs`, and suspend the top bidder before offer. The forward migration filters current ineligible accounts and logs `bidder_skipped`; all-unpaid inventory release remains covered. |
| 2g Address privacy | Direct table RLS is owner-only in `supabase/migrations/20261126130100_listings.sql:295-338`; the renter detail RPC remains revoked from anon and requires renter ownership, paid state, and `booking_is_live(status)` in the forward migration. `supabase/tests/dashboards.test.ts` proves confirmed/ready/live states remain visible to the renter and denied to another user and anon; terminal states hide it. |
| 2h Audit trail | Listing edits and owner publish do not record a complete actor/time/before/after audit row. Staff approval/suspension writes admin audit entries with actor and status before/after (`supabase/migrations/20261202120000_owner_listings.sql:1051`; `supabase/migrations/20261225120000_admin_foundation.sql:546-563`). Booking events exist but booking creation is not consistently emitted as an event. Bid events record actor/time and bid data; no full before/after snapshot. Auction close/offer jobs log events with null actor. Refund ledger records amount/reason/actor, but no universal before/after audit record. Claims have event/status fields but support resolution lacks actor and old/new audit. Config versions store `created_by`, `created_at`, `previous`, `value`, reason (`supabase/migrations/20261226120000_config_engine.sql:35-52`). |
| 2i Background jobs | `expire-stale-bookings` every minute (`supabase/migrations/20261127120100_extension_booking_expiry_cron.sql:6`); payment reconciliation every 5 min (`supabase/migrations/20261128120100_extension_payments_reconcile_cron.sql:9`); auction close/offers every minute (`supabase/migrations/20261129120100_extension_auction_cron.sql:8-9`); hold and handoff state routes every minute (`supabase/migrations/20261204120200_extension_handoff_cron.sql:13-24`); owner payouts every 10 min (`supabase/migrations/20261207120100_extension_payouts_cron.sql:4`); booking charges every 10 min (`supabase/migrations/20261209120100_extension_charges_cron.sql:4`); listing reminders/close hourly (`supabase/migrations/20261219120200_extension_listing_window_cron.sql:7`); config versions every minute (`supabase/migrations/20261226120100_extension_config_engine_cron.sql:11`). Claim queries/state guards/idempotency keys make most work retry-safe. Cron/pg_net wiring, reminders, hold renewal/release and unresolved handoff jobs have no full local integration coverage. No client timer makes a business decision; UI countdowns/polling only display/refetch server state. |

## P0 / P1

- **P0 — duplicate balance charge:** fixed in `supabase/migrations/20270104120000_payment_auction_privacy_regressions.sql:23,105` and `src/lib/payments/balances.ts:106-113`; open Checkout sessions are reused, old sessions are expired before replacement, and distinct duplicate payments are refunded idempotently and logged. Tests: `supabase/tests/renter-balances.test.ts:157`, `src/app/api/payments/balances/routes.test.ts:100`.
- **P1 — address lifecycle:** fixed through `booking_is_live` in `supabase/migrations/20261204120100_handoff.sql:240` and paid-state gating in the forward migration at `20270104120000_payment_auction_privacy_regressions.sql:335`; tests cover live/terminal states, another user, and anon in `supabase/tests/dashboards.test.ts:264`.
- **P1 — suspended bidder:** current eligibility check and skipped-bidder event are in `supabase/migrations/20270104120000_payment_auction_privacy_regressions.sql:177,346-361`; tested in `supabase/tests/auctions.test.ts:330`.
- **P1 — refund event ordering:** event timestamp guard and ops alert are in `supabase/migrations/20270104120000_payment_auction_privacy_regressions.sql:273-284`; tested in `supabase/tests/refunds-multi.test.ts:83`.
- **P1 — quote increase before booking:** server guard is in `src/lib/booking/service.ts:112-120`; the confirmation prompt is in `src/components/booking/review-view.tsx:760-768`. Higher, equal, and lower quote behavior is tested in `src/app/api/bookings/route.test.ts:164-178`.
- **Booking Checkout session uniqueness:** `checkout_sessions_one_open_idx` at `supabase/migrations/20261128120000_payments.sql:78` rejects a second open session for one booking; verified in `supabase/tests/payments.test.ts:156-169`.
- **Requested gap tests:** Book now/cutoff and close-window race, tie order, anon address RPC, weekend return availability, and 99% discount cap are now covered by `supabase/tests/auctions.test.ts`, `scripts/db/booking-concurrency.mjs`, `supabase/tests/dashboards.test.ts`, `supabase/tests/pickup-windows.test.ts`, and `supabase/tests/listing-wizard.test.ts`.

## Policy decisions still needed

- Cancellation refund outcomes, by owner/renter and timing.
- No-show outcomes and refund/hold effects.
- Claim deadlines, evidence requirements, and capture rules/caps.
- Whether weekday-only listings should support weekend returns (and, if so, how owners configure return windows independently).

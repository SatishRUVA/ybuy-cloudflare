# Phase 9 plan: money after the booking

Payouts, the earnings page, cancellations, late fees, damage claims and the damage waiver, renter balances,
chargebacks. All amounts are integer cents computed in SQL or `src/lib/payments/*` on the server. The UI
formats only. Every value marked *(config)* is a new `platform_config` column (or config table) with a check
constraint, read through `GET /api/config` where the UI needs it.

## Parts (one per session)

| Part | Scope | Depends on |
|---|---|---|
| **9a** | Ledger, multi-refund, Stripe fee capture, transfers, owner deductions, accrual, reconciliation cron, transfer webhooks | none |
| **9b** | Pricing config (minimum service fee, hold tiers, protection offer/price/kill switch), item value and tax snapshots, cancellation policy, owner cancellation fee and limit, transfer reversals, earnings page, cancel UI | 9a |
| **9c** | Late fees, hold settlement, off-session remainder, Stripe fee payer, damage claims, damage waiver, early-return hook, payment confirmation page | 9a |
| **9d** | Renter balances (block + Pay now + offset from payouts), chargebacks, notifications/emails, api-gaps, finish pass (`pnpm check`, `pnpm check:e2e`) | 9a–9c |

## What exists (do not rebuild)
- `booking_payments` (one per booking; `owner_share_cents` = rental − discount + delivery + installation; `transfer_status` `awaiting_connect | not_due | transferred`).
- `payment_refunds` is keyed by `payment_intent_id`: **one refund per payment**. 9a removes that limit.
- `booking_holds` (manual-capture PIs, renewals, `cancel_due`), `booking_legs.owner_missed_at`, `early_returns`, `report_damage` / `complete_owner_review`, `review_ends_at`, `completed_at`.
- `owner_payout_accounts` (`payouts_enabled`, `stripe_synced_at`), `owner_payouts_changed`, the Connect webhook.
- `stripe_events` dedupe + `apply_stripe_event`; `transfer_group=booking_<id>` on every checkout.
- `cancel_booking` only cancels `draft` / unexpired `pending_payment`.
- Config: `service_fee_bps` (1000), `protection_rate_bps` (1000), `protection_coverage_cents` (15000), `bookings.hold_cents` snapshot.

## Money model
- Renter pays the platform (separate charges and transfers). Platform keeps service fee, protection and tax, and absorbs Stripe's fee on the checkout charge (not returned on refunds).
- Owner earns: rental − discount + delivery + installation (minus refunded parts), plus late fees and damage collected for them (minus Stripe's fee on that capture/charge when `hold_capture_fee_payer = owner`), plus waiver payouts, minus owner deductions (cancellation fees, chargeback recoveries, own unpaid renter balances).
- Each owner credit is one **transfer item** with its own source: the checkout charge for the rental share, the hold or off-session charge for late fees and damage, the renter's balance payment for debts paid later, and the platform balance (no `source_transaction`) for waiver payouts and offsets.
- Invariant, checked by `booking_money_check(b)` in tests and by reconciliation:
  `charged − refunded − dispute_withdrawn + dispute_reinstated − stripe_fees = owner_net_transferred + owner_pending + platform_retained`.

## Config

| Key | Default | Part | Use |
|---|---|---|---|
| `payout_delay_hours` | 0 (0–168) | 9a | Extra buffer after `review_ends_at` before a rental share is due |
| `payout_max_attempts` | 5 | 9a | Transfer retries before `failed` |
| `payout_retry_minutes` | 30 | 9a | Backoff base (× attempt) |
| `payout_reconcile_after_minutes` | 10 | 9a | `pending` rows older than this are checked at Stripe |
| `ops_alert_email` | null | 9a | Payout failures, disputes, manual reviews; unset = in-app log only |
| `service_fee_min_cents` | 150 | 9b | Service fee = max(`service_fee_bps` of rental, this). New quotes only |
| `hold_amount_tiers` (config table) | one row: any value → 1500 | 9b | Hold by item value: `min_item_value_cents`, `hold_cents`. Replaces the current hold source in the quote |
| `protection_offered` | true | 9b | Kill switch: false stops offering protection on new quotes; existing bookings keep coverage |
| `protection_pricing_mode` | `rental_bps` | 9b | `rental_bps` (current: `protection_rate_bps` of rental) or `item_value_bps` |
| `protection_item_value_bps` | 300 (placeholder) | 9b | Used when mode = `item_value_bps` |
| `protection_min_cents` | 500 (placeholder) | 9b | Minimum price when mode = `item_value_bps` |
| `damage_waiver_deductible_cents` | 5000 (placeholder) | 9b | Most a protected renter pays per claim; protection hidden when item value ≤ this |
| `protection_alert_window_days` | 90 | 9c | Shortfall alert window (waiver payouts vs protection fees) |
| `cancel_full_refund_hours` | 48 | 9b | Renter tier 1 boundary |
| `cancel_partial_refund_hours` | 24 | 9b | Renter tier 2 boundary |
| `cancel_partial_rental_refund_bps` | 5000 | 9b | Rental refunded in tier 2 |
| `cancel_renter_refunds_service_fee` | false | 9b | Tier 1 keeps the service fee |
| `cancel_owner_refunds_service_fee` | true | 9b | Owner cancel refunds everything |
| `owner_cancel_fee_mode` | `stripe_fee` | 9b | `stripe_fee` (the checkout charge's Stripe fee), `fixed`, or `none` |
| `owner_cancel_fee_fixed_cents` | 0 | 9b | Used when mode = `fixed` |
| `owner_cancel_limit` | 3 | 9b | Owner cancellations in the window that pause their listings |
| `owner_cancel_window_days` | 90 | 9b | Rolling window |
| `late_fee_grace_minutes` | 60 (0–1440) | 9c | After return window end |
| `late_fee_daily_rate_bps` | 10000 | 9c | Late fee per started day as % of the daily rate |
| `late_fee_max_days` | 30 | 9c | Cap; beyond this support handles it |
| `hold_capture_fee_payer` | `owner` | 9c | Who pays Stripe's fee on captured holds and off-session fee charges: `owner` or `platform` |
| `damage_response_hours` | 48 (1–168) | 9c | Renter's accept/dispute window |
| `damage_claim_min_cents` | 100 | 9c | Smallest claim |
| `protection_coverage_cents` | 15000 (exists, placeholder) | 9c | Most the platform pays the owner per claim |
| `damage_auto_max_cents` | 15000 | 9c | Claims above this go to manual review (protected or not) |
| `offsession_max_attempts` | 3 | 9c | Off-session charge retries before the amount becomes a renter balance |
| `dispute_pauses_payouts` | true | 9d | Pause untransferred items while a chargeback is open |
| `early_return_refund_enabled` | false (exists) | 9c | Hook only |

---

## 9a: ledger, refunds, transfers, deductions, reconciliation

### Tables
- **`money_ledger`** (append-only; update/delete blocked by trigger; no client access):
  `id`, `booking_id` (nullable for owner-level rows), `user_id`, `kind` (`charge`, `refund`, `stripe_fee`, `hold_capture`, `fee_charge`, `balance_payment`, `transfer`, `transfer_reversal`, `owner_deduction`, `waiver_payout`, `dispute_withdrawn`, `dispute_reinstated`), `party` (`renter`, `owner`, `platform`), `amount_cents` (signed), `parts jsonb`, `stripe_object_id`, `idempotency_key unique`, `actor` (`webhook`, `cron`, `user:<uuid>`, `support`), `created_at`. Every function below that moves money writes its row in the same transaction.
- **`payment_refunds` rework:** new `id uuid` PK, `idempotency_key unique` (`refund:<booking>:<reason>`), `payment_intent_id` not unique, `parts jsonb`, `owner_cents`. Existing rows migrate with their reason key. `booking_queue_refund` updated.
- **`booking_payments`** add `charge_id`, `stripe_fee_cents` (from the charge's balance transaction; webhook sets it, reconciliation backfills), `refunded_cents`. `transfer_status` stays as a summary column written by these functions.
- **`owner_transfers`**: `id`, `booking_id`, `owner_id`, `kind` (`rental_share`, `late_fee`, `damage`, `waiver`, `balance_paid`), `source_charge_id` (null = platform balance), `gross_cents`, `stripe_fee_cents`, `deducted_cents`, `amount_cents` (= gross − fee − deducted, ≥ 0), `status` (`accruing`, `scheduled`, `pending`, `transferred`, `failed`, `paused`, `cancelled`), `eligible_at`, `paused_reason` (`dispute`, `support`, `manual_review`), `attempts`, `next_attempt_at`, `last_error`, `stripe_transfer_id unique`, `reversed_cents`, `transferred_at`, timestamps. Unique `(booking_id, kind)`. Key `transfer:<id>`.
- **`owner_deductions`**: `id`, `owner_id`, `booking_id`, `kind` (`cancellation_fee`, `chargeback_recovery`, `renter_balance_offset`), `amount_cents`, `remaining_cents`, `status` (`open`, `settled`, `waived`), `note`, timestamps. **`owner_deduction_applications`**: `deduction_id`, `owner_transfer_id`, `amount_cents` (unique pair).

### Server functions (service role unless noted)
- `payout_schedule(b)`: on `owner_review → completed`, or when `review_ends_at` passes with a damage claim open (the rental share does not wait on damage). Upserts `rental_share`: gross = `booking_owner_net_cents(b)`, `eligible_at = review_ends_at + payout_delay_hours`, status `scheduled` or `accruing`.
- `booking_owner_net_cents(b)`: original owner share − `sum(payment_refunds.owner_cents)`, ≥ 0.
- `claim_due_transfers(limit)`: due `scheduled|failed(retryable)` items of owners with payouts on, no open dispute → applies open `owner_deductions` oldest first (records applications, never below 0; an item reduced to 0 is `transferred` without a Stripe call), → `pending`, `attempts+1`. `FOR UPDATE SKIP LOCKED`. Owners who lost payouts → back to `accruing`.
- `record_transfer_result(id, transfer_id, ok, error, retryable)`: `transferred` + ledger, backoff, or `failed` after the max (+ ops alert). A failed item releases its deduction applications.
- `owner_payouts_changed` (extend): enable → `accruing → scheduled`; disable → `scheduled → accruing`.
- `apply_transfer_event(event)`: `transfer.created|updated|reversed`; matches `stripe_transfer_id`, then `metadata.owner_transfer_id`; states only move forward.
- `payout_reconcile_candidates()`: stale `pending`; paid bookings missing `charge_id` or `stripe_fee_cents`; `booking_money_check` failures.

### Code and routes
- `src/lib/payments/transfers.ts`: `sendTransfer(item)` → `transfers.create({amount, currency, destination, source_transaction?, transfer_group, metadata:{owner_transfer_id, booking_id, kind}}, {idempotencyKey:'transfer:<id>'})`. With a source, checks `amount ≤ charge.amount − charge.amount_refunded − already transferred from it`. Classifies errors.
- `src/lib/payments/fees.ts`: `chargeStripeFee(chargeId)` reads the balance transaction fee.
- `POST /api/cron/payouts` (pg_cron every 10 min, `_extension_` migration + Vault URL): send due transfers; send reversals (9b); reconcile `pending` (same key within 24h; after that `transfers.list({transfer_group})` by metadata); backfill `charge_id` / fees.
- Webhook: add `transfer.created|updated|reversed`, `charge.refunded`, `charge.updated` (balance transaction ready), `refund.updated`, `refund.failed`. A Dashboard refund with no matching row is recorded (`actor=support`) and flagged; the owner share is not changed automatically.

### Edge cases (9a)
Payouts off → accrue; enabled → next run. Connect deauthorized → accrue (api-gaps). Duplicate or out-of-order event → no-op. Timeout after success → reconcile finds it. Charge fully refunded before transfer → `cancelled`. Deduction larger than one item → spread over later items. Owner net 0 → no item.

---

## 9b: pricing config, tax snapshot, cancellations, earnings

### Pricing config
- `service_fee_min_cents`: the quote uses `max(round(rental × service_fee_bps), service_fee_min_cents)`. Existing bookings keep their snapshot.
- `hold_amount_tiers` table (`min_item_value_cents` unique, `hold_cents`; public read): the quote picks the highest tier ≤ `listings.item_value_cents`. Seed: one row `0 → 1500`. Snapshot stays in `bookings.hold_cents`.
- **Item value snapshot:** `bookings.item_value_cents` set at booking creation and auction pay (backfilled from the listing). It caps damage liability (9c). No proof of value is asked for at listing time.
- **Liability on the review page:** the quote returns `liability: {declaredValueCents, withoutProtectionMaxCents, withProtectionMaxCents | null}` (server values). The review page and auction pay dialog show the declared value and the most the renter could owe with and without protection, next to the protection toggle. Copy says the declared value is a ceiling, not an automatic amount.
- **Protection offer and price:** the quote returns `protection: {available, priceCents, deductibleCents, coverageCents}`. Unavailable when `protection_offered` is false or `item_value_cents ≤ damage_waiver_deductible_cents`; the review page and auction pay dialog then hide the toggle, and booking creation rejects `protection=true` with `protection_unavailable`. Price: `rental_bps` → `protection_rate_bps` of rental (today's behaviour); `item_value_bps` → `max(round_half_up(item_value × protection_item_value_bps), protection_min_cents)`. Bookings snapshot `protection_cents` and the deductible/coverage they were sold with (`bookings.protection_terms jsonb`), so later config changes never change existing coverage.
- **Finance/legal note:** api-gaps `legal-protection` gets a "protection pricing" item: whether rental-based or value-based pricing covers expected waiver payouts, the minimum price, the deductible and coverage values (all placeholders), and filing/disclosure needs.

### Tax snapshot
- `bookings.tax_lines jsonb` set at booking creation and auction pay: tax per part (`rental`, `service_fee`, `delivery`, `installation`, `protection`), summing to `tax_cents`. Backfill with today's rules capped at `tax_cents` (largest line absorbs rounding).
- `booking_tax_refund_cents(b, parts)`: per part `round_half_up(tax_line × refunded / charged)`, capped at tax paid − tax refunded. No-show refunds switch to it. api-gaps `tax-review` updated.

### Policy
`pickup_at` = pickup leg `window_start`, else `start_date` 00:00 in the listing time zone. `hours_before` is measured when the server commits. Cancellable: `confirmed`, `ready`, `needs_windows`, pickup not started.

| Who / when | Rental (− discount) | Service fee | Delivery | Installation | Protection | Tax |
|---|---|---|---|---|---|---|
| Renter, ≥ 48h | 100% | kept | 100% | 100% | 100% | on refunded parts |
| Renter, 24–48h | 50% (half-up) | kept | 100% | 100% | 100% | on refunded parts |
| Renter, < 24h | 0 | kept | if not performed | if not performed | if not performed | on refunded parts |
| Owner, any time | 100% | 100% | 100% | 100% | 100% | 100% |

"Performed": outbound delivery once the owner tapped "On my way"; installation only when confirmed; protection and return-leg delivery never before pickup. Owner-share reduction = refunded rental + delivery + installation.

### Owner cancellation fee and limit
- Fee: `owner_cancel_fee_mode` → `booking_payments.stripe_fee_cents` (`stripe_fee`; if not yet known, the cron fills it before the deduction is applied), `owner_cancel_fee_fixed_cents` (`fixed`), or nothing. Recorded as an `owner_deductions` row (`cancellation_fee`), taken from future payouts. Shown in the cancel dialog before confirming.
- Limit: owner cancellations in the last `owner_cancel_window_days` ≥ `owner_cancel_limit` → all their `published` listings become `paused` with `pause_reason = 'cancel_review'` (logged in `listing_review_events`, ops alert, owner notice). Owners cannot unpause these. Existing bookings are kept. Support runs `select release_cancel_review('<owner>')` (SQL editor only) → api-gaps `owner-cancel-review`.

### Tables and functions
- **`booking_cancellations`**: `booking_id` PK, `cancelled_by`, `tier` (`full`, `partial`, `late`, `owner`), `pickup_at`, `hours_before`, `policy jsonb`, `refund_parts jsonb`, `refund_cents`, `owner_cents`, `owner_fee_cents`, `reason`, `created_at`.
- `booking_cancel_quote(target)` (authenticated, read-only): tier, per-part refund, total, `next_tier_at`; owners also get `ownerFeeCents` and `cancellationsLeft`.
- `booking_cancel_paid(target, reason, p_expected_tier)` (authenticated): locks and recomputes; changed tier → `tier_changed` (409). Cancels, frees stock and slots, voids PINs, sets hold `cancel_due`, queues `refund:<booking>:cancel`, cancels/reduces the transfer item, adds the owner fee, checks the limit, writes ledger and `booking_events`. Non-party → `forbidden`.
- `queue_transfer_reversal(b, amount, reason)` + **`transfer_reversals`** (`id`, `owner_transfer_id`, `amount_cents`, `reason`, `status`, `stripe_reversal_id unique`, `attempts`, key `reversal:<id>`): for owner-share refunds after the item is `transferred`. Before transfer the item is reduced instead. Over the transferable remainder → capped; the rest becomes an `owner_deductions` row.

### Earnings (owner)
- `owner_earnings_summary()`: `pendingCents`, `scheduledCents` + `nextEligibleAt`, `accruingCents`, `onHoldCents`, `paidCents` (all time, last 30 days), `deductionsCents` (open), `payoutsEnabled`.
- `owner_earnings_bookings(tab, page)`: tabs `pending | scheduled | paid | on_hold`; per booking: title, dates, renter first name, gross, refunds, late fee, damage, waiver, Stripe fees, deductions, net, status, `eligibleAt`, `transferredAt`. 10 per page. Open deductions are listed as their own rows.
- `dashboard_owner_summary.pendingEarningsCents` reads `owner_transfers`; the tile note comes from the server (`earningsNote`).
- `POST /api/owner/connect/dashboard-link` → `accounts.createLoginLink`; 409 `not_onboarded`.

### Routes and screens
- `GET /api/bookings/:id/cancel-quote`, `POST /api/bookings/:id/cancel` (paid path added), `POST /api/owner/bookings/:id/cancel` (reason required), `GET /api/owner/earnings?tab=&page=`.
- **Cancel dialog** (renter on `/bookings/[id]`, owner on the handoff view): server breakdown, tier, "refund drops at …", owner fee and cancellations left, reason, confirm. Replaces "Need to cancel? Contact support." Renter cancel stays hidden on auction bookings.
- **`/owner/earnings`**: tiles, payouts-off banner, cancel-review banner, tabs, per-booking breakdown, "Open Stripe dashboard". Replaces the placeholder note.

---

## 9c: late fees, hold settlement, damage claims, damage waiver

### Late fee
- `booking_compute_late_fee(b)` on return completion (`→ owner_review`).
- `due_at` = return leg `window_end` (agreed window, including accepted reschedules). `late_days = ceil((returned_at − due_at − grace) / 24h)`, 0 to `late_fee_max_days`.
- `fee = late_days × round_half_up(quote.dailyRateCents × late_fee_daily_rate_bps / 10000)`.
- **Zero** when the return leg has `owner_missed_at`, an early return was recorded, or the booking ended `no_show`/`unresolved`.
- 100% to the owner, minus Stripe's fee on the capture/charge when `hold_capture_fee_payer = owner`. **Untaxed until the tax review**; api-gaps `tax-review` gets a "late fees" item.

### Collecting: hold first, then the card
- **`booking_charges`**: `id`, `booking_id`, `kind` (`late_fee`, `damage`), `amount_cents`, `from_hold_cents`, `off_session_cents`, `hold_id`, `payment_intent_id`, `charge_id`, `stripe_fee_cents`, `status` (`pending`, `captured`, `succeeded`, `requires_action`, `failed`, `moved_to_balance`, `waived`), `attempts`, `meta jsonb`, key `charge:<id>`.
- A PI is captured once, at hold settlement: review window ends with no claim, or the claim resolves. `capture = min(hold, late_fee + renter_damage)`; the rest of the hold is released by that capture. Capture 0 → cancel (existing release path).
- **Remainder:** if late fee + renter damage > hold (or the hold is gone), the remainder is charged off-session on the saved card (`charge:<id>`). `requires_action` → confirmation page link; after `offsession_max_attempts` failures → `moved_to_balance` (renter balance, 9d).
- Stripe's fee on a capture or fee charge is split pro rata between its late-fee and damage parts and, when the payer is `owner`, deducted from those owner items.
- Each collected amount becomes an `owner_transfers` item sourced from that charge, `eligible_at = now()`.
- `claim_hold_captures()` / `record_hold_capture_result()`; `paymentIntents.capture(pi, {amount_to_capture}, {idempotencyKey:'capture:<hold_id>'})`.
- **Confirmation page** `/bookings/[id]/confirm/[kind]` (Stripe.js; `hold` or `fee`), with `GET /api/bookings/:id/hold` and `GET /api/bookings/:id/charges/:chargeId`. Closes api-gaps `hold-confirm-page`.

### Damage claims
- **`damage_claims`**: `id`, `booking_id unique`, `owner_id`, `condition_report_id`, `amount_cents`, `max_cents` (snapshot), `protected boolean` (snapshot), `renter_cents`, `waiver_cents`, `description`, `status` (`open`, `accepted`, `disputed`, `expired`, `manual_review`, `withdrawn`, `resolved`), `respond_by`, `responded_at`, `renter_note`, `resolved_note`, timestamps.
- **Cap:** without protection, `max_cents = bookings.item_value_cents` (the declared value, not the hold). With protection, `max_cents = min(item_value_cents, deductible + coverage)` from the booking's `protection_terms`. The late fee does not reduce either cap.
- **Split:** without protection, the renter pays the full amount. With protection (damage waiver), the renter pays `min(amount, deductible)`; the platform pays the owner `min(amount − renter part, coverage)` as a `waiver` transfer item from the platform balance (funded by protection fees; ledger `waiver_payout`).
- **Collection of the renter part:** hold first, then the saved card off-session for the rest (same path as late fees; failures become a renter balance).
- **Shortfall alert:** after each waiver payout, if waiver payouts over `protection_alert_window_days` exceed protection fees collected in the same window, send an ops alert. The kill switch (`protection_offered`) is flipped by hand.
- `file_damage_claim(target, amount, description, report_id)` (owner, during `owner_review` before `review_ends_at`; `damage_claim_min_cents ≤ amount ≤ max_cents`; photos per `handoff_photo_min`). Calls `report_damage` (hold kept and renewed).
- `respond_damage_claim(claim, 'accept'|'dispute', note)` (renter, before `respond_by`); `withdraw_damage_claim(claim)` (owner, while `open`); `expire_damage_claims()` (cron: `open` past `respond_by` → `expired`, treated as accepted).
- Accepted/expired with amount ≤ `damage_auto_max_cents` → renter part to settlement, waiver item scheduled, booking `completed`.
- Disputed, or any claim above `damage_auto_max_cents` (protected or not, accepted or expired) → `manual_review` (hold kept, ops alert).
- **Evidence for large claims:** claims above `damage_auto_max_cents` carry `loss_kind` (`repair` or `replacement` for destroyed/lost items) and need evidence before they can be resolved: a repair quote or invoice (`repair`), or current replacement value from a receipt or comparable listings (`replacement`). **`damage_claim_evidence`**: `id`, `claim_id`, `kind` (`repair_quote`, `invoice`, `receipt`, `comparable_listing`), `storage_path` (private `claim-evidence` bucket, readable by the two parties) or `url` (comparables), `amount_cents` (optional), `uploaded_by`, `created_at`. Owner adds evidence while `manual_review`; the renter can see it and add a note.
- **Payable amount:** `payable = min(documented_loss_cents, item_value_cents, amount_cents)`. The declared value is a ceiling, never an automatic amount. With protection, the deductible/coverage split applies to `payable`.
- `resolve_damage_claim(claim, documented_loss_cents, note)` (SQL editor only): refuses large claims with no evidence (`evidence_required`), computes `payable` and the split, then settles (hold first, then off-session). Steps in api-gaps `damage-dispute` (check the evidence matches `loss_kind`, use the lower of invoice/quote and replacement value, record the source in the note).
- Routes: `POST /api/bookings/:id/damage-claim`, `.../respond`, `.../withdraw`, `.../evidence` (upload URL or comparable link); claim state and evidence list on `GET /api/bookings/:id/handoff`.
- Screens: owner amount (max from server) + description in the damage form, plus `loss_kind` and an evidence step when the server says the amount needs evidence; renter claim card (photos, amount, "you pay up to …" from the server, countdown, Accept / Dispute); labels on dashboards and earnings.
- **Legal note:** api-gaps `legal-protection` gets the damage-waiver wording item ("damage waiver", deductible and coverage disclosure, not insurance) and the renter's liability up to the declared item value without protection (terms and review-page disclosure) before the toggle copy changes. The terms note also lists the claim rules: no proof of value at listing time; claims above `damage_auto_max_cents` need a repair quote/invoice or, for destroyed/lost items, replacement value (receipt or comparable listings); payable = lower of documented loss and declared value; declared value is a ceiling; response window and manual review.

### Early return
`booking_early_return_refund_cents(b)` returns 0 while the flag is off; `record_early_return` queues `refund:<booking>:early_return` only when > 0. No UI.

### Cron
`POST /api/cron/charges` (every 10 min): expire claims, settle holds, off-session charges and retries, move failures to balances.

---

## 9d: renter balances, chargebacks, notifications, docs

### Renter balances
- **`renter_balances`**: `id`, `renter_id`, `booking_id`, `booking_charge_id unique`, `owner_id`, `amount_cents`, `remaining_cents`, `status` (`open`, `paid`, `offset`, `waived`), timestamps.
- **Block:** `create_booking`, `place_bid` and auction pay refuse with `unpaid_balance` while an open balance exists. Routes return 409 with `payNowUrl`; booking review, bid page and pay dialog show the server message and a link.
- **Pay now:** `/payments/due` lists open balances (server amounts). `POST /api/payments/balances/:id/checkout` → Stripe Checkout (card-only config, key `balance:<id>:<attempt>`); webhook `checkout.session.completed` (metadata `kind=balance`) → `paid`, ledger, owner item `balance_paid` sourced from that charge (owner part net of Stripe fee per `hold_capture_fee_payer`).
- **Offset from payouts:** if the renter is also an owner with `scheduled` or `accruing` items covering the balance, `/payments/due` offers "Deduct from my payouts". `offset_renter_balance(id)` (authenticated) creates an `owner_deductions` row (`renter_balance_offset`), marks the balance `offset` (block lifted), and schedules a platform-balance item to the original owner. Not offered for `pending` earnings.
- Header badge and `/activity` banner from `GET /api/me/summary` (`unpaidBalanceCents`).

### Chargebacks
- **`payment_disputes`**: `id` (`dp_`), `booking_id`, `charge_id`, `kind` (`checkout`, `hold`, `fee`, `balance`), `amount_cents`, `reason`, `status`, `evidence_due_by`, `outcome`, `funds_withdrawn_cents`, `funds_reinstated_cents`, `owner_recovery_cents`, timestamps.
- Webhook: `charge.dispute.created|updated|closed|funds_withdrawn|funds_reinstated` → `apply_dispute_event`; any event can create the row.
- Open: untransferred items → `paused` (`dispute`) when `dispute_pauses_payouts`; transferred items untouched. Owner notice "Payout on hold", ops alert.
- Closed `won` or `lost` → items unpaused. **Lost: the platform absorbs the loss** (ledger). Manual option when the owner was at fault: `select recover_dispute_from_owner('<dispute>', <cents>, '<note>')` (SQL editor only; ≤ owner's earnings from the booking) creates an `owner_deductions` row (`chargeback_recovery`). Steps in api-gaps `chargeback` (gather condition photos, handoff `booking_events`, messages; submit evidence before `evidence_due_by`).

### Notifications and emails
New types + `notification_event_map`: `booking_cancelled` (both), `owner_cancel_fee`, `listings_paused_cancel_review`, `payout_sent`, `payout_failed`, `payout_on_hold`, `owner_deduction` (owner), `late_fee_charged`, `fee_needs_action`, `balance_due` (renter), `damage_claim_filed` (renter), `damage_claim_answered`, `damage_claim_expired` (owner), `damage_claim_resolved` (both). Email: `booking_cancelled`, `damage_claim_filed`, `fee_needs_action`, `balance_due`, `payout_failed`, `listings_paused_cancel_review`.

### Docs
api-gaps: `damage-dispute`, `chargeback`, `owner-cancel-review`, `late-fee-cap`, `manual-dashboard-refund`, `payout-failed`; update `tax-review` (late fees untaxed, tax snapshot), `legal-protection` (damage waiver), `hold-confirm-page` (built). payments-setup: new webhook events, Connect `transfers` capability, Vault URLs for both crons.

---

## Test list

Per part while working (`q:unit:file`, desktop only); `pnpm check` + `pnpm check:e2e` once in 9d.

**DB (`supabase/tests`)**
- 9a `money-ledger.test.ts`: update/delete rejected; one row per movement; `booking_money_check` after checkout, refund, fee, transfer, reversal, capture, deduction, dispute.
- 9a `refunds-multi.test.ts`: two reasons on one payment; same reason twice → one row; migrated keys; total ≤ charge.
- 9a `payouts.test.ts`: schedule at `review_ends_at + delay`; accrue/enable/disable; claim skips paused and future; `SKIP LOCKED` (two claimers); backoff; `failed` after max; out-of-order and duplicate events; other owners hidden; open damage claim doesn't delay the rental share.
- 9a `owner-deductions.test.ts`: applied oldest first; spread over items; item reduced to 0 settles without Stripe; failed transfer releases its application; never negative.
- 9b `pricing-config.test.ts`: minimum service fee applies below the threshold only; hold tier boundaries; flat default = 1500; existing bookings unchanged.
- 9b quote route test: `liability` values with and without protection, and `withProtectionMaxCents` null when protection is hidden.
- 9b `protection-offer.test.ts`: kill switch hides protection on new quotes and rejects `protection=true`; existing bookings keep `protection_terms`; item value = deductible → hidden, deductible + 1 → offered; `rental_bps` matches today's price; `item_value_bps` with the minimum applied and not applied; item value snapshot and backfill.
- 9b `cancellation.test.ts`: tier boundaries (48h, 48h−1s, 24h, 24h−1s, 0); delivery performed vs not; owner full refund; `tier_changed`; non-party `forbidden`; after pickup refused; double cancel → one refund; stock and slots freed; hold `cancel_due`; auction renter cancel refused.
- 9b `owner-cancel.test.ts`: fee = Stripe fee / fixed / none; fee recorded as deduction; Nth cancellation in window pauses listings with `cancel_review`; outside window doesn't count; owner cannot unpause; `release_cancel_review` refuses client callers.
- 9b `tax-refunds.test.ts`: tax on refunded parts only; half-up rounding; cap across refunds; backfill sums to `tax_cents`; no-show refunds use the snapshot.
- 9b `transfer-reversals.test.ts`: before transfer reduces item; after transfer queues reversal; over remainder → deduction; duplicate → one row.
- 9b `earnings.test.ts`: buckets per status; tabs and paging; net after refunds, fees, late fee, damage, waiver, deductions; others hidden; anonymous refused.
- 9c `late-fees.test.ts`: on time; inside grace; 1s past grace = 1 day; 24h+1s = 2 days; cap; `owner_missed_at` → 0; early return → 0; snapshot daily rate.
- 9c `hold-capture.test.ts`: fee < hold → capture + release; late fee + damage > hold → full capture + off-session remainder; no hold → off-session; one capture only; Stripe fee split pro rata, payer owner vs platform; retries exhausted → balance.
- 9c `damage-claims.test.ts`: unprotected cap = declared item value (above the hold allowed, above item value refused); protected cap = min(item value, deductible + coverage); unprotected claim > hold → hold captured + off-session remainder; above `damage_auto_max_cents` → `manual_review` even when accepted or expired; large claim without evidence → `evidence_required`; payable = min(documented loss, declared value, claimed) for documented loss below, between and above both; protected split applied to payable; evidence readable by the two parties only; owner-only during review; renter-only response; late response refused; expiry → accepted; dispute and above-auto-max → `manual_review`; withdraw; `resolve_damage_claim` refuses clients; duplicate refused.
- 9c `damage-waiver.test.ts`: amount ≤ deductible → renter only; between → deductible + waiver; above the protected cap refused; uses the booking's `protection_terms`, not current config; waiver item from platform balance; unprotected booking has no waiver; shortfall alert fires when payouts exceed fees in the window, not otherwise.
- 9d `renter-balances.test.ts`: open balance blocks booking, bid and auction pay; paid lifts block and creates owner item; offset only with scheduled/accruing earnings; offset creates deduction and owner item; duplicate payment event no-op.
- 9d `disputes.test.ts`: open pauses untransferred; transferred untouched; won/lost unpause; lost recorded as platform loss; recovery creates deduction, capped, refuses clients; `closed` before `created`; hold/fee/balance charges map to the booking.
- Re-run touched: `payments`, `bookings`, `auctions`, `no-show-refunds`, `early-return`, `holds`, `dashboards`, `connect`, `listing-wizard`, `notifications`.

**Unit and routes**
- 9a `src/lib/payments/transfers.test.ts` (stable key, source amount check, retryable vs fatal, reversal), `src/lib/payments/fees.test.ts`, `src/app/api/cron/payouts/route.test.ts` (auth, crash recovery, 24h fallback), `src/app/api/stripe/webhook/route.test.ts` (transfer, refund, charge.updated events; Dashboard refund).
- 9b `src/app/api/bookings/[id]/cancel/route.test.ts`, `src/app/api/owner/bookings/[id]/cancel/route.test.ts`, `src/app/api/owner/earnings/route.test.ts`, `src/app/api/owner/connect/dashboard-link/route.test.ts`, quote route test (min fee, hold tier).
- 9c `src/lib/payments/charges.test.ts` (capture amount/key, off-session outcomes), `src/app/api/cron/charges/route.test.ts`, `src/app/api/bookings/[id]/damage-claim/routes.test.ts`.
- 9d `src/app/api/payments/balances/routes.test.ts`, webhook test (dispute events, balance checkout), booking/bid routes return `unpaid_balance`, `me/summary` test.

**E2e (desktop, mock)**
- 9b `owner-earnings.spec.ts`, `booking-cancel.spec.ts` (renter tier 2; owner cancel with fee; `tier_changed`).
- 9c `damage-claim.spec.ts` (owner files, renter disputes; protected renter accepts and sees deductible).
- 9d `balance-due.spec.ts` (blocked booking → Pay now → unblocked; offset option for owner-renters).

---

## Open questions (new)
None.

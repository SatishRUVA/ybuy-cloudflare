# Phase 14f-2c spec: paid extensions

Read ONLY this file, CLAUDE.md and the files named below. Do not explore the payments code beyond them.
Every design decision is made here; if something is missing, stop and ask rather than reading more.

## Template to copy: Phase 9d balance payments

Paid extensions work exactly like renter balance payments. Copy their shape:

| Piece | Copy from |
|---|---|
| Start Checkout (server) | `startBalanceCheckout` in `src/lib/payments/balances.ts` (lines ~100–160) |
| Webhook routing | `isBalanceCheckout` and its use in `handleStripeEvent`, `src/lib/payments/events.ts` (~115, ~272) |
| Refund side effect | `runSideEffects` → `refundPayment` in `events.ts` (~280–340): return `outcome: 'refund_required'` with `refundId`, `paymentIntentId`, `bookingId`, `amountCents` |
| Apply payment (DB) | `apply_balance_payment(o jsonb)` in `supabase/migrations/20261210120000_balances_disputes.sql` (~322–356) |
| Owner share row | `charge_owner_item(b, kind, part, gross, source_charge_id)` in `20261209120000_late_fees_damage_claims.sql` (~429) |
| Mock Checkout in e2e | balance session metadata in `e2e/mock-supabase/server.mjs` (~1026) |

Existing extension code (consolidated Dec 12): `20270108150300_rental_extensions.sql` (all extension tables and
functions, including the 3a payment database work) and `20270108150400_rental_payment_fixes.sql`.
Session 3a is done; for 3b only the app work remains.

## Session 3a: database (one migration `20270108150600_extension_payments.sql` + DB tests)

1. **Columns on `booking_extensions`:** `checkout_session_id text unique`, `checkout_expires_at timestamptz`,
   `payment_intent_id text`, `charge_id text`, `paid_at timestamptz`, `refund_id uuid`.
2. **Undo the 14f-2b payout patch.** `payout_schedule_booking`: `rental_share` always uses `pay.charge_id` again.
   `booking_owner_net_cents` and the `booking_money_check` patch: original booking only (remove extension
   rental). Extension owner shares are separate `owner_transfers` rows (step 3), so they must not also be in the
   rental share (no double payout).
3. **Extension owner transfers.** Allow `owner_transfers.kind = 'extension'` and `source_part` values matching
   `'extension:' || <extension id>` (unique key is booking + kind + part, so one row per extension). On confirm
   with `rental_cents > 0`: `charge_owner_item(b, 'extension', 'extension:' || e.id, e.rental_cents, <charge>)`
   where `<charge>` is the extension's `charge_id` when paid and `null` (platform balance) when waived. Change the
   14f-2b waived confirm to use this instead of the old patch.
4. **`begin_extension_checkout(p_extension uuid, p_session_id text, p_session_expires_at timestamptz)`**, renter
   only. Requires: status pending, not expired, `charge_class = 'charge'`, approval done if required, no other open
   checkout, and `p_session_expires_at <= expires_at - interval '5 minutes'`. Stripe Checkout lasts at least
   30 minutes (`platform_config.checkout_session_minutes`), so if the hold has less than 35 minutes left raise
   `extension_hold_too_short` ("Not enough time left to pay. Start the extension again."). Stores session id
   and expiry.
5. **`release_booking_extension`:** refuse (`extension_payment_in_progress`) while `checkout_expires_at > now()`
   and unpaid, for renter and owner alike. Expiry still releases once the checkout has expired.
6. **Confirm guard:** `charge` extensions may confirm only when `paid_at` is set (keep refusing otherwise).
   On paid confirm write ledger `extension_rental` and `extension_service_fee` with the charge id.
7. **`apply_extension_payment(o jsonb, p_actor text default 'webhook')`** (shape of `apply_balance_payment`):
   - Ignore unless `payment_status = 'paid'` and metadata `extension_id` exists. Idempotent: already paid → `already_applied`.
   - Amount ≠ `total_cents` → `ops_alert('extension_amount_mismatch', …)` + refund (below).
   - Pending and confirmable → set ids + `paid_at`, call `confirm_booking_extension`, return `outcome: 'confirmed'`.
   - Expired, released, booking changed, or confirm raises → insert a `payment_refunds` row for the full amount
     (renter refund, idempotent per extension), set `refund_id`, notify the renter ("Your extension couldn't be
     confirmed, so we refunded you."), return `outcome: 'refund_required'` with the fields `runSideEffects` needs.
8. **Request mode:** `respond_booking_extension` approving a `charge` extension sets `approved_at` and notifies the
   renter ("Approved. Pay by <hold expiry> to confirm.") but does NOT confirm.
9. Add every newly patched function to the patched-function regression test.

**DB tests (Done when):** paid confirm moves dates, writes ledger with charge id, one extension transfer linked to
the charge; waived → transfer with null source; original `rental_share` keeps its charge id in all cases;
two extensions on one booking → two transfer rows; webhook twice → one confirm; late webhook after expiry →
refund row + notification; owner release during open checkout refused; hold < 35 min → `extension_hold_too_short`;
request-mode approve does not confirm a charge extension; amount mismatch → alert + refund.

## Session 3b: app (Stripe, API, webhook, UI, e2e)

1. `src/lib/payments/extensions.ts`: `startExtensionCheckout` copied from `startBalanceCheckout`. Metadata on the
   session AND `payment_intent_data`: `{ kind: 'extension', extension_id, booking_id }`. Session `expires_at` =
   now + `checkout_session_minutes`. Idempotency key = the extension's `idempotency_key`. Call
   `begin_extension_checkout` before returning the URL; if Stripe fails, nothing is stored.
2. `POST /api/bookings/[id]/extension/checkout` → `{ url }`. Renter only. Error codes mapped to plain copy.
3. `events.ts`: `isExtensionCheckout` (like `isBalanceCheckout`, `metadata.kind === 'extension'`) routed to a
   handler calling `apply_extension_payment` with the same object shape the balance handler builds; reuse
   `runSideEffects` for refunds and emails. `refund.*` events already match by `payment_refund_id` metadata.
4. Submit: remove `extension_payment_unavailable`. Instant + charge → response says payment needed; the panel shows
   "Pay $X" (text swap to "Opening payment…", width kept) → redirect to Checkout. Request + charge → "Waiting for
   the owner"; after approval the panel shows "Pay by <time>". Return from Checkout shows "Confirming your
   payment…" until the booking updates (webhook decides, never the redirect).
5. Tests: unit for session params and expiry; webhook handler tests (paid, duplicate, late → refund); e2e paid
   instant extend through the mock Checkout, and request-mode approve → pay. Stripe test mode only.
6. Review doc with the docs/ui-motion-rules.md checklist; update `docs/api-gaps.md` booking-extend row to Built.

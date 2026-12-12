# Phase 14 decisions and working rules

The single source of truth for Phase 14 decisions. Read this file before every Phase 14 session, together with
CLAUDE.md, the session's row in docs/phase-14-plan.md and the previous review doc. If a question is answered
here, do not ask it again. Business rules still live in docs/listing-rules.md; this file says how to apply them.

## 1. How to work (Copilot)

**Decide yourself (no question needed):**
- Naming, file layout, test structure, copy wording that follows docs/ui-motion-rules.md.
- Reusing an existing pattern named in this file or in the session spec.
- Reading up to 3 extra files that are directly referenced by a file you were told to read.
- Fixing a failing test that your own change broke.

**Ask (one question, with options) before:**
- Any money rule not covered here: who pays, how much, when, refund split.
- Any permission rule: who can see or do something.
- Reading more than 3 files beyond those named, or touching staff portals.
- Editing a committed migration, changing a shared helper (test helpers, payments core), or adding a dependency.

**Never:** production data or the prod project (xwmnfnhnnxxaarbfkqrp), live Stripe keys, `next dev` for e2e,
pushing, deleting files outside your own temporary output, ending a session with passing work uncommitted.

**Session shape:** commit leftovers first → build only the row's scope → meet "Done when" → review doc with the
UI checklist → one commit → stop. If you are past half your context with no code written, stop and write what you
learned into the review doc so the next session starts from it.

## 2. Database and migration rules (learned in Phase 14)

- **Never put `_extension_` in a migration file name.** The PGlite test helper skips those (they are Postgres
  extension/cron setups). Name payment-related files `..._rental_*`.
- `supabase/migrations/20270106122100_booking_mode_types.sql` and `..._122200_booking_mode_config.sql` are verbatim
  copies from `origin/feat/booking-mode`. Never edit them. Merge `feat/booking-mode` after Phase 14.
- **Extension migrations were consolidated on Dec 12, 2026.** `20270108150300_rental_extensions.sql` holds all
  extension tables and functions (each new function written once) and `20270108150400_rental_payment_fixes.sql` the
  audit payout fixes. Proven identical to the four earlier files (catalog comparison) before the fixes were added.
  Don't add fix-on-fix migrations inside an unmerged feature: change the feature's own migration instead (allowed
  only while it has never been applied to a hosted database), or add one new migration per real change.
- **Functions changed in place (runtime patches).** Functions that existed before Phase 14 are changed by rewriting
  their live source (`pg_get_functiondef` + `replace` + `execute`, failing if the anchor is missing), which keeps
  other branches' changes. `supabase/tests/rental-extensions.test.ts` → "keeps the Phase 14 logic in every function
  it patched in place" must list every one:
  `listing_units_available`, `listing_unavailable_days`, `get_delivery_slots`, `create_booking_unchecked`,
  `respond_reschedule`, `bookings_before_write`, `pickup_slot_used`, `booking_owner_net_cents`,
  `payout_schedule_booking`, `booking_money_check`, `claim_due_transfers`, `owner_transfers_dispute_guard`,
  `record_extra_charge_fee`, `apply_stripe_money_event`, `apply_dispute_event`, `payout_reconcile_candidates`,
  `queue_transfer_reversal`, `record_transfer_result`.
  Prefer a new function over patching another one. If you must patch, raise an exception when the anchor is not
  found and add the function to that test.
- **Merging `feat/booking-mode` later:** its `20270106122400_booking_requests.sql` fully redefines
  `bookings_before_write` (and others) and sorts before Phase 14. On a database that already has Phase 14, running it
  would erase Phase 14's end-date rule. Before merging, rename its migrations to timestamps after Phase 14 and turn
  its `bookings_before_write` redefinition into a guarded patch (or re-apply Phase 14's rule after it).
- Every new table: RLS on, explicit revoke/grant, SECURITY DEFINER functions with `set search_path = ''`.
- Before Phase 14 is merged, none of its migrations are on the hosted dev project. Do not push them separately.

## 3. Decisions register (made Dec 11, 2026)

| Area | Decision |
|---|---|
| Customer theme | Marketplace palette, light only; staff portals keep the admin palette under `data-portal`. |
| Motion and UI | docs/ui-motion-rules.md; no third-party UI kits; adapt single MIT components only. |
| Profile badges | Only "Email verified". No age or ID badge until a verified source exists. |
| Blocking | Stops new messages, bookings, offers; message history stays readable; open bookings continue via Support. |
| Reports | Go to the existing Safety support queue; details length from config. |
| Booking price check | Server compares the quote's pricing inputs under lock; any change returns the new total for confirmation. |
| Extension pricing | Booking's own snapshot terms; standard bookings re-tier discounts over the whole rental; legacy bookings keep their discount %; auctions never discounted; legacy auctions → Support. |
| Small totals | $0 → confirm server-side; below `stripe_min_charge_cents` → waived (platform-funded ledger row); never round up. |
| Approval | `listings.booking_mode`; request mode holds for `booking_request_hours`; owner approves first, renter pays after. |
| Return window | Renter picks one; original preselected if free; original released only on confirm. |
| Extension payment | Stripe Checkout like balance payments; ≥ 35 min of hold left to start; webhook confirms; redirect never confirms; late/mismatched payment → automatic full refund + notification. |
| Extension payouts | Separate `owner_transfers` row per extension, created with the rental share, same eligibility, no Stripe-fee deduction (platform pays); paid ones wait for their charge id; waived ones use platform balance. |
| Extension refunds | Use the refund row's `owner_cents` (≤ the extension rental); full auto-refund sets it to the rental; after payout, reverse via `transfer_reversals` targeted at that transfer. |
| Extension disputes | A dispute on the extension charge pauses only that transfer; a cancelled/refunded booking cancels unsent extension transfers; extension issues never touch the rental share. |
| Rental share refunds | Subtract every refund row where `extension_id is null` (pre-Phase-14 behaviour). Built Dec 12. |
| Failed payout with a queued clawback | Cancel the unsent clawback (and its untouched overflow deduction); the retry is recomputed from refunds, so the refund is recovered once. All transfer kinds. Built Dec 12. |
| Extension refund after payout | Clawback from that extension's transfer only (`queue_owner_transfer_reversal`, trigger on refund insert). Built Dec 12. |
| Compliance items | Out of scope; tracked in docs/launch-checklist.md §5a. |

## 4. Audit findings (Dec 11, 2026)

| # | Finding | Fix in |
|---|---|---|
| A1 | Chat photos are uploaded as the original file (`message-thread.tsx` → `storage.upload(path, file)`), so phone photos keep EXIF data including GPS location, which the other person can download. Handoff photos are re-encoded and safe. | Session 4 |
| A2 | `docs/api-gaps.md`: `booking-late` was built in 14f-1 but still says Planned; `booking-extend` needs its status after 3b. | Session 4 (late), 3b (extend) |
| A3 | Running-late UI: 375px, keyboard, reduced-motion and contrast checks still open (14f-1 review). | Session 4 |
| A4 | Search e2e: two distance-option locators fail on `main` too; Turnstile fix needs one re-run. | Session 9 |
| A5 | Staff can't yet view chat photos attached to a message report (private bucket, parties only). | Phase 15 (staff portals) |
| A6 | `booking_owner_net_cents` refund filter and post-payout extension refunds (see §3). | Done Dec 12 (R1) |
| H1 | Security test: `viewer_has_blocked` callable by anonymous users, not reviewed. | Done Dec 12 (R1, added to the reviewed list) |
| E1–E3 | New e2e failures: home label contrast, owner dashboard muted-text contrast, ambiguous locator in safety spec. | R2 |

## 5. Pre-made decisions for the remaining sessions

### Session 3b: extension payments app
Follow docs/phase-14f-2c-spec.md "Session 3b" and §3 above. Reconciliation caller: `src/app/api/cron/payouts/route.ts`
(add `extensionsMissingCharge`: fetch the PaymentIntent's latest charge and call the backfill). The extension panel
shows a countdown to the hold expiry while unpaid ("Pay by 3:40 PM"). Cancel during an open Checkout is refused
with "Finish or close the payment page first."

### Session 4: pickup checklist + fixes
- Checklist card on the renter's pickup leg, before the PIN is shown: 1) "Check the item works", 2) "Check it matches
  the owner's condition photos", 3) "Give your PIN". The PIN stays hidden until 1 and 2 are ticked (local UI state).
  Before pickup only the owner records condition (`pickup_condition`); the renter adds photos right after pickup when
  accepting or flagging the condition (`respond_condition`). Never upload photos that aren't passed to the server.
- A1: re-encode chat photos before upload using the same pipeline as handoff photos
  (`prepareListingPhoto` from `src/lib/images/compress.ts`), which drops EXIF. Add a unit test that the uploaded
  blob is the re-encoded one.
- A2 (booking-late row), A3 checks.

### Session 5: receipt page
- Renter only. New SECURITY DEFINER RPC `booking_receipt(p_booking uuid)` (renter of the booking only).
- Lines from the booking's stored breakdown (`rental_cents`, `discount_cents`, `service_fee_cents`,
  `delivery_cents`, `installation_cents`, `protection_cents`, `tax_cents`, `total_cents`; the shape returned near
  line 213 of `20261228120000_reference_numbers.sql`), then one block per confirmed extension (rental, fee,
  "No charge" when waived), then refunds and balance payments from `money_ledger` (renter party) and
  `payment_refunds`. Points used come from the booking quote if present.
- Card: "Card ending 1234" from `booking_payments.card_last4`. No card brand (not stored; don't add it).
- Show the booking public code, dates, item, owner first name, paid date. Holds are shown as "Refundable hold
  (not charged)" only if captured is false.
- `@media print`: hide nav/footer/buttons; "Print or save as PDF" button calls `window.print()`.
- Owners do not get this page (their statements are the earnings page).

### Session 6: Account → Receipts and Tax forms
- Receipts: list of the renter's paid bookings (newest first, 20 per page) linking to each receipt.
- Tax forms: shown only to users with a payout account. Text: "Tax forms for your earnings are issued by Stripe."
  Button "Open Stripe dashboard" (reuse `src/components/owner/stripe-dashboard-button.tsx`). If Connect
  `requirementsDue` is not empty, show "Stripe needs more information" with the existing onboarding link.
  No thresholds, amounts or tax advice.

### Session 7: safety page + home
- `/safety` content lives in `src/lib/help/safety.ts` (same shape as `faq.ts`). Sections: Before you meet, At
  pickup, If something goes wrong (call 911 first, then Report a problem), How protection works (payment held until
  pickup; damage cover up to the item's value; numbers from config), Report or block someone, Blocked people link.
  Linked from Help and the footer. No claims that aren't true in the code.
- Home (signed out): reuse `src/components/home/*`. Listings first on phones; three trust points: "Everyone verifies
  their email" / "Payment is held until pickup" / "Damage covered up to the item's value"; "How renting works":
  Find it nearby / Book and pay on YBuy / Pick up with a PIN.

### Session 8: motion + UI sweep
Fix 14b against docs/ui-motion-rules.md (no stagger on re-render, nothing over 500 ms outside peaks, toast stack of
3 with 4 s and pause on hover, success check on Booked/Pickup confirmed/Report sent/Payment saved, button states).
Then check every customer route at 375px and 1280px; record each route in the review doc.

### Session 9: wrap-up
Missing e2e (happy paths 14c–14h; refusals for blocked users; paid extension), A4 re-run, docs/launch-checklist.md
§6 test script, docs/api-gaps.md, Phase 14 summary + Phase 15 follow-ups (include A5).

## 6. Before merging Phase 14 (owner)
1. `pnpm check` and `pnpm check:e2e` pass locally.
2. Push the branch, open the PR, CI green.
3. Merge to main (CI applies dev migrations, deploys). Then merge `feat/booking-mode` (expect its two copied
   migrations to be identical).
4. Run docs/launch-checklist.md §6 on the dev site with Stripe test mode.

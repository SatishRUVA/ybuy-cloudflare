# Phase 14 summary

## Shipped

| Sub-phase | Result | Commits |
|---|---|---|
| 14a | Light marketplace tokens; staff theme stays separate. | `3b7d64a` |
| 14b | Customer motion, responsive dialogs, toasts and reduced-motion support. | `e93447d` |
| 14c | Server-backed search sorting and filters, mobile map preview, saved and request links. | `c8b16bc`, `cff9a71` |
| 14d | Profiles, reports, blocking and database-enforced interaction restrictions. | `63c1865`, `ac75688`, `8737961` |
| 14e | Responsive messenger, read receipts, private photos and typing presence. | `e922a53` |
| 14f-1 | Booking pricing snapshots and stale-quote checks; running-late messages. | `fa72236` |
| 14f-2a/b | Extension reservations, pricing, return windows, approval and zero/waived confirmation. | `1d28fb9`, `33d8e57`, `1dccc8f` |
| 14f-2c and audit | Paid extension Checkout and webhook, ledger, refunds, payouts and reconciliation; migration consolidation and payout fixes. | `36f798a`, `0596162`, `eeb6a3f`, `3bbbfb2` |
| 14f-3 | Renter pickup checklist and chat-photo metadata removal. | `c722d8e`, `ad1cf08` |
| 14g | Renter receipts, printable totals and refunds, account receipt list and Stripe tax-forms card. | `c167bc8`, `3711932`, `1897c2e`, `c118371` |
| 14h | Safety page, Help/footer links and signed-out home. | `412eb48` |
| 14i | Motion corrections and customer route responsive sweep. | `90eef6c`, `4097faa` |
| 14j | E2E coverage, blocked-booking response and Windows test stabilization; payment-return refresh. | `27798c5`, `9f9ce42` |
| R2 | Settled-animation accessibility scans and safety locator fix. | `5856093` |

## Migrations added

The two `20270106122100_booking_mode_types.sql` and `20270106122200_booking_mode_config.sql` files
are verbatim copies from `feat/booking-mode`. The remaining Phase 14 additions are:

- `20270107120000_search_rating_sort.sql`
- `20270108120000_user_safety.sql`, `20270108130000_user_safety_followup.sql`
- `20270108140000_messenger_receipts_photos.sql`
- `20270108150000_rental_pricing_terms.sql`, `20270108150100_running_late.sql`,
  `20270108150200_rental_charge_policy.sql`
- `20270108150300_rental_extensions.sql`, `20270108150400_rental_payment_fixes.sql`
- `20270108150500_booking_receipt.sql`, `20270108150600_booking_receipt_list.sql`

See [phase-14-decisions.md](./phase-14-decisions.md) for guarded runtime patches and merge ordering.
Do not edit migrations applied to a hosted database.

## Decisions and limits

- Booking terms, prices, return availability and payment outcomes remain server/database decisions.
  Paid extensions are confirmed by webhook, never by the Checkout redirect. Zero and sub-minimum
  charges are confirmed server-side; the latter are waived by the platform. Late or mismatched
  extension payments are refunded.
- Original and extension owner shares use separate transfers. Extension refunds and disputes affect
  the extension transfer; the platform pays its Stripe fees.
- Blocking prevents new messages, bookings and request replies; history remains readable and open
  bookings continue through Support. Only email verification is shown as a profile badge.
- Receipts are renter-only; Stripe issues tax forms. Protection is optional; the safety page makes no
  blanket damage-coverage or payout-timing guarantee.
- Local mock E2E does not validate Realtime WebSocket presence. Manual keyboard/visual safety-page
  inspection and launch compliance and legal work remain; see [launch-checklist.md](./launch-checklist.md).

## Phase 15 follow-ups

- **A5:** staff cannot view private chat photos attached to reports.
- Add points to receipts when checkout redemption exists and records points used.
- Address the **18 pre-existing main E2E failures** identified in the Dec 11 audit. This is a historical
  baseline, not a claim that all 18 still fail: Phase 14 subsequently fixed some locators and axe timing.
  See [phase-14-audit.md](./phase-14-audit.md) and [phase-14j-review.md](./phase-14j-review.md).
- Before merging `feat/booking-mode`, rename its remaining migrations to sort after Phase 14 and turn
  its `bookings_before_write` redefinition into a guarded patch, preserving Phase 14's end-date rule.
  The two copied booking-mode migrations above must remain identical. Dev has `20270106122100` and
  `20270106122200`, but not `20270106122300` or `20270106122400`.
- Windows Vitest workers are capped at two after full-suite timeouts under load; keep the cap until
  the underlying performance issue is resolved.
- Investigate the ten slowest database test files in the Windows baseline (sum of reported test
  durations, excluding setup and unreported short tests; all under `supabase/tests`):

  | File | Time |
  |---|---:|
  | `rental-extensions.test.ts` | 138.3s |
  | `auctions.test.ts` | 136.8s |
  | `listings-rls.test.ts` | 119.6s |
  | `search.test.ts` | 103.9s |
  | `listing-wizard.test.ts` | 95.9s |
  | `bookings.test.ts` | 86.0s |
  | `listing-rules-v2.test.ts` | 74.7s |
  | `dashboards.test.ts` | 72.3s |
  | `rls.test.ts` | 68.6s |
  | `admin-foundation.test.ts` | 63.5s |

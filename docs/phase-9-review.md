# Phase 9 review: money after the booking

## Built (9a–9d)
- **9a**:
  - an append-only `money_ledger`
  - several refunds per payment
  - Stripe fee capture
  - owner transfer items with deductions, retries and reconciliation
  - `booking_money_check`
- **9b**:
  - pricing config (minimum fee, hold tiers, protection offer and kill switch)
  - snapshots of item value and tax
  - the cancellation policy, and the owner fee and limit
  - transfer reversals
  - the earnings page
  - the cancel UI
- **9c**:
  - late fees
  - hold settlement (one capture, then the saved card)
  - the fee payer
  - damage claims with evidence
  - the damage waiver
  - the bank confirmation page
- **9d**:
  - renter balances (block, Pay now, offset)
  - chargebacks
  - notifications for Phase 9 events
  - ops alert emails
  - dashboard money labels
  - the 9c retry and deadline fixes

## Test files
- DB: `money-ledger`, `refunds-multi`, `payouts`, `owner-deductions`, `pricing-config`, `protection-offer`, `cancellation`, `owner-cancel`, `tax-refunds`, `transfer-reversals`, `earnings`, `late-fees`, `damage-claims`, `damage-waiver`, `renter-balances`, `disputes`
- E2e: `owner-earnings`, `booking-cancel`, `damage-claim`, `balance-due`
- Known flaky: `flaky-earnings-paging` and `flaky-dashboard-pause` in api-gaps (Phase 11a).

## Decisions
- Amounts and keys come from SQL only, and every movement writes a ledger row.
- Owner items are tied to the charge that funded them. Waiver payouts and offsets are paid from the platform balance.
- The platform absorbs a lost chargeback unless support recovers it from the owner.
- Before launch:
  - Manual steps: `damage-dispute`, `chargeback`, `owner-cancel-review`, `payout-failed`, `manual-dashboard-refund`, `balance-waive`.
  - Legal and tax review: `tax-review`, `legal-protection`.

## Open questions
None.

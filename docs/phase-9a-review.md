# Phase 9a review: ledger, refunds, transfers, deductions

## Built
- Migration `20261207120000_payouts_ledger.sql`: payout config, `money_ledger` (append-only), `ops_alerts`, `payment_refunds` with several rows per payment (one per reason), `booking_payments` charge/fee/refunded columns, `owner_transfers`, `owner_deductions`, the payout and event functions, and `booking_money_check`. Cron: `20261207120100_extension_payouts_cron.sql`.
- `src/lib/payments/{transfers,fees,payouts}.ts`, `POST /api/cron/payouts`, money events in `events.ts`, and refunds keyed by row.

## Tests to run
- DB: `money-ledger`, `refunds-multi`, `payouts`, `owner-deductions`. Re-run: `payments`, `no-show-refunds`, `connect`, `holds`, `handoff`, `early-return`, `unresolved-handoffs`.
- Unit and routes: `transfers.test.ts`, `fees.test.ts`, `cron/payouts/route.test.ts`, `stripe/webhook/route.test.ts`, `cron/handoffs/route.test.ts`.

## Decisions for you
1. The Stripe refund key is now `refund:<row id>`. Refunds still pending from before the migration get a new key. A retry could refund twice only if a previous attempt reached Stripe but was never recorded.
2. A rental share isn't sent until the charge id is known.
3. Ops alerts are stored as rows only for now. Emailing them is 9d.
4. If Stripe doesn't answer a transfer, the item stays `pending` and reconciliation retries it.
5. `booking_money_check` covers one checkout charge. 9c extends it.

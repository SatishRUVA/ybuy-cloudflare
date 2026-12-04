# P0/P1 fixes phase review

## Built

- Reused open balance Checkout sessions; expired stale sessions before replacement; duplicate
  balance payments now queue an idempotent refund, ledger entry, and ops alert.
- Kept exact addresses visible to the paid renter through live booking states; skipped suspended
  bidders with an auction event; ignored out-of-order refund statuses.
- Added quote-increase confirmation before booking/Checkout, regression coverage, real concurrent
  Book now/close-window testing, and the local Vault setup note.
- Updated listing/flow documentation and `rules-audit.md` (127 tested, 7 untested, 0 docs-only).

## Validation

- Balance 11/11, refunds 6/6, auctions 39/39, dashboards 18/18, listing wizard 27/27,
  pickup windows 6/6, payments 14/14.
- Local concurrency: booking 3/12, bids 1/8, Book now race one offer, PIN race one handoff.
- Full DB: 539 passed, 9 failed. Afterward corrected the stale 99% config expectation; the legacy
  refund test passed in isolation after timing out in the full run. Seven unrelated failures remain
  across hardening, damage claims, disputes, unresolved handoffs, listing rules and listing detail.
- Stripe webhook route tests: 16 passed, 5 failed on existing email/payload expectations.

## Decisions and open questions

- A higher server re-quote requires explicit renter confirmation; equal/lower totals proceed.
- Policy questions remain: cancellation refunds, no-show outcomes, claim deadlines/capture rules,
  and whether weekday-only listings should allow weekend returns.

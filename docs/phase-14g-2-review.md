# Phase 14g-2 review

## Built
- Account receipt list links to paged booking receipts; refund-pending and refunded payments with a recorded `paid_at` remain listed.
- Account tax-form section directs owners to Stripe Express and links to onboarding when requirements remain due.
- Updated the tax-status API-gap entry.

## UI checklist
- At 375px, account receipt list and receipt page have no horizontal overflow.
- Receipt links have a 44px minimum hit area; pagination reaches the second page.
- Stripe tax-form information, dashboard action, and outstanding-requirements link are visible.
- Receipt page honors reduced motion and print-only content behavior.

## Tests
- `pnpm build:e2e` — passed.
- `pnpm q:e2e:file e2e/receipt.spec.ts` — 2 passed; 375px layout checks passed.
- `pnpm q:unit` — 1,336 passed; two unrelated portal tests timed out (`control-views.test.tsx`, `support-views.test.tsx`).
- `pnpm q:types` and `pnpm q:lint` — passed.

## Decisions and open questions
- Refunded bookings retain receipt access; the payment must have a non-null `paid_at`.
- Stripe issues tax documents; YBuy does not host them. No open questions.

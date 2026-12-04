# Phase 13c review

Built short public reference numbers for bookings, receipts, charges, refunds, payouts, listings, auctions, claims, disputes and support tickets. Added a collision-checked generator, backfill, insert triggers, unique indexes, `bookings.terms_version` and `booking_payments.card_last4`. Replaced staff search with full `BK-`/`RC-`/`RF-`/`PO-`/`LS-`/`AU-`/`CL-`/`DP-`/`SP-` lookup plus card-last-four search; UUID remains the key and Stripe IDs stay masked. Dashboard/read models, booking creation, emails and dashboard cards now expose the customer-facing code. Added the confirmation-time rental-agreement PDF route and link.

Decisions: the existing checked `create_booking` wrapper was renamed and decorated, preserving rate limits, feature flags and listing rules. Agreement text is generated from stored terms and snapshot amounts; no staff editing. Contact details remain masked.

Test files: `supabase/tests/reference-numbers.test.ts`, `supabase/tests/staff-search.test.ts`, `supabase/tests/bookings.test.ts`, `supabase/tests/dashboards.test.ts`, `supabase/tests/notifications.test.ts`, `supabase/tests/payments.test.ts`, `src/lib/notifications/email.test.ts`, `src/lib/documents/agreement-pdf.test.ts`. `pnpm q:types` and `pnpm q:lint` pass.

Open questions: apply the new migration to the live target; mock/E2E fixtures still need codes. Admin/Control module screens remain 13e–13l.

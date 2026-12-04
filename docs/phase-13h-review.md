# Phase 13h review

Built:
- `20261229120000_customer_help.sql`: `DP-` dispute cases, messages, private evidence bucket, customer `open_dispute`/`reply_dispute`/`customer_help`, staff `staff_disputes`/`staff_dispute_act`, payout hold and release, audit rows, approvals over the refund limit.
- Customer Help now has a dispute section (`#dispute`) with case opening, evidence upload, 48-hour response target, case list and replies. Booking pages link there with their booking reference.
- Admin `Disputes` page lists cases with stage filter, CSV, detail panel, assign/ask/decide actions. Contact details stay masked; decisions over limit go to Approvals.
- Shared `GatedPortalPage`, `useStaffData`, `useStaffAction` and `Badge` primitives.

Test files to run:
- `pnpm q:unit:file supabase/tests/customer-help.test.ts`
- `pnpm q:unit:file src/components/help/dispute-flow.test.tsx src/components/portal/disputes-view.test.tsx`

Decisions: support questions stay `SP-` tickets; money/problem reports become `DP-` cases. Opening a case pauses the owner transfer; resolving the last open case reschedules it. Stripe money movement is not performed by these RPCs.

Open questions: mock Supabase storage still needs dispute-evidence support for e2e; live target needs the 13c/13h migrations applied.

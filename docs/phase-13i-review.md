# Phase 13i review — support inbox and reviews

## Built
- `supabase/migrations/20261231000000_marketplace_support.sql`: ticket metadata on `support_requests`, staff-only `support_messages`, saved replies, surveys and review report/hidden metadata. Filters, priorities, tags, channels and limits are config tables, not code constants.
- RPCs: `staff_support_inbox(p_filter)` with all eight filters and metrics; `staff_ticket_detail(p_ticket)`; `staff_ticket_action(p_ticket,p_action,p_reason,p_code,p_payload)` for `assign`/`escalate`/`reply`/`internal_note`/`tag`/`resolve`. Resolve sends a one-tap survey.
- `staff_saved_replies()` and super-only `staff_saved_reply_upsert()`; `staff_reviews(p_filter)` and `staff_review_action()` for `hide`/`keep`/`dismiss_report`. Rating values are never written.
- `src/components/portal/support-views.tsx` plus `/admin/support` and `/admin/reviews` render the queues, conversation, customer context and reason-code dialogs.
- `20270101130000_support_inbox.sql` fixes assignment shadowing and review-flag appends without changing ratings.

## Test files
- `pnpm q:unit:file supabase/tests/marketplace-support.test.ts` — 3 passed.
- `pnpm q:unit:file supabase/tests/support-inbox.test.ts` — 6 passed.
- `pnpm q:unit:file src/components/portal/support-views.test.tsx` — 4 passed.

## Decisions
Customer-facing text stays in `support_requests`/non-internal `support_messages`; internal notes are staff-only through RPCs. All refusals return `{ok:false,code}` and write an audit row.

## Open questions
- Survey URL/email routing remains a product decision; the database records the one-tap survey token.

# Phase 13f review — dashboard and marketplace actions

## Built
- `supabase/migrations/20261231000000_marketplace_support.sql`: exact portal contracts `admin_daily_stats(p_range text)`, `staff_users`, `staff_owners`, `staff_listings`, `staff_bookings`, `staff_auctions` and unified `staff_*_action` wrappers. Every RPC is `SECURITY DEFINER`, calls `staff_assert()` first, refuses with `{ok:false,code}`, audits, and returns camelCase JSON.
- `src/components/portal/marketplace-views.tsx` plus `/admin/users`, `/admin/owners`, `/admin/listings`, `/admin/bookings`, `/admin/auctions` and dashboard stats use those RPCs; the UI only formats and asks for a reason code.
- Config tables hold page size, range labels and reason limits. Existing privileged business functions decide money, status, holds and auction rules.
- `20270101130001_auction_portal_actions.sql` restores the portal's `offer`/`flag` labels alongside `offer_next`; no later migration was edited.

## Test files
- `pnpm q:unit:file supabase/tests/marketplace-support.test.ts` — 3 passed.
- `pnpm q:unit:file supabase/tests/admin-foundation.test.ts` — 17 passed.
- `pnpm q:unit:file supabase/tests/admin-modules.test.ts` — 8 passed.
- `pnpm q:unit:file src/components/portal/marketplace-views.test.tsx` — 6 passed.

## Decisions
The auction function is dropped/recreated without a default in the new migration so the later contract can replace it. Aliases keep both the original and later action labels valid.

## Open questions
- None for the marketplace portal; live verification still needs the Phase 13 migrations applied to the target database.

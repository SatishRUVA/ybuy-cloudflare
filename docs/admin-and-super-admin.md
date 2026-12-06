# YBuy Admin and Super Admin portals — complete reference

This is the consolidated reference for the implemented staff portals. It combines the
role model in `docs/admin-portal-spec.md`, the Phase 13 build plan in
`docs/phase-13-plan.md`, the customer-facing help contract in
`docs/help-and-reference-numbers.md`, and the per-phase review docs.

## Principles

- **One app, one database.** The portals are Next.js routes under `/admin` and
  `/control` on the same Supabase project. There is no second backend.
- **The database decides.** Every staff action is a `SECURITY DEFINER` RPC that calls
  `staff_assert()` first, applies its guardrail, writes an insert-only
  `admin_audit_log` row, and only then changes data. The UI only formats and asks for
  a reason/confirmation code.
- **Config, not code.** Business numbers come from `platform_config` and are changed
  through versioned `config_versions`, never by editing the row in place.
- **Money stays honest.** Stripe is the source of truth and `money_ledger` is ours.
  No portal writes a ledger row, completed booking amount, rating or payout status.
  Refunds and payouts are requested server-side and performed by Stripe with
  idempotency keys; no success is simulated in the browser or mock.
- **Snapshots remain authoritative.** Running auctions keep their rule snapshots;
  bookings keep their price/tax and agreement version.

## Roles

| Capability | Admin | Super Admin |
|---|---|---|
| Admin portal pages and actions | Yes | Yes |
| Refund/dispute decisions | Up to configured per-refund and daily limits | Unlimited; approves over-limit requests |
| Contact details | Masked until an audited Reveal with reason | Shown |
| Private renter–owner messages | Open only with a logged reason | Open only with a logged reason |
| Control center | No | Yes |
| Approvals queue | No | Yes |
| Invite, disable, change role/limits of staff | No | Yes |
| Audit log | Own actions | All actions |
| Edit ledger, ratings, completed bookings, payout status, own access | No | No |

Staff roles are separate from the person's renter/owner account. Nobody can change
their own role, status or limit, and at least one active Super Admin always remains.
Disabling staff revokes their sessions.

## Sign-in and session security

- Admin: `/admin/sign-in` — demo `admin@demo.test`.
- Super Admin: `/control/sign-in` — demo `superadmin@demo.test`.
- Flow: email code → TOTP (AAL2) → `staff_me` role check. A mismatched account is
  signed out. A Super Admin can enter `/admin` from the Control shell on the same
  AAL2 session.
- Sensitive actions require a fresh TOTP inside `staff_reauth_minutes` plus a reason
  and the 6-digit confirmation code. Contact Reveal and message open also require a
  logged reason. Idle timeout and sign-in history are enforced server-side.
- Every portal page is wrapped by `GatedPortalPage` / `loadPortalPage`; UI hiding is
  never the permission check. All browser staff calls use `callStaffRpc`.

## Admin portal (`/admin`)

Shell: sidebar, compact global `staff_search`, cross-portal link, account menu,
loading/empty/error/no-access states, shared data table, detail panel and reason-code
dialog. Search finds people, bookings, listings, payments, tickets and disputes by
name, email, phone digits, public code, Stripe ID or card last four; contact data
stays masked until Reveal.

| Route | Purpose | Main actions |
|---|---|---|
| `/admin` | Dashboard: counts, GMV/revenue/refunds, charts and funnel for today/7/30/90 days | Drill into filtered lists |
| `/admin/customers/[id]` | Investigation profile: overview, signals, linked accounts, timeline, tabs | Reveal, open messages, add note, queue email, quick actions |
| `/admin/users` | Everyone, with account status | Open profile |
| `/admin/owners` | Payout status, held earnings, listings, rentals, fees, cancellations | Pause, re-enable, release cancel review, payout reminder |
| `/admin/listings` | Review queue and all listings | Approve, ask for changes, reject, pause, remove, flag |
| `/admin/bookings` | Payment breakdown, hold, agreement, handoff legs | Cancel per policy, settle missed handoff, move pickup, open dispute |
| `/admin/auctions` | Rule snapshot, bid timeline, winner and payment window | Pause, resume, cancel, offer/offer_next, flag |
| `/admin/transactions` | Ledger rows, Stripe IDs (masked), status | View |
| `/admin/payouts` | Scheduled, held, sent and failed transfers | Retry failed |
| `/admin/refunds` | Refund requests/history and policy result | Request within limit or send for approval; mark real provider result |
| `/admin/disputes` | Cases from Help and staff, evidence, statements, stage, assignee | Assign, ask for response, decide (over limit → approvals), close |
| `/admin/support` | Inbox with eight filters, metrics, conversation and customer panel | Assign, escalate, reply, internal note, tag, resolve + survey |
| `/admin/reviews` | Reviews, reports and automatic flags | Hide, keep, dismiss report; ratings are never edited |
| `/admin/promotions` | Points activity, campaigns, referrals | Hold suspicious points |
| `/admin/account` | Server-owned staff role and limits | View only |

### Customer profile

Opened from global search, Users, a ticket, a dispute or a linked account. It shows
masked contact details, card last four, verification, rating, bookings, listings,
spent/earned, disputes, open tickets, balance owed and owner payout status. Automatic
signals include recent disputes, chargebacks, unpaid balances, restriction history,
payouts disabled, cancellations and review reports. Linked accounts share a card
fingerprint, device, phone or bank account. Tabs cover timeline, bookings, money,
messages, support, devices/links and append-only staff notes.

### Support inbox

Filters: `all_open`, `mine`, `unassigned`, `overdue`, `high_priority`, `waiting`,
`resolved`. The three-column view is ticket list → conversation → customer panel.
Bodies, tags and causes travel through `p_payload`; internal notes stay staff-only.
Resolving sends a one-tap satisfaction survey. Response targets are config-backed.

## Super Admin control center (`/control`)

Monochrome theme. Every screen reads config tables or server-derived health/audit
data; no Vault secret or provider key is exposed.
Configuration lists are complete, with server-side search. Support and callback
settings belong to the Support group; the Support page saves changed settings
through the versioned configuration engine with a required audit reason.

| Route | Purpose |
|---|---|
| `/control` | Overview |
| `/control/approvals` | Over-limit refunds and dispute payouts; approve with code or deny with reason |
| `/control/config` | Current values, versions and scheduled changes; change now or later |
| `/control/support` | Support hours, holidays, time zone, phone and callback settings; audited changes |
| `/control/fees` | Renter/owner fee %, min/max and split preview |
| `/control/listing-policies` | Review/max value, new-owner review, photos, windows, categories |
| `/control/bidding-rules` | Floor, Book now, step, bids, anti-snipe, visibility, payment window, preview |
| `/control/insurance` | Protection plans and insurer providers; only key last four shown |
| `/control/delivery` | Delivery toggle, fee/distance/window limits and ZIP areas |
| `/control/tax` | Jurisdiction rates, taxable items and provider |
| `/control/rewards` | Points value, multiplier, campaigns, bonuses, cap, expiry, preview |
| `/control/flags` | Rollout %, environment, schedule and emergency off |
| `/control/staff` | Invite, role, refund limits, reset MFA, disable |
| `/control/history` | Every config version with revert/cancel |
| `/control/audit` | All staff actions and refusals, including pending approvals |
| `/control/health` | Cron/webhook/email/session/config health with Run now where safe |
| `/control/security` | AAL2/re-auth/security posture |

Versioned configuration validates cross-field rules (floor < Book now, review value
< max item value, min fee <= max fee, per-refund <= daily), then applies through
pg_cron at `effective_at`. Revert creates a new version; nothing is overwritten.

## Customer Help → staff handoff

One Help entry point on the main site and "Get help" on every booking page.

- Questions → Support ticket `SP-` → `/admin/support`.
- Not-as-described, missed handoff, unrecognised charge, rejected damage claim,
  late/unreturned item → Dispute `DP-` → `/admin/disputes`.
- Safety/harassment → High-priority Support ticket tagged Safety.
- Content reports → Listings or Reviews & reports.

Disputes carry evidence in the private `dispute-evidence` bucket, a 48-hour response
deadline, a shared `DP-` number and a payout hold while open. Over-limit decisions
become approval requests instead of resolving immediately.

## Public reference numbers

Format: two-letter prefix, dash, six characters from
`23456789ABCDEFGHJKLMNPQRSTUVWXYZ` (no `0/O/1/I`), e.g. `BK-7K4Q2M`. UUIDs remain
internal; codes are shown to customers and accepted by global search.

| Prefix | Record |
|---|---|
| `BK-` | Booking; also names the rental agreement (`BK-… agreement, version 2026-11`) |
| `RC-` | Receipt/charge |
| `RF-` | Refund |
| `PO-` | Payout |
| `LS-` | Listing |
| `AU-` | Auction/bidding window |
| `CL-` | Damage claim |
| `DP-` | Dispute case |
| `SP-` | Support ticket |

Handoff PINs are four digits and are never reference numbers. Customers never see
user IDs, Stripe IDs, internal notes or assignee names.

## Implementation map

- Shell and navigation: `src/components/portal/portal-shell.tsx`, `portal-nav.ts`,
  `gated-portal-page.tsx`, `global-search.tsx`.
- Views: `customer-profile-view.tsx`, `marketplace-views.tsx`, `money-views.tsx`,
  `disputes-view.tsx`, `support-views.tsx`, `control-views.tsx`, `rewards-views.tsx`,
  `account-view.tsx`.
- Customer Help/dispute UI: `src/components/help/dispute-flow.tsx`.
- Database contracts: `supabase/migrations/20261225120000_admin_foundation.sql`,
  `20261231000000_marketplace_support.sql`, `20261231000100_money_rpc.sql`,
  `20261231000200_control_rewards.sql`, `20270101120000_admin_modules.sql`,
  `20270101130000_support_inbox.sql`, `20270101130001_auction_portal_actions.sql`.
- Mock/e2e: `e2e/mock-supabase/server.mjs`, `e2e/portal.spec.ts`,
  `scripts/demo/seed.mjs`.

## Verification

Focused test files (run only what changed):

- `pnpm q:unit:file supabase/tests/admin-foundation.test.ts`
- `pnpm q:unit:file supabase/tests/marketplace-support.test.ts`
- `pnpm q:unit:file supabase/tests/admin-modules.test.ts`
- `pnpm q:unit:file supabase/tests/money-rpc.test.ts`
- `pnpm q:unit:file supabase/tests/admin-money.test.ts`
- `pnpm q:unit:file supabase/tests/support-inbox.test.ts`
- `pnpm q:unit:file supabase/tests/control-rewards.test.ts`
- `pnpm q:unit:file src/components/portal/*.test.tsx`
- `pnpm q:types`, `pnpm q:lint`
- `pnpm build:e2e`, then `pnpm q:e2e:file e2e/portal.spec.ts` (desktop project)

## Deployment notes and open items

- Apply all Phase 13 migrations and seed `admin@demo.test` / `superadmin@demo.test`
  (plus TOTP) to any hosted target before live staff sign-in works.
- Reward multiplier/expiry jobs, campaign seed rows and a point-release RPC remain
  product decisions.
- Survey URL/email routing is a product decision; the database records the token.
- The app worker must consume approval/idempotency keys and call Stripe server-side;
  the portal only requests and records results.

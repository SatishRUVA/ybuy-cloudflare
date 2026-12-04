# Phase 13 plan: Admin and Super Admin portals

Implement `docs/admin-portal-spec.md` and `docs/help-and-reference-numbers.md`. Reference UI:
`public/ybuy-admin-prototype.html`. One sub-phase per session, each ending with `docs/phase-13x-review.md`.
Roles, audit and the config engine come first because everything else uses them.

| Sub-phase | Scope | Model |
|---|---|---|
| 13a | Two staff roles (`staff_members`, `is_staff`, `is_super_admin`), MFA (AAL2) and re-auth window, per-admin refund limits, `approval_requests`, insert-only `admin_audit_log`, staff sign-in history, seed one Super Admin from an env var. Rule defaults from the spec (bid step %, 3 bids + auto-bid, anonymous top 3, owner fee 0%, new-owner review, account statuses, `suspended` listing status) with auction rule snapshots. DB tests for every guardrail. | Opus |
| 13b | Versioned config engine (`config_versions`, validation, scheduled apply via pg_cron, history, revert). Feature flags and `flag_enabled()` inside the RPCs that use each flag. | Opus |
| 13c | Reference numbers: `public_code` generator and columns on every customer-facing record, backfill, shown on the site (booking page, emails, receipts, payouts) and searchable. Rental agreement PDF at confirmation. | Sonnet |
| 13d | Portal shell: `/admin` and `/control`, staff sign-in with MFA setup, sidebar, global search (`staff_search`), shared data table, detail panel, reason + code dialog, all states, monochrome theme for `/control`. | Sonnet |
| 13e | Customer profile: overview, watch-for signals, linked accounts (card fingerprint, device, phone, bank), timeline, tabs, Reveal and message access with logged reasons, notes, quick actions. `user_devices` capture at sign-in. | Opus |
| 13f | Dashboard (`admin_daily_stats`), Users, Owners, Listings queue and actions, Bookings (cancel, missed handoffs, move pickup), Auctions. Retire the SQL-editor steps in api-gaps. | Sonnet |
| 13g | Money: Transactions, Payouts (retry), Refunds with limits and Approvals, Stripe idempotent refunds, notifications. Approvals screen in `/control`. | Opus |
| 13h | Customer help on the main site: Help page, "Get help" on bookings, routing to tickets / disputes / claims, dispute flow with evidence upload, 48 h responses, payout hold while open, emails with numbers. | Sonnet |
| 13i | Support inbox (filters, conversation, saved replies, tags, notes, email in/out, escalate, resolve + survey, response targets) and Disputes workspace (assign, ask for response, decide → approvals). Reviews & reports. | Sonnet |
| 13j | Control center screens: fees (slider and preview), listing policies and categories, bidding rules (preview), protection and insurers (Vault keys), delivery, tax by jurisdiction, staff, history, audit log, system health, security. | Sonnet |
| 13k | Rewards and referrals: `reward_ledger`, campaigns (500-point sign-up, 100 points = $1), multiplier, referral bonus, expiry, redemption, abuse holds; behind `rewards_enabled`. | Sonnet |
| 13l | e2e for the critical workflows (listing approval, auction, refund with approval, config change, customer opens a dispute → admin decides), refused-action tests for Admin vs Super Admin, docs (runbook, api-gaps, launch checklist), seed staff and sample tickets/cases. | Sonnet |

## Rules for every sub-phase
- Every staff action is a SECURITY DEFINER RPC: role check, guardrail, `admin_audit_log`, then change.
- Never simulate a Stripe success. Refunds and payouts go through Stripe with idempotency keys.
- Nobody edits ratings, completed booking amounts, ledger rows or payout status.
- Running auctions and existing bookings keep their rule snapshots.
- Run only the tests you touch, then q:types and q:lint once. Review doc under 250 words.

# Admin and Super Admin portals: spec

YBuy's operations portal (Admin) and control center (Super Admin), fitted to how YBuy is already built.
Reference UI: `public/ybuy-admin-prototype.html`. Build plan: `docs/phase-13-plan.md`.
Customer-side help, disputes and reference numbers: `docs/help-and-reference-numbers.md`.

## Principles

- **Same app, same database.** The portals live in the existing Next.js app under `/admin` and `/control`,
  on the same Supabase project. No second backend.
- **The database decides.** Every staff action is a `SECURITY DEFINER` RPC that checks the caller's role,
  checks the action's guardrail, writes an audit row, and only then changes data. The UI never writes
  tables directly. Hiding a button is never the check.
- **Replaces the SQL editor.** Everything in `docs/api-gaps.md` that support runs by hand today (approve or
  reject listings, unresolved handoffs, owner cancel review, payout retries, disputes, refunds) becomes a
  portal action calling the same functions.
- **Config, not code.** Business numbers live in `platform_config`. The control center changes them through
  versioned changes, never by editing the row in place.
- **Money stays honest.** Stripe is the source of truth; `money_ledger` is ours. Nobody edits a successful
  payment, a completed booking's amounts, ledger rows or star ratings. Refunds go through Stripe with an
  idempotency key, then the ledger.
- **Snapshots.** Bookings already snapshot price and tax. Auctions snapshot their rules (floor, cap, step,
  max bids, anti-snipe, payment window) when they open, so a config change never alters a running auction.
- **One design system.** Admin: light, dense, YBuy tokens. Control center: the same components in a
  monochrome theme.

## Roles

Two roles only. Staff roles are separate from the person's renter/owner account.

| | Admin | Super Admin |
|---|---|---|
| Admin portal (every page and action) | ✓ | ✓ |
| Refunds and dispute payouts | Up to their limit ($200 each, $1,000 a day by default); over it goes to Approvals | No limit; approves requests |
| Contact details (email, phone, address, card, Stripe IDs) | Hidden until **Reveal** with a reason (logged) | Shown |
| Private renter–owner messages | Open only with a reason (logged) | Open only with a reason (logged) |
| Control center: fees, rules, flags, tax, protection, delivery, rewards | — | ✓ |
| Approvals queue | — | ✓ |
| Invite, disable, change role and limits of staff | — | ✓ |
| Audit log | Own actions | Everything |
| Edit ledger, ratings, completed bookings, payout status; change own access | — | — (nobody) |

- Tables: `staff_members (user_id, role: admin|super_admin, status, refund_limit_cents,
  refund_daily_limit_cents, invited_by, last_sign_in_at)`. No permission-group tables.
- `is_staff()`, `is_super_admin()` are the checks every RPC calls first. Each action then applies its own
  guardrail (limit, reason, code).
- Hard rules in the database: nobody changes their own role, limits or status; at least one active
  Super Admin always remains; a disabled staff member's sessions are revoked.
- **Guardrails instead of groups:** money limits per admin; Reveal with a reason for personal data;
  a reason and the 6-digit code for suspend, remove listing, cancel auction, refund, dispute decision and
  any control-center change; disputes and tickets are assigned to one person.
- **Security:** Supabase Auth TOTP MFA required for all staff (AAL2 checked in `is_staff`), re-entering the
  code within 10 minutes before money, role and config actions, 30-minute idle timeout, login rate limit,
  staff sign-in history.
- A third "Viewer" role (read-only, e.g. an accountant) can be added later without other changes.

## Audit log

`admin_audit_log`: id, staff user, action, module, entity type and id, previous value, new value, reason,
IP, user agent, request id, result (ok / refused / failed), created_at. Insert-only: no update or delete
grants for anyone, the service role included. Reveals and message opens are logged like any other action.
Refused attempts are logged too.

## Admin portal (`/admin`)

Sidebar: Dashboard · Marketplace (Users, Owners, Listings, Bookings, Auctions & bidding) · Financials
(Transactions, Payouts, Refunds) · Customer experience (Disputes, Support, Reviews & reports, Promotions &
rewards) · My account. Every list has server-side search, a filter, sortable columns, pages, Copy CSV, a
detail panel, and loading, empty, error and no-access states.

### Global search (top of every Admin page)
Finds people, bookings, listings, payments, tickets and disputes by name, email, phone (any 4+ digits),
reference number (`BK-`, `SP-`, `DP-`…), Stripe payment ID, or the last 4 digits of a card. Keyboard:
arrows and Enter. Backed by one `staff_search(q)` RPC over indexed columns; contact fields match but stay
masked in results until revealed.

### Customer profile (`/admin/customers/[id]`)
One page for investigations, opened from search, Users, a ticket, a dispute or a linked account.
- **Overview:** contact details (masked until Reveal), card on file (last 4), verification, rating,
  bookings, listings, spent, earned, disputes, open tickets, balance owed, payout status for owners.
- **Watch for:** automatic signals: disputes in the last 60 days, chargebacks, unpaid balances, restricted
  or suspended history, payouts disabled, cancellations, review reports.
- **Linked accounts:** other accounts sharing a card fingerprint, device, phone number or payout bank
  account, with a link to each (from Stripe card fingerprints and a `user_devices` table).
- **Tabs:** Timeline (every booking, payment, refund, ticket, dispute, review, sign-in; click to open) ·
  Bookings (with Refund) · Money (payments with Stripe IDs, payouts) · Messages (opened only with a reason) ·
  Support (tickets and disputes) · Devices & links · Notes (staff-only, timestamped, can't be edited).
- **Quick actions:** new ticket, resend an email (receipt, verification, sign-in link, payout setup link),
  payout reminder, flag, restrict (booking / listing / bidding), suspend with optional end date, reactivate.

### Modules
| Module | What it shows | Actions | Built on |
|---|---|---|---|
| Dashboard | Users, active renters and owners, live listings, pending reviews, active / completed / cancelled bookings, live auctions, open disputes and tickets, GMV, revenue, refunds, payment failures; revenue chart, bookings by category, booking funnel, growth. Today / 7 / 30 / 90 days. Each number opens its list, filtered. | view | `admin_daily_stats` refreshed by pg_cron |
| Users | Everyone; row opens the customer profile | as on the profile | `profiles` + `account_restrictions` |
| Owners | Payout status **from Stripe** (read-only), held earnings, listings, rentals, earnings, fees, cancellations | pause, re-enable, release cancel review, payout reminder | `owner_payout_accounts`, `release_cancel_review` |
| Listings | Review queue and all listings: photos, value, price, window, why it's in review | approve, ask for changes, reject (reason shown to owner), pause, remove from marketplace, flag | `approve_listing`, `reject_listing`, new `listing_staff_suspend` |
| Bookings | Payment breakdown, hold, timeline, agreement version, handoff legs | cancel per policy, settle missed handoffs (owner / renter / reschedule), move pickup, open dispute | `booking_mark_no_show` and the unresolved-handoff steps in api-gaps |
| Auctions & bidding | Rule snapshot, bid timeline (names visible to staff only), winner and payment window | pause, resume, cancel, offer to next bidder, flag | `auctions`, `bids`, offers |
| Transactions | Ledger rows: rental, fee, tax, protection, refund, owner net, Stripe IDs, status | view | `money_ledger`, `payments`, `payment_refunds` |
| Payouts | Scheduled, held (no payout setup), sent, failed with reason | retry failed | `owner_transfers` |
| Refunds | Requests and history with the policy result | refund within limit (reason + code) or send for approval | Stripe refund (idempotent) → `payment_refunds` → ledger → both notified |
| Disputes | Cases from the site and from staff: evidence, statements, stage, assignee | assign, ask for a response (48 h), decide (outcome, amount, reason; over limit → Approvals), close | `disputes`, `damage_claims`, `booking_charges` |
| Support | Inbox (below) | | `support_tickets`, `support_messages` |
| Reviews & reports | Reviews, reports, automatic flags (contact details in text, self-review) | hide (removed from the average), keep, dismiss reports | `reviews`, `content_reports` |
| Promotions & rewards | Points activity, campaigns, referrals | hold suspicious points | `reward_ledger` (13i) |

### Support inbox
- Numbers: open, overdue, average first reply, solved first time, satisfaction.
- Filters: all open, mine, unassigned, overdue, high priority, waiting on customer, resolved.
- Three columns: ticket list · conversation · customer panel.
- Conversation: status, priority, tags (Booking, Payments, Payouts, Bidding, Handoff, Account, Safety, Bug),
  messages by email or in-app, internal notes (staff only), saved replies that fill in name and amounts,
  assign to me, escalate to a Super Admin, resolve with a cause (answered, changed a booking, refunded,
  fixed account, passed to engineering). Resolving sends a one-tap satisfaction survey.
- Customer panel: status and risk flags, recent bookings with Open, Refund and Move pickup, money summary,
  other tickets, and "Open full customer profile".
- Tickets come from the site's Help page, email replies, and staff (phone calls). Response targets by
  priority: High 1 h, Normal 8 h, Low 24 h (business hours, configurable).

## Super Admin control center (`/control`)

Sidebar: Overview · Approvals · Platform configuration · Fees & commission · Listing policies · Bidding
rules · Protection & insurance · Delivery · Tax · Rewards & referrals · Feature flags · Staff ·
Configuration history · Audit log · System health · Security.

### Versioned configuration
- `config_versions (id, key, value, previous, effective_at, reason, created_by, created_at,
  status: scheduled|active|superseded|cancelled)`. `platform_config` stays what the app reads; pg_cron
  applies scheduled versions at `effective_at`.
- Flow: change → server validates (same checks as table constraints plus cross-field rules like floor <
  cap, review value < max value) → before/after → reason + code → saved now or on a date. History shows
  every version with Revert.

### Screens
| Screen | Contents |
|---|---|
| Approvals | Refunds and dispute payouts over an admin's limit: approve with the code (Stripe refund runs then) or deny with a reason the admin sees |
| Platform configuration | Every setting with current value, version, who changed it and when; click to change |
| Fees & commission | Renter fee %, min and max; owner fee % (default 0); split slider (renter pays more ↔ owner pays more); live $100 example; history |
| Listing policies | Review value, max value, new-owner review (first 2 listings over $300), photos, photo size, min resolution, open window (1–30 days), max advance (180), renewal; per-category "can be listed" and "bidding allowed" |
| Bidding rules | On/off, floor %, Book now %, step (fixed or % with a minimum), bids per renter, auto-bidding, visibility (anonymous top 3), anti-snipe, max extension, close before pickup, payment window, tie rule; live $12/day example |
| Protection & insurance | Current damage protection plans; insurer providers with API keys in Supabase Vault (only last 4 shown) |
| Delivery | On/off, max fee for both trips, default and max distance, window length, delivery areas (ZIP prefixes) |
| Tax | Rates by jurisdiction, what is taxed, provider (rate table now, Stripe Tax later). Replaces `tax_rate_bps` after tax review |
| Rewards & referrals | Points per $1, value of 100 points, multiplier, campaign dates, sign-up and referral bonus, monthly cap, expiry; live example |
| Feature flags | Per flag: on/off, environment, rollout %, emergency off (immediate, reason only). Checked by `flag_enabled(key, user)` inside the RPCs that use each feature |
| Staff | Invite (email + MFA setup), role, refund limits, reset MFA, disable |
| History, Audit log, System health, Security | As named; health shows cron jobs (with Run now), webhook backlog, email queue, errors, Stripe reconciliation |

## Rule defaults (all editable)

| Rule | Default | Note |
|---|---|---|
| Bid floor / Book now | 70% / 130% of daily price | unchanged |
| Bid step | 5% of daily price, at least $0.50 | brief said $0.50 flat |
| Bids per renter | 3, with auto-bidding | |
| Bid visibility | anonymous top 3 | |
| Owner fee | 0% | room for 3–5% later |
| New-owner review | first 2 listings over $300 | added |
| Admin refund limit | $200 each, $1,000 a day | |
| Points | 100 points = $1; sign-up 500 | value made explicit |
| Listing photos | **Confirm:** 4 at 3 MB (today) or 6 at 10 MB (brief) | |
| Delivery fee max | **Confirm:** today's limit or $100 (brief) | |
| Listing statuses | draft, pending_review, published, paused, closed, archived + `suspended` (staff removed) | rejected = draft with `review_note`; expired = closed |
| Account statuses | active, pending verification, restricted, suspended, deactivated, banned | via `account_restrictions` |

## Out of scope for now
Staff SSO, multi-currency, a separate admin domain, exports beyond CSV.

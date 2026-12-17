# Staff apps: prompts for Copilot

Run these one at a time, in order, in `D:\gigs-workspace\ybuy-cloudflare` on branch `feat/staff-apps`.
Paste each prompt whole. Check the result before you start the next one.

## Rules for every prompt (paste these at the top of each one)

```
RULES (do not break any):
- Do NOT commit, push, or create branches. Leave every change uncommitted. I review and commit.
- Do NOT edit any migration up to and including 20270108151000 (they are applied). Put database changes ONLY in
  supabase/migrations/20270108151100_staff_apps.sql, appended at the end, in a new section.
- Every staff RPC: `security definer set search_path = ''`, starts with `public.staff_assert(...)`,
  returns `{ok:false, code}` refusals via public.mp_refuse (never raise), writes public.write_admin_audit
  for every change, `revoke ... from public, anon; grant execute ... to authenticated`.
- Roles: stored 'agent' = Support agent, 'admin' = Support supervisor, 'super_admin' = Admin.
  Admins never work cases. Agents only see their team's queues (public.staff_can_see_case).
- Show only env variable NAMES, never values. Never touch .env files.
- No inline style, no arbitrary Tailwind values (run `pnpm lint:classes`). Add an @utility in
  src/app/globals.css if you need a new size.
- Use the existing building blocks: src/components/staff-app/ui.tsx (SCard, SCardHeader, Pill, SBtn,
  Chip, Banner, Kpi, KpiRow, STable, Td, Field, SInput, SSelect, STextarea, useModal/StaffModal with
  a "What happens" list), src/lib/staff/format.ts, src/lib/staff/use-staff-rpc.ts, useFrame() and
  StaffPageHeader from src/components/staff-app/staff-shell.tsx. Pages are thin server files using
  <StaffAppPage app=... path=...> (see src/app/support/performance/page.tsx).
- Copy look, layout, wording and behaviour EXACTLY from the prototype function named in each task
  (vCallbacks, vDash …). The prototypes are local files you CAN read (search them for the function):
  docs/prototypes/agent.html, docs/prototypes/supervisor.html and docs/prototypes/admin.html (in this repo).
  They are one codebase; `const ROLE` at the top picks the role. Read the function and the helpers it
  calls (hdr, tbl, kpi, pill, modal, W) before building, and match its layout (tables vs cards vs
  split views), column names, button labels and the "What happens" lines word for word. Every change opens a modal with a "What happens" list
  and ends with a toast.
- Each new RPC needs: a PGlite test in supabase/tests/staff-apps.test.ts, a stand-in in
  e2e/mock-supabase/server.mjs, and a check in e2e/staff-apps.spec.ts.
- When done run: pnpm exec tsc --noEmit -p . ; pnpm lint ; pnpm lint:classes ;
  pnpm exec vitest run supabase/tests/staff-apps.test.ts src . Fix everything that fails.
```

## Prompt 0: tidy up (5 min)

```
[RULES]
1. Delete these superseded files: src/app/admin/{approvals,cases,support,team,triage}/page.tsx and
   src/app/control/routing/page.tsx, then delete any component under src/components/staff/ that
   nothing imports any more (check with grep first) and the old tests for them.
2. In e2e/staff-apps.spec.ts the test "an agent works a case" fails at one step. Run it, find
   the step, fix the app (not the test) unless the test is wrong.
3. e2e/helpers.ts signInStaff now takes "support" | "supervisor" | "admin" | "control". Update
   every caller in e2e/*.spec.ts: agents sign in to "support", role 'admin' to "supervisor",
   super_admin to "admin" or "control".
```

## Prompt 1: rest of the agent app (scenarios X1–X11 in docs/staff-apps-scenarios.md)

```
[RULES]
Build these agent pages. Routes are already in src/lib/staff/apps.ts (navFor). Prototype
functions in brackets.
- /support/call-backs [vCallbacks]: list of case_type='callback' cases with support_callbacks
  window, attempts, status. "Schedule a call back…" creates a callback case for a customer.
  "Call" calls public.staff_callback_reveal (reason "Calling the customer back", code "callback")
  then opens tel:. "Log outcome…" reuses logCallSpec from src/components/staff-app/cases/case-actions.tsx.
- /support/customers [vCustomers, vCustomer]: search, customer card with verifications, bookings,
  payments, support history; "Open a case…" (new RPC staff_case_create) and "Schedule a call back…".
  Email/phone masked unless the role is in platform_config.support_pii_roles.
- /support/bookings [vLookup]: read-only booking lookup by code, item or name; money and timeline;
  open related case / renter / owner.
- /support/help-articles [vKB]: articles from src/lib/help/faq.ts; "Send in a case…" picks one of
  my open cases and calls staff_case_update action 'message'.
- Finance team: /support/refunds [vRefunds], /support/chargebacks [vChargebacks],
  /support/payouts [vPayouts]. Reuse existing tables payment_refunds, payment_disputes,
  owner_transfers and approval_requests; agent limit = staff_members.refund_limit_cents.
- Trust & safety team: /support/risk-flags [vFlags], /support/id-reviews [vIdReview],
  /support/takedowns [vTakedowns], /support/restrictions [vSusp]. Reuse account_restrictions,
  review_reports, user_reports, listing_review_events. Suspensions need a supervisor's approval.
- Account actions on the case screen's People card [acctActions]: warn and ID check apply now;
  restrict, suspend, block payouts and hide listings wait for Trust & safety approval.
```

## Prompt 2: supervisor app (scenarios S1–S18, X11–X15)

```
[RULES]
Build the supervisor pages (routes in navFor('supervisor')). /supervisor/cases already works
(CasesWorkspace supervisor). Prototype functions: Overview [vDash], Triage [vTriage],
Approvals and appeals [vApprovals], Team [vTeamHub, vTeamBoard: workload, people, skills matrix,
org chart], Quality reviews [vQA, uses table staff_quality_reviews], Schedules [vSchedule],
Announcements [vAnnounce, table staff_announcements], Customers / Bookings / Help articles (reuse
the agent pages with app="supervisor"), Quality and reports [vReports], Messages sent to
customers [vNotifs], Activity log [vAudit], Requests to admin [vAdminReq].
Approvals: supervisors approve agent decisions up to their own refund limit through
public.staff_decide_money_approval; above that it needs an Admin. Appeals go to a reviewer who is
not the one who made the decision. Bulk assign/transfer/priority use staff_cases_bulk.
Triage "Send to team" uses staff_case_action 'triage'.
```

## Prompt 3: Admin app (scenarios D1–D12, X16–X23)

```
[RULES]
Build the Admin pages (routes in navFor('admin')). Every settings change uses a "Review changes"
modal that lists old → new values and requires a reason, then writes to platform_config through
the existing config engine (staff_config_rows / config_versions) or a new RPC, audited.
Prototype functions: Overview [vAdminHome incl. "Requests from support" with Mark done],
Analytics [vAnalytics], Fees and pricing [vFees], Listing rules [vListingRules], Customer accounts
[vUsers], Moderation [vModeration], Categories and banned items [vCategories], Promotions
[vPromos, reward_campaigns], Who uses YBuy [vDemo, groups under demographics_min_group hidden],
Support hours [vHours], Queues and routing [vRouting, support_queues + support_category_routes],
Case rules [vCaseRules, the support_* columns on platform_config], Staff and org chart [vStaff:
invite, edit role/title/team/manager (no loops)/limit/can approve/capacity/shift/queues/skills,
remove access returns open cases to queues], Saved replies [vMacros, support_saved_replies incl.
follow_up], Message templates [vTemplates, notification_types], Roles and permissions [vRoles],
Feature switches [vSwitches, feature_flags], Service health [vHealth, staff_health + cron run],
Privacy and data [vPrivacy], Messages sent to customers and Activity log (same as supervisor).
Do NOT reuse the old pages under /admin/users, /admin/promotions etc.; they stay as they are.
```

## Prompt 4: customer side (scenarios C1–C6)

```
[RULES]
Update /help and /help/requests/[id]: show each case's status in customer words ("We're on it",
"Waiting for your reply" with the reply-by time), only messages addressed to them, never internal
notes or staff last names. Replying reopens a resolved case or starts a new case if closed, ends a
wait, and alerts the assignee (replace my_support_reply with `create or replace` at the end of
20270108151100_staff_apps.sql; never edit 20270108151000, it is applied). Add appeal within support_appeal_days (a different
reviewer is assigned) and a 1–5 rating with optional comment (support_surveys.comment). Add the
optional "About you" question in account settings with "Prefer not to say", only when
platform_config.support_about_you is true.
```

## After all prompts

Tell me when they're done. I'll check every screen against the prototypes (desktop and phone,
light and dark), run the full test suite, and make the one local commit with your noreply author.

## Prompt 1-fix: match the four Customer support pages to the prototype

```
[RULES]
Compare these pages with the prototype functions in agent.html and change them to match:
- /support/customers must follow vCustomers + vCustomer: a search card, then a TABLE (Name, Email,
  Phone, Member since, Verified, Open cases, Open button). Opening a customer shows a full-width page
  (with "← All customers"), not a split view: header card with avatar, name, masked contact, member
  since, verification pills and the buttons "Open a case…" and "Schedule a call back…"; a KPI row
  (Rentals, Listings, Support cases, Open cases); Bookings and Payments tables side by side; then
  "Support history" table with an Open button per case.
- /support/bookings must follow vLookup: a search card with the hint line, then one CARD per matching
  booking (code, item, dates, renter/owner, buttons "Open related case", "Renter", "Owner") with
  Money and Timeline side by side inside the card. No split view.
- /support/help-articles must follow vKB: a search card, the opened article as a card at the TOP
  (category · updated, title, body, "Send in a case…" and "Close"), then a GRID of article cards.
- /support/call-backs: keep it, but use the prototype's column names: Customer, Reason, When,
  Attempts, Status, and the buttons "Call" and "Log outcome…".
Keep the existing RPCs and tests working; update the e2e test to the new layout.
```

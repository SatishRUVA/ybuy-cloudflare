# Staff apps: support agent, supervisor and Admin

This builds the three staff apps from the prototypes on top of the existing staff portal, and
connects them to the customer's Help page.

## Roles

There are three staff roles. The values stored in the database stay the same, so every existing
role check keeps working. Labels come from `src/lib/staff/roles.ts`.

| Shown as | Stored as | Signs in at | Refund limit (default) |
|---|---|---|---|
| Support agent | `agent` (new) | `/admin/sign-in` | $200 per refund, $1,000 a day |
| Support supervisor | `admin` | `/admin/sign-in` | $1,000 per refund, $5,000 a day |
| Admin | `super_admin` | `/control/sign-in` | No limit |

- Existing staff stored as `admin` become Support supervisors, and existing `super_admin` staff
  become Admins.
- Supervisors still on the old $200 default move to $1,000. A limit someone set by hand is kept.
- A role change resets refund limits to the new role's defaults.
- **Agents can't** take enforcement actions (listings, owners, reviews, auctions, account status),
  reveal contact details or messages, cancel bookings, settle handoffs, decide disputes, mark
  refunds or award points. Each of these RPCs refuses an agent right after its staff check and
  writes an audit row.
- **Agents can** call a customer back. Revealing the callback number is still logged.
- **Approvals:** a supervisor approves an agent's refund request up to the supervisor's own limit.
  Anything larger, and every other kind of approval, needs an Admin.
- **Navigation:** the nav and each page are gated by role (`minRole` in `portal-nav.ts`), and the
  server RPCs refuse on their own as well.

## Support model

**Queues.** There are eight queues: Triage, General support, Call backs, Disputes and claims,
Payments and payouts, Trust and safety, Bugs, and Escalations. Each queue has:
- a team and a stream (help, tech or disputes);
- first-reply and resolve targets;
- automatic assignment on or off;
- a supervisors-only setting (Triage and Escalations).

**Routing.** When a new request comes in, the first matching rule (request type, or words in the
text) picks its queue and can set its priority. Safety words make a request urgent. A request
skips its queue and goes to triage instead if any of these apply:
- it's on the same booking as another open case;
- it mentions legal action;
- it comes from a restricted account;
- no rule matched.

**Due times.** These are counted in support hours and skip holidays, using the existing support
schedule. Urgent cases run on the clock. While support is closed, the app shows a non-urgent
timer as paused.

**Automatic assignment.** In queues that allow it, a case goes to the available agent or
supervisor with the fewest open cases who still has room under their capacity.

**Escalation.** "Ask a supervisor" moves the case to Escalations, leaves it unassigned and adds an
internal note. The customer never sees it.

## Screens

- **`/admin/support` (everyone):** support hours, your availability, the three streams, case
  counts, what's due within two hours, open cases by queue, the team's load and open call backs.
  Supervisors also see triage and escalations.
- **`/admin/cases` (everyone):** the inbox with views (all open, mine, unassigned, overdue,
  waiting, resolved; supervisors also see "asked for help"), a queue filter and search. The
  selected case opens beside the list and is part of the URL. A case shows:
  - the conversation and internal notes, with replies from saved replies;
  - the customer and their booking;
  - actions: assign to me, move to a queue, ask a supervisor, refund (within your limit, otherwise
    sent for approval), resolve with a cause, reopen;
  - for supervisors also: assign to anyone, set priority, and bulk assign or move.
- **`/admin/triage`, `/admin/team`, `/admin/approvals` (supervisors and Admins):** triage, team
  capacity (Admins also set who is on call) and approvals.
- **`/control/routing` (Admins):** queue targets and assignment, routing rules (an invalid pattern
  is refused) and saved replies.
- **`/control/staff`:** pick a role from the three roles and a status.
- **Agents** land on `/admin/support` after signing in, and `/admin` sends them there.

## Customer connection

- Help → **Your requests** links each request to `/help/requests/<id>`. That page is a
  conversation with only the messages meant for the customer, never internal notes, and a reply
  box.
- **Customer reply:** the request reopens, goes back to its queue with a new first-reply target,
  and the team sees it.
- **Staff reply:** creates a `support_reply` notification and an email that links to Help. Because
  it's a reply the customer asked for, it's a critical type, so it always arrives.
- **When the customer can reply:** while the request is open or waiting, and for 14 days after it's
  resolved.

## Data and safety

- **One new migration.** Existing functions are patched at runtime from their current source,
  with CRLF normalized, and each patch raises if its anchor is missing.
- **New RPCs** check the caller's role, write audit rows and are granted to `authenticated` only.
  - Staff: `staff_cases`, `staff_case_detail`, `staff_case_action`, `staff_cases_bulk`,
    `staff_support_overview`, `staff_set_available`, `staff_set_team`, `staff_my_approvals`,
    `staff_support_setup`, `staff_queue_save` and `staff_routing_rule_save`.
  - Customer: `my_support_thread` and `my_support_reply`.
- **No new way to move money.** Refunds use the existing request, approval and refund queue.

## Tests

- `supabase/tests/staff-roles-queues.test.ts` covers:
  - role limits and role changes;
  - routing, triage and automatic assignment;
  - agent refusals;
  - reply, escalation and notification;
  - the customer thread and reply, scoped to the requester;
  - supervisor and Admin approval limits;
  - routing setup, including bad patterns;
  - support-hours due times.
- `src/components/staff/staff-views.test.tsx` and `src/lib/staff/sla.test.ts` cover the UI, SLA
  labels and role labels.
- `e2e/staff-apps.spec.ts` runs four flows against the mock, with axe checks:
  - agent;
  - supervisor;
  - customer thread;
  - Admin routing and staff roles.

## Later

These need content or policy first, and are listed in `docs/api-gaps.md`: knowledge base, QA
scoring, shift schedule, chargeback evidence upload and on-call paging.

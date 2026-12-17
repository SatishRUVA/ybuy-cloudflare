# Staff apps: every scenario from the prototypes

These are the prototypes for the three staff apps:

- **Support agent:** https://claude.ai/artifact/DzHMjAAfPVVfiGLaXiPQY2
- **Support supervisor:** https://claude.ai/artifact/QkrCEJ9opbf4uZ8YjfCAMg
- **Admin:** https://claude.ai/artifact/YR14U8TTrF5HEqs3nYgJjr

The three prototypes share one codebase with a role switch. This list is the contract for the
build: each row needs a screen, a server rule, and a test that covers it. The **ID** column
names the scenario in tests and reviews.

Notes on wording:

- **Messages to customers** go by email and in the app, and follow the customer's notification
  settings. Required types always arrive: Decision, Appeal decision, Account update, Payout on
  hold or released, Response requested, Reminder, Closed with no reply, and Requests combined.
- **"Audit"** means a row is written to the activity log.
- **Stored roles and labels.** The database stores `agent`, `admin` and `super_admin`. They are
  shown as Support agent, Support supervisor and Admin.

## Frame (all three apps)

| ID | Scenario |
|---|---|
| F1 | Each app lives on its own site: `/support` for Support agents, `/supervisor` for Support supervisors, `/admin` for Admins. Each site has its own sign-in with password and authenticator code. Any other role sees "No access", and the server refuses its RPCs. |
| F2 | The look: a grey canvas, a white sidebar 248px wide and an indigo accent. A light/dark switch is kept per person. |
| F3 | The sidebar matches the prototype for each role. Agent: My work, Cases, My team's queues (with counts), My performance. Supervisor: Overview, Triage, All cases, Approvals and appeals, Team, Queues, Streams 1–3, Quality and reports, Messages sent to customers, Activity log. Admin: Overview; Marketplace (Fees and pricing, Listing rules, Customer accounts, Who uses YBuy); Support setup (Support hours, Queues and routing, Case rules, Staff and org chart, Saved replies); Data (Privacy and data, Messages sent to customers, Activity log). |
| F4 | Sidebar counts: open cases (red when any are overdue), cases in triage, and approvals waiting. |
| F5 | The sidebar collapses to icons with a button or the `[` key, with tooltips. On phones it becomes a drawer. |
| F6 | The top bar has: case search (not on the Admin app), a live clock in the viewer's time zone, a "Support hours: open" or "Outside support hours · SLA timers paused" badge (not on the Admin app), the alerts bell with an unread count, a "Mark all as read" button, and alerts that open their case. |
| F7 | The bottom of the sidebar shows the signed-in person's name, role and team, and an available/away switch (not on the Admin app). |
| F8 | Every action that changes something opens a dialog with a "What happens" list, then confirms with a toast. Escape closes dialogs and menus. |
| F9 | Three demo accounts exist on the dev project only, created by a seed script, together with demo cases. |

## Support agent

| ID | Scenario |
|---|---|
| A1 | **My work** shows four counts: assigned to me, due soon or overdue, waiting on customers, and my decisions awaiting approval. |
| A2 | **Next case** shows the oldest unassigned case in my team's queues. "Assign to me and open it" does both in one step. |
| A3 | My cases are listed in deadline order. |
| A4 | Unassigned cases in my team are listed, each with an "Assign to me" button. |
| A5 | Agents see only cases assigned to them, plus cases in their team's queues. Triage and Escalations stay hidden unless the case is theirs. |
| A6 | **Cases view filters:** all open, mine, unassigned, overdue, high priority, waiting, resolved and closed. There is also a queue filter, the three stream filters and search across code, subject, category, people, booking code and item. Sorting puts overdue first, then priority, then oldest. |
| A7 | **Case header:** code, type, category, channel and opened time; the subject; pills for status, priority, type, GitHub issue and tags; the SLA due text; the queue and team. |
| A8 | **Banners:** someone else owns the case and is online; another case on the same booking, with "Link" and "Combine"; linked cases; waiting for approval; appeal; no response by the deadline, with "Review default decision"; Stripe chargeback; legal hold; merged into another case. |
| A9 | **Conversation:** customer messages, staff replies, system events and internal notes (with @mentions highlighted). |
| A10 | Reply to the renter, the owner or both, or write an internal note. A saved reply can then wait for the customer's reply or resolve the case. The "Wait for their reply" box gives a 48h deadline. The first reply assigns the case to the person who sent it. |
| A11 | An @mention in a note alerts that teammate and is audited. |
| A12 | **Evidence tab:** pickup and return photos (from handoff), the renter–owner messages, the booking timeline and the help chat transcript. When there's none, an "Ask for photos" button. |
| A13 | **Related tab:** other cases with the same people or the same booking. |
| A14 | **Right column:** status, priority, queue and assignee as dropdowns; the team; first reply and resolve times; the reply deadline. |
| A15 | **People:** phone masked to the last 4 digits; "Show" only for roles allowed to see contact details, and audited; phone verified or not; how many other cases; account flags; pending Trust and safety request; "Account actions". |
| A16 | **Booking:** item and dates; the address masked (with "Show" as above); renter paid; owner payout (and held); deposit hold and the amount used; damage waiver; item value; amount claimed; money lines from decisions. |
| A17 | **Assign to me.** |
| A18 | **Ask for information:** to the renter, the owner or both; reply within 24, 48 or 72 hours; a message. Status becomes "Waiting on customer" or "Waiting on other party". A reminder goes out N hours before the deadline. When the deadline passes, a dispute returns for a default decision, and any other case resolves automatically with a "closed: no reply" message. |
| A19 | **Record a decision** (disputes): refund renter, charge renter, charge the deposit, split, or no change. The amount is capped at what the renter paid, the item value, the deposit hold, or $50 when there's a damage waiver. There's a reason code and a note shown to both sides. The "What happens" list is live. Over the agent's limit, the decision goes to Pending approval; within it, it applies. Both sides are told, with an appeal window and a satisfaction survey. |
| A20 | **Log a call outcome:** reached, voicemail, no answer or wrong number, plus notes. When the customer wasn't reached, they get a "missed call" message and the case waits 24h. |
| A21 | **Mark resolved:** a resolution reason, a message (left empty, nothing is sent) and an optional survey. A dispute with no decision warns that no money moves. The case closes N days later, or after the appeal window. |
| A22 | **More menu:** assign to a teammate (with a note), move to another queue (reason, handover note, optionally tell the customer the new team and reply-by time), ask a supervisor (reason and details; priority becomes High; the case stays with the agent), add points (100 points = $1, counted against the refund limit), pause the owner's payout (owner told), release a paused payout, and preview what the customer sees. |
| A23 | **Account actions:** warn or ask for an ID check apply now. Restrict, suspend, block payouts or hide listings wait for Trust and safety to approve. Optionally tell the customer. Audited. |
| A24 | **Reopen** a resolved case (deadlines restart). **Close now**, which ends the appeal window. |
| A25 | **Status changes from the right column:** waiting sets a 48h deadline; reopening restarts the SLA. |
| A26 | **SLA:** "First reply in" or "Resolve in" counts support hours. It is paused outside support hours, except for Urgent cases, which run on the clock at half the targets. It shows overdue, "waiting · due", or "awaiting approval". |
| A27 | Overdue alerts go to the assignee and to a supervisor. |
| A28 | **My performance:** resolved by me, open now, customer rating, decisions recorded (and how many await approval), and what customers said. |
| A29 | **Customer replies:** a reply reopens a resolved case, or starts a new case if it's closed. It ends a wait. It alerts the assignee. |

## Support supervisor (everything an agent has, plus)

| ID | Scenario |
|---|---|
| S1 | **Overview:** support hours, on call, agents asking for help, how cases move, a triage banner, three stream cards (open, in triage, overdue, resolved), counts that filter the case list, open by queue, needs attention, team right now, recent activity. |
| S2 | **Triage:** a card per case with why it's there (Other category, same booking, amount over the limit, legal words, restricted person) and the first message. The supervisor picks stream, queue (with a suggestion), priority, and assignee (next available, leave in queue, or a person), then sends it. Can merge it into a same-booking case. The customer is told the team and the reply-by time. |
| S3 | **Triage modes** (set by an Admin): unclear cases only, all cases, or off. Changing the mode offers to route cases already waiting. |
| S4 | **All cases** with bulk select: assign, transfer (with reason and an option to tell customers), and set priority. |
| S5 | **Approvals and appeals:** decisions waiting for approval (approve and apply, or return to the agent with a note); account restrictions agents asked for (approve or decline); appeals, decided by someone other than the original decider (keep the original decision, or record a new one with the money reversed and re-applied). |
| S6 | **Send to Leadership:** moves the case to Escalations and raises priority to High. |
| S7 | **Legal hold** on or off: the case won't auto-close and its messages are kept past the retention period. |
| S8 | **Link** two cases (one decision covers both) or **combine** them (the source case closes, its messages are copied, and the customer is told). |
| S9 | **Stripe chargeback case:** the amount, the reason and the bank's deadline. An evidence checklist; "Send to Stripe" needs two or more items; "Accept the chargeback"; the bank's decision; the owner payout is held until then. |
| S10 | **Team, Workload tab:** each person's status, load against capacity, overdue count and cases. "Move cases" picks cases and a target. Setting someone away offers to hand their cases to teammates. |
| S11 | **Team, People tab:** title, team, manager, queues, top skills, limit and status. The supervisor edits only their direct reports: capacity, shift, queues and skills. "Invite a support agent." |
| S12 | **Team, Skills and coverage tab:** queue coverage (at risk when fewer than 2 people have the skill, or no skilled person is available) and the skills matrix. |
| S13 | **Team, Org chart tab.** |
| S14 | **Quality and reports:** resolved within SLA, cases resolved, open, refunds paid, satisfaction; a per-person table; customer comments; cases by category; CSV download. |
| S15 | **Messages sent to customers:** when, who, case, template, channels allowed by the customer's settings, text and status. |
| S16 | **Activity log:** every staff action, with who, what and why. It can't be edited. |
| S17 | Supervisors see full contact details when their role is allowed (Privacy settings). |
| S18 | On call is paged for urgent cases after hours, and for safety cases when no Trust and safety staff are online. |

## Admin (changes settings; doesn't work cases)

| ID | Scenario |
|---|---|
| D1 | **Overview:** members, open cases, overdue, staff available, queues at risk, take rate; cases opened over the last 14 days; open cases by queue with "at risk"; marketplace and support summaries; recent setting changes. |
| D2 | **Fees and pricing:** owner fee, renter fee (together at most 22%), waiver price and cap, weekly and monthly discount start (monthly after weekly), largest discount. "Review changes" shows a table of now vs new and what happens. |
| D3 | **Listing rules:** fewest and most photos, longest a listing stays open, owner reply time for requests, ID check over an amount, highest delivery fee, farthest delivery distance, highest setup fee. Validated, and "Review changes". |
| D4 | **Customer accounts:** search; uses YBuy as; joined; verified (email, phone, ID, 18+); open cases; status. "Change status": active, warned, restricted or suspended, plus pause payouts. Suspending hides listings and cancels future bookings with full refunds. A reason is required and the customer is told. |
| D5 | **Who uses YBuy:** age bands from date of birth; gender from the optional "About you" question; totals only; groups below the minimum size are hidden. |
| D6 | **Support hours:** days open, opening and closing times, the call back window, holidays (add and remove). On save, open cases get new due times. |
| D7 | **Queues and routing:** each queue's team, first reply and resolve targets, and automatic assignment; add a queue; where new cases go by category; "Review changes". |
| D8 | **Case rules:** triage mode and amount, reminder hours, what happens on no response, auto-close days, appeal window. |
| D9 | **Staff and org chart:** people, skills, org chart. "Invite a staff member" (role, team, manager, refund limit, queues). Edit: role, title, team, manager (no loops), limit, can approve, capacity, shift, queues, skills. "Remove access" sends their open cases back to the queues. |
| D10 | **Saved replies:** name, text and follow-up action (none, wait or resolve); `{amount}` is filled in; delete. |
| D11 | **Privacy and data:** which roles see full contact details; delete messages on closed cases after N years (legal hold is kept); "About you" on or off; minimum group size of 5 or more. |
| D12 | **Messages sent to customers** and **Activity log**, the same as S15 and S16. |

## Screens added in later prototype versions

The agent sidebar depends on the agent's team. Customer support agents get Call backs and the
lookups. Finance agents get Refunds, Chargebacks and Payouts. Trust & safety agents get Risk
flags, ID reviews, Reports and takedowns, and Restrictions and appeals. Supervisors also get the
lookups, Quality reviews, Schedules, Announcements and Requests to admin.

| ID | Who | Scenario |
|---|---|---|
| X1 | Agent (support), supervisor | **Call backs:** customers who asked for a phone call. Schedule one (customer, reason, in 1h, 3h or tomorrow; the customer gets a text with the time window). Log every attempt (reached, no answer, voicemail, wrong number) so the next person knows what happened; three failed tries close it with a message. |
| X2 | Agent, supervisor | **Customers:** search renters and owners; open one to see bookings, payments, cases and notes; start a case or a call back for them. Contact details are masked as in A21. |
| X3 | Agent, supervisor | **Bookings and payments:** read-only lookup by booking, payment or customer; open the linked case or customer. Money changes only happen inside a case. |
| X4 | Agent, supervisor | **Help articles:** search the same articles customers see; open one; send it in a reply. |
| X5 | Agent (finance) | **Refunds:** refunds above an agent's limit and ones already approved. Approve within your limit, or decline with a reason; create a refund from a case. |
| X6 | Agent (finance), supervisor | **Chargebacks:** bank disputes with a response deadline; gather the evidence checklist and submit; lost automatically after the deadline. |
| X7 | Agent (finance) | **Payouts:** money going to owners. Hold one while a claim is decided, release it, or ask the owner for new bank details when it failed. |
| X8 | Agent (trust) | **Risk flags:** automatic signals; review each one, dismiss it with a reason, or act (restrict or ask for ID). Nothing happens to the customer until a person acts. |
| X9 | Agent (trust) | **ID reviews:** Stripe Identity checks that need a person. Approve, reject with a reason, or ask the customer to try again. YBuy never sees the ID image. |
| X10 | Agent (trust) | **Reports and takedowns:** reported listings, photos, reviews and people. Remove (the owner is told why and can appeal) or dismiss. |
| X11 | Agent (trust), supervisor | **Restrictions and appeals:** limited accounts. Agents set or lift temporary restrictions; suspensions need a supervisor; appeals decided by someone else. |
| X12 | Supervisor | **Quality reviews:** score a sample of closed cases on accuracy, tone, policy and resolution (1 to 4) with a coaching note; the agent gets an alert, sees it in My performance and can reply. |
| X13 | Supervisor | **Schedules:** this week's shifts, coverage against expected volume, edit a shift, approve or decline time-off requests. |
| X14 | Supervisor | **Announcements:** short notices at the top of agents' My work until they expire; create and end. |
| X15 | Supervisor, Admin | **Requests to admin:** ask an Admin to change a policy or setting or report a problem; the Admin replies and the supervisor gets an alert. |
| X16 | Admin | **Analytics:** this month against last month: bookings, revenue, cases, response times, ratings. |
| X17 | Admin | **Moderation:** listings and photos held back by automatic checks before going live; approve or reject with a reason. |
| X18 | Admin | **Categories and banned items:** what can be listed and the ID check threshold for each category; edit the banned items list. |
| X19 | Admin | **Promotions:** discount codes and credits paid by YBuy, so owners get their full earnings; create and end. |
| X20 | Admin | **Message templates:** the words in emails, texts and app notifications; publish a new version and keep the old one. Required messages always send. |
| X21 | Admin | **Roles and permissions:** what each role can see and do (read only; roles are changed on Staff and org chart). |
| X22 | Admin | **Feature switches:** turn features on or off per environment, with "Review changes" and an audit row. |
| X23 | Admin | **Service health:** outside services (Stripe, email, SMS, maps) and background jobs; run a job now (safe to run twice). |

## Customer side (connected)

| ID | Scenario |
|---|---|
| C1 | A request from Help, the help chat, a call back request, a dispute, an email to support, or a Stripe chargeback becomes a case with a type and category. The customer gets "We got your request … reply by …". |
| C2 | The customer sees each case's status, using customer wording ("We're on it", "Waiting for your reply"), the reply-by time, and messages addressed to them. They never see internal notes, staff last names, the other person's messages or phone numbers. |
| C3 | The customer can reply, which reopens or continues the case. |
| C4 | The customer can appeal a decision within the appeal window. A different reviewer is assigned. |
| C5 | Satisfaction survey: a rating from 1 to 5, with an optional comment. |
| C6 | The optional "About you" question in account settings, with "Prefer not to say". |

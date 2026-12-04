# Help, disputes and reference numbers (customer side)

How renters and owners get help on the main site, how that reaches Admin, and the numbers they see.
Staff side: `docs/admin-portal-spec.md`.

## Reference numbers

Every record a customer might mention on the phone gets a short public code. The database keeps its UUID;
the code is an extra unique column (`public_code`), shown everywhere the customer sees the record and
searchable in the admin global search.

Format: a 2-letter prefix, a dash, then 6 characters from `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`
(no 0, O, 1, I), random rather than sequential so codes don't reveal volume and can't be guessed.
Example: `BK-7K4Q2M`. Read aloud easily; case doesn't matter when typed.

| Code | What | Who sees it | Where |
|---|---|---|---|
| `BK-` | Booking | Renter and owner | Booking page, confirmation email, receipts, messages header |
| Rental agreement | The booking's agreement: **`BK-7K4Q2M` agreement, version 2026-11** (the booking code plus the terms version) | Renter and owner | Booking page "Rental agreement" link, confirmation email (PDF) |
| `RC-` | Receipt, one per charge (booking payment, late fee, damage charge, balance) | Renter | Receipts list, email |
| `RF-` | Refund | Renter (owner sees it on the affected payout) | Booking page, email |
| `PO-` | Payout | Owner | Earnings page, email |
| `LS-` | Listing | Owner (renters see the listing link) | Owner dashboard, listing editor |
| `AU-` | Bidding (one set of bid dates) | Owner and bidders | Bid page, win email |
| `CL-` | Damage claim (owner asks the renter to pay for damage) | Owner and renter | Booking page, email |
| `DP-` | Dispute case | Both parties | Help page, booking page, email |
| `SP-` | Support ticket | The person who asked | Help page, email subject |
| Handoff PIN | 4 digits, not a reference number; shown only to the person who must read it out | Renter (pickup), owner (return) | Booking page on the day |

Not shown to customers: user IDs, Stripe IDs (receipts show the card's last 4 instead), internal staff
notes, assignee names (customers see "YBuy Support").

## Getting help from the main site

One **Help** entry point: account menu → Help, and **Get help** on every booking page. The person picks
what happened; the site routes it.

| They pick | Becomes | Goes to |
|---|---|---|
| A question (how bidding works, change pickup time, account, payments) | Support ticket `SP-` | Admin → Support |
| Item not as described / not working (renter) | Dispute `DP-` | Admin → Disputes |
| Owner didn't show up / item missing at pickup (renter) | Dispute `DP-` (existing missed-handoff flow first, see below) | Admin → Disputes |
| A charge I don't recognise or disagree with (renter) | Dispute `DP-` linked to the receipt `RC-` | Admin → Disputes |
| Item came back damaged (owner) | Damage claim `CL-` (existing claim flow); if the renter rejects it, it becomes a dispute `DP-` | Admin → Disputes |
| Item not returned / returned late (owner) | Late-return charge flow; if unreturned past the grace period, dispute `DP-` | Admin → Disputes |
| Safety or harassment | Support ticket `SP-`, priority High, tag Safety | Admin → Support (top of queue) |
| Report a listing, review or message | Content report | Admin → Listings or Reviews & reports |

### Dispute flow (renter or owner)
1. **Open:** from the booking: what happened, a description, photos or video (up to 10 files), and what
   they're asking for (refund amount, or charge amount for owners). The form shows the booking's
   cancellation and protection terms so expectations are set.
2. **Case created** with a `DP-` number. Both parties get an email and see the case on the booking page and
   the Help page. The owner's payout for that booking is held while the case is open.
3. **Other side responds** within 48 hours with their statement and evidence. No response → Admin decides
   on what's there.
4. **Admin reviews:** pickup and return photos from the handoff, messages, receipts, the agreement. Admin
   can ask either side for more (another 48 hours).
5. **Decision** with a reason both sides see: refund the renter, charge the renter (saved card, existing
   off-session flow), split, or no money moves. Refunds over the admin's limit wait for a Super Admin.
6. **Closed.** Money moves through Stripe and the ledger; the held payout is released or reduced; both get
   an email with the outcome.

### Rules
- **When:** renters from pickup until 48 hours after return; owners use the damage-claim window
  (`claim_window_hours`). Safety reports any time.
- **One open dispute per booking per person.** A second report is added to the same case.
- **Not for questions:** the form steers simple questions to a support ticket.
- **Chargebacks:** if the renter also opens a chargeback with their bank, the dispute pauses and the
  chargeback process in api-gaps `fee-balance` / disputes takes over.
- **Missed handoff first:** "Owner didn't show up" checks the handoff record. If the booking is already
  `unresolved` or `no_show`, the case starts with that evidence attached.
- **Messages stay in the app.** Contact details typed into a dispute are hidden, as in messages.

### What the customer sees
- **Help page:** their tickets and cases with number, status (Open, Waiting for you, Waiting for the other
  person, Under review, Resolved), the latest message, and a reply box.
- **Booking page:** a "Help with this booking" card showing any open case and its next step and deadline.
- **Emails:** subject lines carry the number, e.g. "Your case DP-4X9K2B: the owner has responded". Replies
  to support emails go into the same ticket.
- **After resolution:** one-tap satisfaction survey (tickets only).

## Data
- `public_code text unique` on bookings, receipts (`booking_charges` / payments), refunds, payouts, listings,
  auctions, damage claims, disputes, support tickets; generated by a database function on insert.
- `support_tickets (public_code, user_id, booking_id, subject, category, priority, status, channel,
  assignee, tags[], first_reply_at, resolved_at, resolution, csat)`, `support_messages (ticket_id, author,
  body, internal boolean, attachments)`.
- `disputes` gains `public_code`, `opened_by` (renter | owner | staff), `requested_cents`, `stage`,
  `respond_by`, `decision`, `decision_reason`, `decided_by`, `decided_at`; evidence files in a private
  storage bucket readable by the two parties and staff.
- Rental agreement: `bookings.terms_version` (exists) plus a rendered PDF stored at confirmation.

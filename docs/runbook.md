# Runbook

How to run YBuy in production. Routine work happens in the staff portals: `/admin/sign-in` for
Admin and `/control/sign-in` for Super Admin (separate seeded accounts, email code then TOTP).
Everything else is the Supabase **SQL editor** (a privileged session), the Stripe Dashboard and the
Vercel dashboard. The detailed step lists for each alert are in [api-gaps.md](./api-gaps.md); this
page is the map. The customer-facing Help page (`/help?booking=<id>`) opens `DP-` cases that appear
in Admin → Disputes and pause the owner's payout until resolved.

## Moving parts

| Part | Where | Notes |
|---|---|---|
| App | Vercel project (Node.js runtime) | ISR cache, middleware, API and cron routes all run on Vercel; no Vercel Cron (pg_cron calls the routes) |
| Database, auth, storage, realtime | Supabase (Pro) | all business rules live here |
| Payments | Stripe (live) + Connect Express | webhooks confirm everything |
| Address suggestions | Google Places API (New), through `/api/places/*` | `GOOGLE_MAPS_API_KEY`; if it fails or is missing, address fields are plain inputs and nothing else breaks |
| Email | Resend | customer emails first, then ops and support mail (`email_slack()`) |
| Scheduled work | `pg_cron` calling the app with the `cron_secret` | below |

### Scheduled jobs (`select jobname, schedule from cron.job;`)

| Job | Every | Does |
|---|---|---|
| `expire-stale-bookings` | minute | expires unpaid bookings |
| `reconcile-payments` | 5 min | re-checks Stripe, retries refunds |
| `close-due-auctions`, `process-auction-offers` | minute | closes auctions, offers to the next bidder |
| `handoff-holds` | minute | places and releases security holds |
| `handoff-states` | minute | advances bookings, reveals due reviews, expires requests, sends queued refunds and emails |
| `owner-payouts` | 10 min | pays owners (held until the owner finishes payout setup) |
| `listing-window-jobs` | hourly | closes listings whose window ended, queues the reminder 3 days before (`listing_close_reminder_days`) |
| `booking-charges` | 10 min | late fees, damage, off-session charges |

If a job stops (`select * from cron.job_run_details order by start_time desc limit 20;`), the usual
cause is missing Vault secrets or a wrong `CRON_SECRET`. You can run any of them by hand:
`curl -X POST https://<site>/api/cron/<handoffs|holds|payouts|charges|reconcile-payments> -H "authorization: Bearer <CRON_SECRET>"`.

## Vercel plan

- **Hobby** (free): personal testing only. Vercel's terms forbid commercial use on Hobby, so no real
  customers, no live Stripe payments. Limits to know: 60 s function timeout, 100 deployments/day, no
  team members, no spend alerts.
- **Pro** (per seat): **required once the site is commercial** (live payments, real customers). Gives
  commercial-use rights, longer function duration, Firewall rate limits and more bandwidth.
- Upgrade before switching Stripe to live keys. Nothing in the code changes between plans.

## Daily routine (10 minutes)

1. **Staff queues:** Admin → Dashboard (range selector), Disputes (48 h response target), Support inbox (overdue/high priority), Listings (`pending_review`), Refunds and Payouts (`failed`/`held`). Super Admin → Approvals for decisions over a staff refund limit. Contact details stay masked until a logged Reveal.
2. **Ops alerts:** `select kind, ref, booking_id, detail, created_at from ops_alerts where created_at > now() - interval '1 day' order by created_at desc;`
   Each `kind` has its steps in api-gaps (`payout_failed`, `dispute_opened`, `dispute_lost`,
   `damage_manual_review`, `owner_cancel_review`, `fee_moved_to_balance`, `double_payment`,
   `unknown_refund`/`refund_mismatch`, `protection_shortfall`).
3. **Older support rows:** `select id, kind, topic, left(message, 120), reply_email, booking_id, created_at from support_requests where status = 'open' order by created_at;` (the inbox covers the staff workflow; this is the fallback for legacy rows).
4. **Stuck work:** listings in review, unresolved handoffs, claims in manual review (below).
5. Stripe Dashboard → Payments → Disputes: anything with an evidence deadline.

## Manual approvals

- **Listings valued $1,000.01 to $5,000.00** wait in `pending_review`:
  `select id, owner_id, title, item_value_cents from listings where status = 'pending_review' order by updated_at;`
  Approve: `select approve_listing('<id>');` Reject with a reason the owner sees:
  `select reject_listing('<id>', 'Reason');` (api-gaps `listing-review`).
- **Owner cancel review** (too many cancellations): review, then `select release_cancel_review('<owner>');`
  to republish (api-gaps `owner-cancel-review`).
- **Support address and ops address:** `update platform_config set support_email = '...', ops_alert_email = '...';`

## Money

Never edit money rows by hand unless a step below says so. Every movement has a `money_ledger` row;
a manual Stripe action needs a note in the booking events
(`select log_booking_event('<booking>', 'support_resolution', null, '{"note":"..."}');`).

- **Refunds:** use the app's cancel flow where possible. A refund made only in Stripe is recorded but
  does not change the owner's share (api-gaps `manual-dashboard-refund`).
- **Failed payout:** fix the owner's Connect requirements, then reschedule the item (api-gaps `payout-failed`).
- **Renter balance** (unpaid late fee or damage): the renter pays at `/payments/due`, or it is offset from
  their payouts. To forgive: api-gaps `balance-waive`. A balance paid twice: refund the second payment
  in Stripe (`double-payment`).
- **Chargeback:** gather evidence (condition photos in `handoff-photos/<booking>/`, `booking_events`,
  messages, terms) and submit in Stripe **before `evidence_due_by`**. Steps and the owner-recovery
  option are in api-gaps `chargeback`.

## Disputes and claims

- **Damage claim in manual review:** read the claim, evidence and timeline, use the lower of the
  documented loss and the declared value, then `select resolve_damage_claim('<claim>', <cents>, 'source: ...');`
  (api-gaps `damage-dispute`). To reject entirely use 0.
- **Unresolved handoff** (nobody showed, nobody reported): decide who missed it and run
  `booking_mark_no_show`, or reschedule (api-gaps `unresolved-handoff`).
- **Late fee cap:** items not returned after the cap become a replacement claim (api-gaps `late-fee-cap`).
- **Messages reported:** `select * from message_reports order by created_at desc;`

## Reviews and requests

Reviews reveal together, or when the window (`review_window_days`) closes; the `handoff-states` job
reveals the stragglers. To remove an abusive review, set it unrevealed and refresh the stats:
`update reviews set revealed_at = null where id = '<id>'; select refresh_rating_stats('listing', '<listing>'); select refresh_rating_stats('owner', '<owner>');`
Requests expire on their own (`request_expiry_days`).

## Account deletion requests

Members delete their own accounts (Account settings). If someone cannot (something is open), look at
`select my_deletion_blockers()` as them, or `select account_deletion_blockers('<user>');` and finish the open
item first. Anonymization keeps bookings, ledger and claims. A deleted person's Google identity stays
attached to the banned user: to let them sign up again, delete the auth user in Supabase → Authentication.

## Backups and recovery

- Supabase Pro: daily backups (7 days). With PITR add-on: restore to any second in the window.
- **Before any risky change:** Dashboard → Database → Backups → take a manual backup note, or
  `pg_dump` with the connection string from Project Settings → Database.
- **Restore drill (do once before launch, then each quarter):** restore the latest backup into a new
  project, point a staging build at it, sign in, open a booking. Record the time it took here.
- Storage objects (photos) are **not** in database backups. Keep a periodic copy of the three buckets
  (`supabase storage cp` or an S3-compatible sync).
- Stripe is the source of truth for money; `reconcile-payments` repairs drift after a restore. After
  restoring, run it twice and check `ops_alerts`.

## Deploying

1. Never edit an applied migration; add a new one. Apply with `pnpm supabase db push` against the
   production project (link it first), **before** deploying code that needs it.
2. Deploy by pushing to `main` (Vercel Git integration builds with `pnpm build`). `NEXT_PUBLIC_*` values are baked in at build, so changing one needs a redeploy. Manual: `vercel deploy --prod`.
3. Smoke test: sign in, open a listing, `/api/config`, one booking in test mode if the change touches money.
4. Roll back: Vercel → Deployments → previous deployment → Promote to Production (instant). The old Cloudflare setup is in git history (commit before "Switch hosting to Vercel"). Migrations do not roll back: write a forward fix.

## Incidents

| Symptom | First checks |
|---|---|
| Bookings not confirming | Stripe → Webhooks → endpoint deliveries (signing secret right?); `reconcile-payments` job; Vercel → Logs |
| No emails | Resend dashboard (quota, domain); `select status, count(*) from notification_emails group by 1;`; `select email_slack();` |
| Payouts stuck | `select status, count(*) from owner_transfers group by 1;`; `payout_failed` alerts; cron `owner-payouts` |
| Sign-in emails missing | Supabase Auth logs and rate limits; Resend SMTP; spam |
| Site slow or erroring | Vercel Logs and Observability (function duration, 429/504); Supabase connection count and slow queries |
| Suspected abuse | Support requests, `message_reports`, `select * from bookings where renter_id = '<id>' order by created_at desc;`; Vercel Firewall rate-limit rule |

## Google Places (address autocomplete)

- **Key setup (once):** Google Cloud project with a billing account, enable **Places API (New)**, create an API key
  restricted to that API (IP restriction if your egress IPs are stable), set `GOOGLE_MAPS_API_KEY` as a secret.
- **Budget alert:** Billing, Budgets & alerts: monthly budget with alerts at 50/90/100%. Cost grows with typing
  sessions; a session ends when the user picks a suggestion (one Place Details call, Essentials fields only).
- **Suggestions missing:** `/api/places/autocomplete` returns 503 (no key), 502 (Google rejected the call: key
  restriction, billing or API not enabled; see the `[places]` log line) or 429 (our per-user/IP limit,
  `platform_config.places_rate_limit_per_minute`). Users can always type the address by hand.
- **Rotate the key:** create a new restricted key, update the secret, redeploy, delete the old key.
- **Attribution:** keep "Powered by Google" visible with the suggestions (in `AddressAutocomplete`).

## Rotating secrets

Rotate one at a time and redeploy. `CRON_SECRET`: change the Vercel environment variable **and** the Vault secret
(`select vault.update_secret((select id from vault.secrets where name = 'cron_secret'), '<new>');`).
Stripe webhook secrets: roll in Stripe, update the Vercel variable within the overlap window.
The service-role key: rotate in Supabase, update the Vercel variable, redeploy.

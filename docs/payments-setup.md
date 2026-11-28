# Payments setup (Phase 4b)

Renters pay the platform account through Stripe Checkout. The webhook confirms bookings; the
browser redirect never does. See [phase-4b-review.md](./phase-4b-review.md) for the design.

## Environment

Server-only (never `NEXT_PUBLIC_`). Locally: `.env.local`. Vercel: Project → Settings → Environment Variables.

| Name | Value |
|---|---|
| `STRIPE_SECRET_KEY` | `sk_test_...` (Dashboard → Developers → API keys, test mode) |
| `STRIPE_WEBHOOK_SECRET` | `whsec_...` from `stripe listen` (local) or the endpoint's signing secret |
| `STRIPE_CONNECT_WEBHOOK_SECRET` | `whsec_...` of the separate Connect endpoint (see "Owner payouts (Connect)") |
| `STRIPE_PAYMENT_METHOD_CONFIG` | `pmc_...` of a card-only configuration (see below) |
| `RESEND_API_KEY`, `EMAIL_FROM` | Resend key and a sender on a verified domain (see below). Without a key, emails stay queued. |
| `CRON_SECRET` | Random string, e.g. `openssl rand -hex 32` |

### Cards only

Checkout accepts cards only. Apple Pay and Google Pay count as cards. Bank debits and other slow
methods can settle after the 35-minute hold, and Phase 8 needs a saved card for the deposit hold.
API version `2026-11-18` no longer has `payment_method_types`, so:

1. Dashboard → Settings → Payments → Payment methods → **Create configuration** ("YBuy cards").
   Turn on Cards, Apple Pay and Google Pay, and turn everything else off, including Link and bank
   debits. Copy its `pmc_...` id into `STRIPE_PAYMENT_METHOD_CONFIG`. Do this in test mode and
   again in live mode.
2. The server checks each new session's `payment_method_types`. If anything other than `card`
   appears, it expires the session and checkout fails with a logged error ("set a card-only
   STRIPE_PAYMENT_METHOD_CONFIG").

### Sending domain (Resend)

Decision: `EMAIL_FROM` stays unset (default `YBuy <bookings@ybuy.app>`, which will not deliver) until
your domain is verified in Resend. Steps, in order:

1. Resend → Domains → Add Domain (use a subdomain such as `mail.yourdomain.com`).
2. Add the DNS records Resend lists at your DNS host (SPF and MX on `send.mail…`, DKIM, optional DMARC).
3. Click Verify and wait for "Verified".
4. Set `EMAIL_FROM="YBuy <bookings@mail.yourdomain.com>"` in each environment (Vercel environment variables / `.env.local`) and redeploy.
5. Send a test booking confirmation to a non-Resend address.

Buy a domain if needed and add a sending subdomain such as `mail.yourdomain.com` in Resend →
Domains. Add the DNS records Resend shows (SPF/MX on `send.mail…`, DKIM, and optionally DMARC),
then wait for "Verified". Set `EMAIL_FROM="YBuy <bookings@mail.yourdomain.com>"`. Until then,
`onboarding@resend.dev` only delivers to your own Resend account address. Late-payment refund
emails go to the renter only; the owner never had a confirmed booking.

Webhook endpoint (Dashboard → Developers → Webhooks): `https://<site>/api/stripe/webhook` with events
`checkout.session.completed`, `checkout.session.expired`,
`checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`; Phase 8a adds the
`payment_intent.*` hold events; Phase 9a adds `transfer.created`, `transfer.updated`, `transfer.reversed`,
`charge.succeeded`, `charge.updated`, `charge.refunded`, `refund.created`, `refund.updated`, `refund.failed`;
Phase 9c adds `charge.captured` (Stripe's fee on a captured hold) and `payment_intent.succeeded` (a late-fee or
damage charge the renter confirmed with their bank, or a hold capture the cron didn't record). Phase 9d adds
`charge.dispute.created`, `charge.dispute.updated`, `charge.dispute.closed`,
`charge.dispute.funds_withdrawn` and `charge.dispute.funds_reinstated` (chargebacks), and
`checkout.session.completed` now also carries balance payments (metadata `kind=balance`).

Connect (Phase 9): connected accounts need the **`transfers`** capability (Express default). Check it in
Dashboard → Connect → Settings and on each account; payouts fail with `payout_failed` without it.

Vault (Phase 9): both money crons (`/api/cron/payouts` and `/api/cron/charges`) read the same secrets as
the 8a jobs. Once per project:

```sql
select vault.create_secret('https://<site>', 'app_base_url');
select vault.create_secret('<CRON_SECRET>', 'cron_secret');
```

Ops alert emails (Phase 9d): `update public.platform_config set ops_alert_email = 'ops@yourdomain.com';`
Alerts are sent with the reconciliation run (same Resend key and `EMAIL_FROM`); unset = in-app
`ops_alerts` only.

Owner payouts (Phase 9a) run from `/api/cron/payouts` every 10 minutes (migration
`20261207120100_extension_...`, same `app_base_url` / `cron_secret` Vault secrets as the 8a jobs).
Late fees and damage (Phase 9c) are collected by `/api/cron/charges` every 10 minutes (migration
`20261209120100_extension_charges_cron.sql`, same Vault secrets): it expires damage claims, captures
settled holds (`capture:<hold id>`) and charges the rest to the saved card (`charge:<id>:<attempt>`).
Bank confirmations use Stripe's hosted 3-D Secure page (`/bookings/[id]/confirm/hold|fee`), so no
publishable key or Stripe.js is needed.

Owner payouts (Connect, Phase 6a): enable Connect (Express) in the Dashboard, then add a **second**
endpoint listening to *events on connected accounts*: `https://<site>/api/stripe/connect-webhook`
with `account.updated` and `account.application.deauthorized`. Put its signing secret in
`STRIPE_CONNECT_WEBHOOK_SECRET`. Locally: `stripe listen --forward-connect-to
localhost:3000/api/stripe/connect-webhook`. Owners must finish onboarding (details submitted and
payouts enabled) before `listing_publish` succeeds; losing payouts pauses their published listings.

Reconciliation runs every 5 minutes from pg_cron (migration `20261128120100_extension_...`). Once per
project, in the Supabase SQL editor:

```sql
select vault.create_secret('https://<site>/api/cron/reconcile-payments', 'reconcile_payments_url');
select vault.create_secret('<CRON_SECRET>', 'cron_secret');
```

## A real test-mode payment with the Stripe CLI

1. Install the [Stripe CLI](https://docs.stripe.com/stripe-cli) and run `stripe login`.
2. Forward webhooks to the dev server and copy the printed `whsec_...` into
   `STRIPE_WEBHOOK_SECRET` in `.env.local`:
   ```sh
   stripe listen --forward-to localhost:3000/api/stripe/webhook \
     --events checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded,checkout.session.async_payment_failed
   ```
3. `pnpm dev`, sign in, open a listing, pick dates, review, **Continue to payment**.
4. Pay with `4242 4242 4242 4242`, any future expiry, any CVC and ZIP. The success page shows
   "Confirming your payment…" until `stripe listen` delivers `checkout.session.completed`
   (watch for `200` in its output), then "Booking confirmed".
5. Other cases:
   - Declined card: `4000 0000 0000 0002` (Checkout lets the renter retry; nothing is released).
   - Cards only: with `STRIPE_PAYMENT_METHOD_CONFIG` unset and bank debits enabled on the account,
     **Continue to payment** fails and the server log says "set a card-only …".
   - Cancel: use Checkout's back link → "Payment not finished" → return to payment or change the booking.
   - Expiry: `stripe checkout sessions expire cs_test_...` → the dates are released.
   - Late payment: in SQL, `update bookings set expires_at = now() where id = '<id>'`, then pay
     in the still-open session → automatic refund (`stripe refunds list --limit 1`) and a
     refund email to the renter.
   - Missed webhook: stop `stripe listen`, pay, then
     `curl -X POST -H "authorization: Bearer $CRON_SECRET" localhost:3000/api/cron/reconcile-payments`.
     Pending sessions are only checked after they are 2 minutes old.
   - Replay: `stripe events resend evt_...` → the webhook returns outcome `duplicate`.

## Booking concurrency against a real Postgres

`pnpm test:db` runs on PGlite (one connection), so it can't show real lock contention.
`scripts/db/booking-concurrency.mjs` fires N `create_booking` calls at once on N connections, each
holding its transaction (and the listing lock) for 300 ms, and checks that exactly the free units
are booked. It creates throwaway users (`*@concurrency.invalid`) and a listing, then deletes them.

1. Supabase dashboard (your **dev** project) → Connect → Session pooler or direct connection string.
   Put it in `.env.local` as `DATABASE_URL=postgresql://postgres...:<password>@...:5432/postgres`.
2. Run:
   ```sh
   pnpm db:concurrency --yes                         # 12 requests, 3 units
   pnpm db:concurrency --yes --requests 20 --units 1
   ```
3. Expected: `succeeded 3, rejected 9, units held 3`, a slowest request of about 1 s (lock
   waits) and `PASS`. The exit code is 1 on overbooking.

Never point it at production. Verified locally against `supabase/postgres:17.6.1` with all migrations.

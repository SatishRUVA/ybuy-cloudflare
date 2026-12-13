# Launch checklist

Work top to bottom. Each box is a thing only you can do (accounts, DNS, money, legal). The code is
done; this is what stands between it and real customers. Details live in
[payments-setup.md](./payments-setup.md), [auth-setup.md](./auth-setup.md) and
[api-gaps.md](./api-gaps.md); day-to-day operations are in [runbook.md](./runbook.md).

## 0. Before anything else

- [ ] Run the full suites yourself: `pnpm check`, `pnpm check:e2e`. Known flaky: lost client clicks
      (api-gaps `flaky-click`); specs retry, so a failure is real until proven otherwise.
- [ ] Read the open external reviews below and book them now; they take the longest.

## 1. Supabase (production project)

- [ ] Create the project on the **Pro plan** (daily backups, no pausing, more connections). Pick the
      region closest to your users and to the Vercel function region you will use (set it in Project → Settings → Functions; pick the one nearest the database).
- [ ] Enable **Point-in-time recovery** (Project Settings → Add-ons) if the budget allows; otherwise
      confirm daily backups are on and test one restore (runbook "Backups").
- [ ] Extensions: PostGIS (in the `extensions` schema), `pg_cron`, `pg_net`, `supabase_vault`.
- [ ] Apply every migration in `supabase/migrations` in order (`pnpm supabase db push`), **including the
      `*_extension_*` files** (cron jobs). Do this once; after that never edit an applied migration.
- [ ] Load ZIP centroids: `pnpm db:load-zips` (search, delivery and requests need them).
- [ ] Vault secrets (SQL editor, once): `select vault.create_secret('https://<site>', 'app_base_url');`
      and `select vault.create_secret('<CRON_SECRET>', 'cron_secret');`. Check
      `select jobname, schedule from cron.job;` lists the eight jobs in the runbook.
- [ ] Auth → URL configuration: site URL and redirect allow-list for `/auth/callback` and `/auth/confirm`.
- [ ] Auth → Providers: Google on, Email on (confirm email, OTP length 6). **Facebook and Apple off.**
- [ ] Auth → **Rate limits**: lower email sending, OTP and token-verification limits from the defaults
      (this is the sign-in rate limit; the app adds none of its own). Suggested start: 5 emails per hour
      per address, 30 sign-ins per 5 minutes per IP.
- [ ] Auth → SMTP: use Resend SMTP so sign-in emails come from your domain.
- [ ] Storage: buckets `avatars`, `listing-photos`, `handoff-photos` exist (migrations create them);
      set `NEXT_PUBLIC_IMAGE_BASE_URL` to the public listing-photo URL prefix.
- [ ] Config in `platform_config` (SQL editor, one row): `support_email`, `ops_alert_email`,
      `terms_version` (bump it when the terms change), and check every price, fee, limit and window is
      what you intend (`select * from platform_config;`). Nothing is hardcoded in the app.
- [ ] Security: confirm RLS is on for every table (`supabase/tests/hardening.test.ts` passes against the
      same migrations), and that the service-role key is stored only as a Sensitive Vercel environment variable.

## 2. Stripe (live mode)

- [ ] Activate the account (business details, bank, identity). Until activated, live keys cannot charge.
- [ ] Platform profile for **Connect**: enable Connect, choose **Express** accounts, set branding, and
      confirm the `transfers` capability is on by default. Complete the Connect platform review if asked.
- [ ] Payment methods: create the card-only configuration in **live mode** ("YBuy cards": Cards, Apple
      Pay, Google Pay; everything else off) and set `STRIPE_PAYMENT_METHOD_CONFIG` to its live id.
      Apple Pay needs the domain verified in Stripe.
- [ ] Two webhook endpoints in live mode: `https://<site>/api/stripe/webhook` (events listed in
      payments-setup.md) and `https://<site>/api/stripe/connect-webhook`. Copy both signing secrets.
- [ ] Radar: leave on; review the default rules for card-testing on checkout.
- [ ] Disputes: set the dispute notification email to a mailbox someone reads daily.
- [ ] Do one real small payment, one refund and one payout end to end with your own accounts
      (manual test script below).
- [ ] **Tax:** see "External reviews". The flat 7% rate is a placeholder.

## 3. Vercel

- [ ] **Plan:** Hobby is fine for personal testing only (non-commercial, test-mode Stripe). **Upgrade to
      Pro before any live payment or real customer**; commercial use on Hobby breaks Vercel's terms.
- [ ] Import the Git repo as a project. Framework preset Next.js; build command `pnpm build`; Node 20+
      or 22; install command `pnpm install`. Set the function region near your Supabase region.
- [ ] Add the environment variables below (Project → Settings → Environment Variables), Production
      scope (add Preview scope with test-mode values if you use preview deployments). Mark every
      **secret** as **Sensitive**. `NEXT_PUBLIC_*` are inlined at build: changing one needs a redeploy.

      | Variable | Kind | Notes |
      |---|---|---|
      | `NEXT_PUBLIC_SITE_URL` | public | canonical URL, e.g. `https://ybuy.app` (no trailing slash) |
      | `NEXT_PUBLIC_SUPABASE_URL` | public | Supabase project URL |
      | `NEXT_PUBLIC_SUPABASE_ANON_KEY` | public | anon key (protected by RLS) |
      | `NEXT_PUBLIC_IMAGE_BASE_URL` | public | public listing-photo bucket URL prefix |
      | `NEXT_PUBLIC_MAP_STYLE_URL` | public | optional; defaults to OpenFreeMap |
      | `SUPABASE_SERVICE_ROLE_KEY` | **secret** | bypasses RLS; server only |
      | `STRIPE_SECRET_KEY` | **secret** | `sk_test_` until launch, then `sk_live_` |
      | `STRIPE_WEBHOOK_SECRET` | **secret** | `/api/stripe/webhook` signing secret |
      | `STRIPE_CONNECT_WEBHOOK_SECRET` | **secret** | `/api/stripe/connect-webhook` signing secret |
      | `STRIPE_PAYMENT_METHOD_CONFIG` | server config | `pmc_...`, not secret |
      | `RESEND_API_KEY` | **secret** | |
      | `EMAIL_FROM` | server config | verified Resend domain, not secret |
      | `OPENROUTER_API_KEY` | **secret** | AI listing drafts; optional (owners type the text without it). Model and limits: `platform_config.ai_draft_*` |
      | `GOOGLE_MAPS_API_KEY` | **secret** | address autocomplete (Places API New); optional, fields are plain inputs without it. Limits: `platform_config.places_*` |
      | `CRON_SECRET` | **secret** | same value as Vault `cron_secret` |

      Never set in production: `NEXT_PUBLIC_DEV_MOCK_SESSION`, `ENABLE_DEV_UI`, `ENABLE_DEV_SWITCHER`,
      `STRIPE_API_BASE`, `OPENROUTER_API_BASE`, `GOOGLE_PLACES_API_BASE`, `DATABASE_URL`, `NEXT_PUBLIC_DEMO_MODE`.
- [ ] Deploy; open `/api/config`. Then check `curl -X POST https://<site>/api/cron/handoffs -H "authorization: Bearer <CRON_SECRET>"`
      returns 200 (pg_cron uses the same route; do **not** add Vercel Cron, Hobby only allows daily jobs).
- [ ] Custom domain (Project → Settings → Domains), HTTPS is automatic; set `NEXT_PUBLIC_SITE_URL` to it
      and redeploy. Update the Supabase Vault `app_base_url` secret to the same URL.
- [ ] Set `ALLOW_INDEXING=1` on production only.
- [ ] Firewall (Pro): rate-limit rule for `/api/*` (for example 100 requests per minute per IP) and
      `/sign-in`; bot protection on. Do not rate-limit `/api/stripe/*` or `/api/cron/*`.
- [ ] Observability: Vercel Logs; add an alert on error rate (Pro: Observability / log drains).

### Google Places (address autocomplete)

- [ ] Google Cloud Console: create or pick a project and **link a billing account** (Places API (New) needs billing).
- [ ] APIs & Services, Library: enable **Places API (New)** only.
- [ ] Credentials, Create API key. Restrict it: **API restrictions** = Places API (New) only. Calls are made by our
      server, so use **IP address** restrictions if your host has stable egress IPs; otherwise keep the API restriction
      and rely on the budget alert. Never use an HTTP-referrer restriction and never put the key in a `NEXT_PUBLIC_` variable.
- [ ] Billing, Budgets & alerts: monthly budget with alerts at 50%, 90% and 100%. Optionally cap the Places API (New)
      quota (APIs & Services, Places API (New), Quotas).
- [ ] Set `GOOGLE_MAPS_API_KEY` in the host as a secret and redeploy. Check: type 3+ characters in a pickup address
      field; suggestions appear with "Powered by Google".
- [ ] Attribution: suggestions show "Powered by Google". Confirm it meets Google's current attribution rules for
      Places Autocomplete without a Google map (switch to their logo asset if required).
- [ ] Review `platform_config.places_*` (countries, minimum characters, debounce, requests per minute) and
      api-gaps `google-data-storage` with counsel.

## 4. Resend

- [ ] Move to a **paid plan** (api-gaps `email-quota`): on the free tier a busy day exhausts the daily
      limit. Then raise `email_daily_limit` and `email_monthly_limit` in `platform_config` to match.
- [ ] Verify your sending subdomain (SPF, DKIM, DMARC) and set `EMAIL_FROM` to it.
- [ ] Send a booking confirmation, a sign-in email and a support request to an outside inbox
      (Gmail and one other); check they land in the inbox, not spam.

## 5. Content and legal

- [ ] Replace the marked placeholder text in `src/lib/legal/content.ts` (terms, privacy) with
      counsel-approved text, then bump `platform_config.terms_version`.
- [ ] Review FAQ copy (`src/lib/help/faq.ts`) against the real policies.
- [ ] Damage waiver wording ("waiver", not "insurance") and claim rules match the terms (api-gaps
      `legal-protection`).

### 5a. Compliance audit (Dec 11, 2026): to do before launch

From the 14-point "don't get sued" audit of the prototypes. Deferred on purpose; not legal advice.
Final wording of every policy needs counsel sign-off.

**P0: before launch**
- [ ] Legal pages: `/legal/terms`, `/legal/privacy`, `/legal/cookies`, `/legal/refunds`, `/legal/accessibility`,
      `/legal/copyright`, versioned in Supabase with "Last updated", linked in a site-wide footer.
- [ ] Sign-up: unticked "I agree to the Terms and Privacy Policy" checkbox; record user, policy, version and time;
      re-prompt when the Terms version changes.
- [ ] Remove unsupported claims: replace "Phone and ID verified" with what is true per user ("Email and age
      verified"; "ID verified" only after a passed Stripe Identity check). Audit "verified / insured /
      guaranteed / safe / protected" copy.
- [ ] Listing photos: required "I took these photos or have the right to use them" checkbox, stored on the listing.
- [ ] Copyright (DMCA): register a designated agent with the US Copyright Office (renew every 3 years), publish
      it on `/legal/copyright`, add "Report this listing or photo" → Trust & Safety queue.
- [ ] Refund page generated from the same config the app uses (fees, $50 waiver cap, deposit timing).

**P1: first month**
- [ ] All-in price on cards and listing page once dates are picked; owners see earnings after the 12% fee.
- [ ] Reviews policy (FTC 16 CFR Part 465): completed bookings only, no incentives, no self/linked reviews,
      owners can reply but not edit or hide; "Report review" with moderation for policy reasons only.
- [ ] Account → Privacy: "Download my data" (JSON) and "Delete my account" (blocked while bookings, payouts or
      disputes are open; keep records tax and Stripe require).
- [ ] Separate, unticked marketing-email opt-in; store and allow withdrawing every consent.

**P2: when analytics, embeds or new states are added**
- [ ] Cookie banner (Accept all / Reject all / Choose, equal weight) + cookie settings link, or cookieless analytics.
- [ ] Maps and video load only after click or consent (Stripe is essential).
- [ ] Data map and retention schedule in admin; scheduled deletion or anonymisation job.
- [ ] Check state privacy laws (Nebraska Data Privacy Act exempts SBA small businesses except selling sensitive
      data without consent) before expanding to other states.

**Staff tools**
- [ ] Admin → Legal & compliance: policy versions and acceptance counts, consent records, retention schedule,
      DMCA agent details and renewal date.
- [ ] Support case types: copyright takedown, review report, data export/deletion request, privacy question →
      Trust & Safety with a deadline.

## 6. Final manual test script

Use live mode with two real accounts (A owns, B rents) and small amounts. Tick each.

1. A signs in with Google, completes onboarding, switches to Owning. **No payout setup yet.**
2. A creates a listing (photos, AI draft, price with weekly/monthly discount, open right away for
   30 days, same-day notice, handoff times) and publishes without payout setup: confetti and the
   live screen. A $1,000.01+ item goes to review: approve it in the SQL editor (`approve_listing`).
   A second listing opening next month shows "Available from" in search. When a window ends the
   listing closes (photos stay visible, it shows as unavailable); the owner reopens it with one tap.
3. B signs in with email code, searches by ZIP, saves the listing (heart), opens it, sees the rating
   area and approximate location only.
4. B books for tomorrow with the damage waiver; pays by card at Checkout. Booking is **confirmed by the
   webhook** (close the tab before the redirect to prove it). Both get the confirmation email.
5. B tries to book A's listing as A, and A tries to book their own: both refused.
6. Message each other; a phone number in a message is hidden.
7. Handoff: windows chosen, hold placed (3-D Secure card too), pickup PIN works, condition photos taken.
8. Return, owner review, completed. The payout is held until A finishes Stripe Express setup (from
   the live screen or dashboard); then A receives it in Stripe.
9. Both leave a review; neither is visible until both are in; both appear together.
10. Cancel a second booking in each tier (more than 48 h, 24-48 h, under 24 h); refunds match the
    quote shown. Owner cancels one: full refund.
11. Bidding: from the live screen A opens dates 2+ days out for bids; B and a third account bid per
    day; bidding closes 24 h before pickup; winner pays within the window. Book now ends it at once.
12. Late return charge and a damage claim on a test booking; renter accepts one, disputes another;
    resolve the dispute in the SQL editor (runbook).
13. Request an item as B; A (nearby) replies with the listing; B sees the reply and gets the notice.
14. Contact form and "Report a problem" from a booking: both arrive at `support_email`.
15. Account deletion: blocked while something is open; allowed after; the profile is anonymized.
16. Chargeback test: Stripe test dispute card in test mode first; confirm the ops alert arrives.
17. Mobile: run steps 3-4 on a phone (iOS Safari and Android Chrome).
18. Lighthouse on the homepage and a listing (mobile): compare with api-gaps `perf` and `bundle`.

### Phase 14: dev site with Stripe test mode

Use the deployed dev site and Stripe **test mode**, not live keys or real cards. Use separate owner A
and renter B, test listings with open return windows, and Stripe test cards. Check that the dev Stripe
webhook is enabled. Keep the booking references for checking receipts and refunds.

1. **Instant extension:** B starts an active rental on an instant-book listing, chooses Extend rental,
   a later date and an available return window, then confirms a zero or waived quote. **See:** the quote
   and any waiver before confirming; the booking shows the new return date and window afterwards.
2. **Paid extension:** B requests a chargeable extension and pays at test Checkout; for a request-mode
   listing, have A approve it before B pays. Return to the booking without reloading. **See:** the
   request waits for approval where applicable, then "Confirming payment..." until the webhook processes
   payment; the return date updates on its own. Closing Checkout without paying must not extend it.
3. **Extension refund:** In a controlled dev test, delay delivery of a paid extension webhook until
   its reservation expires, then deliver the signed test event. **See:** the original return date
   remains, a full refund is recorded in test Stripe and on the receipt, and B is notified. Do not
   use a live event or issue a manual Dashboard refund as a substitute for this automatic-refund test.
4. **Receipts:** As B, open the booking receipt and Account → Receipts, including the refunded booking;
   print or save a receipt as PDF. **See:** booking and confirmed extension amounts, any refund, card
   last four, and total; refunded paid bookings remain listed and the print view omits navigation.
5. **Tax forms:** As A with a test Connect payout account, open Account → Tax forms; if Stripe requires
   information, follow the setup link. **See:** the Stripe-issued-forms explanation and dashboard
   button, plus the outstanding-requirements prompt when applicable. Without a payout account the card
   is absent.
6. **Pickup checklist:** At pickup, as B open the booking and arrive. **See:** no PIN until B checks
   that the item works and matches A's condition photos; after both checks, show the PIN. Complete pickup,
   then accept or flag the condition and add photos there if needed.
7. **Safety:** Open Safety from Help and the footer. **See:** meeting and pickup guidance, emergency
   advice to call 911 first, protection information, reporting and the Blocked people link.
8. **Report and block:** As B report A or a message, then block A; try a new message, booking and request
   reply from the blocked pair. **See:** a report confirmation, refused new interactions, readable
   existing messages, and A in Account → Blocked people; unblock and confirm A disappears from that list.
   Existing bookings continue through Support.
9. **Signed-out phone home:** Sign out and open the home page at phone width. **See:** listings before
   the hero, truthful trust information and the three renting steps, without horizontal scrolling.

## 7. Open external reviews (not code)

| Review | Who | Why it blocks launch |
|---|---|---|
| Sales and rental tax | accountant | api-gaps `tax`, `tax-review`: flat 7% is a placeholder; late fees, delivery, installation, waiver |
| Damage waiver / protection | lawyer, possibly licensing | api-gaps `legal-protection` |
| Terms and privacy | lawyer | placeholders in the app |
| Payments compliance | Stripe account review | marketplace, Connect, cards-only |
| Security | optional third-party pen test | the in-repo audit (api-gaps "Phase 11a: security audit") is automated checks, not a pen test |
| Insurance | broker | liability for items and handoffs |
| Accessibility | optional external audit | automated axe runs are in e2e; no manual screen-reader audit yet |

## 8. After launch

- [ ] Watch `ops_alerts` and the ops mailbox daily for the first two weeks.
- [ ] Check Stripe Dashboard → Balance and the Connect payouts report each week.
- [ ] Review `support_requests` daily (runbook).
- [ ] Re-run Lighthouse; decide on the open `bundle` item.

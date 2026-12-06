# Auth setup: Supabase, Google, Meta (Facebook, disabled), Apple (disabled), Vercel

**Launch status:** Google and email are **active**. Facebook and Apple are **disabled** via the config
flags `auth.providers` (`{ id: "facebook" | "apple", enabled: false }`). Their code paths, buttons and
copy are kept and render only when enabled. Steps to enable each later are in §5 (Facebook) and §7 (Apple).

Everything you need to configure outside the codebase for Phase 2. Replace the placeholders:

| Placeholder | Example |
|---|---|
| `<project-ref>` | the Supabase project ref, e.g. `abcdefghijklmnopqrst` |
| `<vercel-project>` | your Vercel project name, e.g. `ybuy` |
| App URL (production) | `https://<vercel-project>.vercel.app` |
| App URL (local) | `http://localhost:3000` |

> The OAuth providers redirect to **Supabase** (`https://<project-ref>.supabase.co/auth/v1/callback`),
> never directly to the app. Supabase then redirects to the app's `/auth/callback`, which must be in
> Supabase's redirect allow-list.

---

## 1. How sign-in works

| Method | Flow | App routes |
|---|---|---|
| Google (active); Facebook (disabled) | OAuth with PKCE via Supabase | browser → provider → Supabase → `/auth/callback?code=…` → session cookie → onboarding or `next` |
| Email | Passwordless. One email with a **link** and a **6-digit code** | link → `/auth/confirm?token_hash=…&type=email`; or the user types the code on the sign-in page |
| Email change (onboarding) | Supabase "secure email change" confirmation link | `/auth/confirm?…&type=email_change` → back to `/onboarding?email_verified=1` |
| Phone (optional, after profile setup) | `auth.updateUser({ phone })`, then six-digit SMS code with `verifyOtp({ type: "phone_change" })` | Onboarding / account; never phone sign-in |
| Apple (disabled) | Config flag `auth.providers` → `apple`, `enabled: false`; see §7 | n/a |

Sessions use `@supabase/ssr` cookies. `src/middleware.ts` refreshes the session and protects
`/onboarding, /activity, /owner, /account, /messages, /notifications, /bookings, /book, /requests`.
Signed-out visitors are sent to `/sign-in?next=<path>`. Signed-in users who haven't finished onboarding
are sent to `/onboarding?next=<path>`. `next` is sanitised (same-origin paths only).

### Why passwordless
I recommend **magic link + 6-digit code** over email + password:
- Every email sign-in proves control of the inbox, so "verified email" is guaranteed without a
  separate email verification step. Optional phone verification is separate and enables signup rental credit and support call-backs.
- No password storage, reset flow, or credential-stuffing exposure.
- The code fallback fixes the two classic magic-link problems: the link opening in a different
  browser/app, and corporate email scanners "clicking" (consuming) the link first.
- Trade-off: each email sign-in sends an email, and Resend Free allows **100 emails/day**. Most people
  will use Google/Facebook. Watch the volume and move to Resend Pro if email sign-ins grow.

### Account linking
<a id="account-linking"></a>
**Rule:** one person, one account, keyed by **verified email**.
1. **Same verified email, different provider → same account.** Supabase's automatic identity linking
   attaches the new identity (e.g. Facebook) to the existing user (e.g. Google). Email sign-in counts
   as verified. Nothing to configure: this is Supabase's default.
2. **Unverified email that matches an existing account → refused, not duplicated.** If a provider
   returns an email it hasn't verified, Supabase creates a separate user. Right after the OAuth
   callback, the app calls `public.account_email_conflict()`. If it returns true, the app signs out,
   deletes the just-created duplicate with the service-role key, and shows "This email already has a
   YBuy account. Sign in the way you did before." (`/sign-in?error=account_exists`). Pre-existing
   accounts are never deleted; only a user created within the last 2 minutes is removed.
3. **Provider returns no email → refused** with an explanation (`provider_email_missing`).
4. **Changing email** (onboarding/account) uses Supabase's confirmation link; an address already used by
   another account is rejected (`email_in_use`).

Keep **Authentication → Sign In / Providers → "Allow manual linking"** **off** (not needed; reduces
attack surface).

---

## 2. Environment variables

See `.env.example`.

| Variable | Where | Secret? |
|---|---|---|
| `NEXT_PUBLIC_SITE_URL` | build | no |
| `NEXT_PUBLIC_SUPABASE_URL` | build | no |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | build | no (RLS protects data) |
| `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | build | no (public widget site key) |
| `SUPABASE_SERVICE_ROLE_KEY` | **runtime only** | **yes**: never `NEXT_PUBLIC_`. Imported only through `src/lib/env.server.ts` (guarded by `server-only`, so importing it from browser code fails the build). |
| `NEXT_PUBLIC_DEV_MOCK_SESSION` | dev only | no. Compiled out of production builds; `pnpm test:guard` proves it. |

`NEXT_PUBLIC_*` values are inlined at **build** time: set them where the build runs (local
`.env.production`, or Vercel → Project → Settings → Environment Variables).

Vercel secret (runtime): add `SUPABASE_SERVICE_ROLE_KEY` in Project → Settings → Environment Variables, mark it **Sensitive**.
Locally put it in `.env.local` (git-ignored).

---

## 3. Supabase dashboard

1. **Create the project** (Free plan; remember Free projects pause after 7 days without activity).
2. **Apply migrations**
   ```bash
   pnpm dlx supabase login
   pnpm dlx supabase link --project-ref <project-ref>
   pnpm dlx supabase db push          # applies supabase/migrations/*
   ```
   This creates `public.profiles` with RLS, the auth trigger, `account_email_conflict()`, and the public
   `avatars` bucket (1 MB, WebP/JPEG) with per-user folder policies.
3. **Authentication → URL Configuration**
   - Site URL: `https://<vercel-project>.vercel.app`
   - Redirect URLs (add all):
     - `http://localhost:3000/**`
     - `https://<vercel-project>.vercel.app/**`
     - (optional, for `wrangler dev`) `http://localhost:8787/**`
4. **Authentication → Sign In / Providers**
   - **Email**: enabled. *Confirm email*: on. *Secure email change*: on. Email OTP length: 6.
     Email OTP expiration: 3600 s.
   - **Google**: enabled, with the Client ID/Secret from §4.
   - **Facebook**: leave disabled until §5 is done.
   - **Apple**: leave disabled (§7).
   - **Phone**: enable phone confirmations with **Twilio Verify** for real SMS; keep phone sign-up/sign-in disabled.
5. **Authentication → Emails → SMTP settings** (the default sender is ~2 emails/hour and only to team
   members, so it can't be used for real users):
   - Host `smtp.resend.com`, port `465`, username `resend`, password = a Resend API key
   - Sender: `YBuy <no-reply@your-domain>` (domain verified in Resend first)
6. **Authentication → Rate limits**: set *emails sent per hour* to a value that fits Resend Free
   (100/day), e.g. 30. The UI's resend cooldown is 60 s (`auth.emailResendSeconds` in config).
7. **Authentication → Emails → Templates** <a id="email-templates"></a>. Links must go to the app's
   `/auth/confirm` with a `token_hash` (works across browsers, no PKCE verifier needed). The app's
   redirect URL always carries a query (`?flow=…`), so append with `&`:

   **Magic Link** *and* **Confirm signup** (new users signing in by email get "Confirm signup"):
   ```html
   <h2>Sign in to YBuy</h2>
   <p><a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email">Sign in to YBuy</a></p>
   <p>Or enter this code: <strong>{{ .Token }}</strong></p>
   <p>YBuy will never ask you for this code.</p>
   <p>This link and code work once and expire in 1 hour. If you didn't ask for this, ignore this email.</p>
   ```
   Staff can use Google (when enabled), the emailed code, or the link, then must complete
   authenticator verification. The Google account must belong to an active staff member. The
   default Supabase link uses PKCE and must be opened in the browser that requested it; the
   token-hash template above also supports links opened in another browser.
   **Change Email Address**:
   ```html
   <h2>Confirm your email for YBuy</h2>
   <p><a href="{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email_change">Confirm {{ .NewEmail }}</a></p>
   ```
8. **Testing the database rules** (optional, needs Docker): `pnpm dlx supabase test db` runs
   `supabase/tests/database/*.test.sql`. Without Docker, `pnpm test:db` runs the same RLS rules on
   PGlite.

### Phone verification and signup credit

- Production Auth must use the **Twilio Verify** SMS provider, its Account SID, Auth Token, and Verify Service SID configured as secrets in Supabase. Set six-digit codes and a 60-second send frequency. Never configure production test numbers or OTPs.
- `supabase/config.jsonc` is **local only**; never push the checked-in local Auth config. The test-OTP startup restriction and its environment flag are removed. This does not configure hosted Auth or enable test OTPs on production.
- Dev Auth test phones are `15555550100` through `15555550102`, code `000000`, configured manually in the dev dashboard. Configure additional numbers in the `155555501xx` range there when needed; changing a hint does not provision an OTP. The phone step shows test instructions only for the exact HTTPS dev project `pchowdsutookdorsprec`. Fictional-number validation still requires that project's Vault marker `sms_test_otp_project_ref=pchowdsutookdorsprec`; never provision it on production. Once verified, every test phone follows ordinary lifetime claims, active-account uniqueness, and signup rewards, without bonus exemptions or refusals.
- Before applying the new verified-phone migration locally, provision a random **32+ character** Vault secret named `reward_phone_hmac_key` using `vault.create_secret`. Keep it stable: rotating/removing it breaks lifetime phone deduplication. Never put it in client env or source control. Existing verified accounts are backfilled; migration and verification fail explicitly without the key when an eligible verified phone exists.
- US geographic numbers only; browser validation uses libphonenumber-js and the database mirrors its US geographic numbering pattern (including NANP exchange checks). Auth's digits-only phone storage is normalized to E.164 for HMAC and display.
- Bonus claims survive account deletion. The database grants configured `reward_signup_points` once for a confirmed email and phone, ledger reason `signup_verified`, in the confirmation transaction. Points are **rental credit only**, never owner payout or cash.
- When `rewards_enabled` is off, eligibility reserves that phone without awarding points. Enabling the flag processes pending claims; a five-minute database cron also handles scheduled enablement. Deleted users never receive pending awards. A re-registered account cannot reuse a reserved/awarded phone for another bonus. Pending credit requires the claimant still to have that same verified phone; switching numbers does not transfer the reservation.
- The UI allows three code attempts per send and resend after 60 seconds; Supabase/Twilio remain the authoritative SMS rate/verification controls. Messages stay available without a phone; call-backs require `auth.users.phone_confirmed_at`.
- Accounts with enrolled MFA may require AAL2 for phone changes. The phone step asks for the existing authenticator code, upgrades the session through Supabase `challengeAndVerify`, and retries the pending SMS operation. MFA failures do not consume SMS attempts; no factors are enrolled, removed, or bypassed.
- The celebration requires a new `signup_verified` ledger ID returned by authenticated `my_signup_reward_status`, after successful phone verification. It uses ledger points/credit and publishes the server balance to user-scoped header/account queries. Existing awards do not replay. Receipt failures can be retried without re-verifying SMS. Reduced motion shows final values with a fade and no confetti; only the card announces the reward.

#### After the next dev deployment

No hosted settings are changed by this local-only phase, and no migration enables rewards.

1. Deploy the new app and migration to **dev** `pchowdsutookdorsprec`, preserving the stable HMAC secret and dev test-phone marker.
2. Sign in as **Super Admin** and open **Control center > Feature flags** (`/control/flags`). Open `rewards_enabled`.
3. Set **Enabled: On**, **Environment: Development**, and **Rollout %: 100**. Clear **Rollout expires at** and **Scheduled enable at** for immediate, non-expiring enablement. Click **Save flag**, select an audit reason, then **Confirm flag**. Confirm the row is **On**, not **Emergency off**.
4. Confirm the public configuration reports `rewards.enabled: true` for dev. Verify an unused configured test phone with a confirmed email; check one `signup_verified` ledger entry and the matching header/account balance. Existing pending eligibility is processed when the flag turns on. Another active account's phone is refused; after deletion its lifetime claim still prevents a second bonus.

Actual production `xwmnfnhnnxxaarbfkqrp` remains unchanged.

### CAPTCHA and disposable-address policy

1. Create a Cloudflare Turnstile widget for the app's production hostnames. Set its **site key** as
   `NEXT_PUBLIC_TURNSTILE_SITE_KEY` at build time. In Supabase Dashboard → Authentication → Bot and
   Abuse Protection, enable CAPTCHA, select Turnstile, and enter the widget's **secret** there.
   Never put a real secret in this repository or chat.
2. Apply the disposable-domain migration, then enable **Before User Created** under
   Authentication → Hooks and select the Postgres function `public.hook_block_disposable_email`.
   Both dashboard settings are required: deploying the app and migration alone does not enable them.
   The hook runs before a new account is created, including OAuth signups, and does not run for
   existing accounts. A rejected new email request sends no code.
3. OAuth buttons are exempt from the Turnstile widget: Google and Facebook handle their own bot
   protection, and initiating OAuth sends no sign-in email. Supabase does not enforce its CAPTCHA on
   OAuth authorization. Staff email sign-in uses the same widget; staff Google sign-in and MFA are
   unchanged.
4. For local Supabase, `supabase/config.jsonc` enables the documented always-pass **test** secret and
   the hook; use the corresponding test site key in `.env.local`. Never use test keys in production.
   The demo uses the test site key and the mock Supabase; the one-click demo path uses a dummy token
   only against that mock. E2E intercepts the widget and the mock requires the dummy token.
5. To refresh the maintained MIT-licensed `disposable-email-domains` dataset, update its pinned
   package and lockfile, then run `node scripts/auth/generate-disposable-domains.mjs
   supabase/migrations/<new_timestamp>_disposable_email_hook.sql`. Review and apply the new migration;
   never edit an already-applied migration. Exact domains and the upstream wildcard list are included.

Supabase CAPTCHA applies to OTP requests (including resends via `signInWithOtp`); verification of
an existing code or link and email-change confirmation do not need a CAPTCHA. This app does not use
public password signup, password reset, anonymous sign-in, or the Auth `resend` endpoint. Admin
generated test links are separate from public sign-in.

---

## 4. Google Cloud Console

1. Create (or pick) a project → **APIs & Services → OAuth consent screen** (Google Auth Platform):
   - User type **External**; app name **YBuy**; support email; developer contact.
   - Scopes: `openid`, `email`, `profile` (non-sensitive: no Google verification review needed).
   - Authorized domains: `supabase.co` and, once you have one, your production custom domain.
     (`vercel.app` belongs to Vercel and can't be verified as yours, so use a custom domain before
     public launch if you want your own domain on the consent screen.)
   - While in **Testing**, only listed test users can sign in. **Publish** the app for launch.
2. **Credentials → Create credentials → OAuth client ID → Web application**
   - Authorized JavaScript origins:
     - `http://localhost:3000`
     - `https://<vercel-project>.vercel.app`
   - Authorized redirect URIs:
     - `https://<project-ref>.supabase.co/auth/v1/callback`
     - (only if using the local Supabase CLI stack) `http://127.0.0.1:54321/auth/v1/callback`
3. Copy the **Client ID** and **Client secret** into Supabase → Providers → Google.

## 5. Meta for Developers (Facebook Login): disabled at launch

**Status:** disabled (`auth.providers` → `facebook`, `enabled: false`). Nothing in this section is needed
for launch. To enable later:

1. **developers.facebook.com → My Apps → Create app**, use case *Authenticate and request data from
   users with Facebook Login*.
2. **App settings → Basic**
   - App domains: `<project-ref>.supabase.co`, `ybuy.<workers-subdomain>.workers.dev`
     (`localhost` is allowed automatically in Development mode)
   - **Privacy Policy URL** and **Terms of Service URL**: required to switch the app to Live
     (content gap: `/legal/privacy`, `/legal/terms` don't exist yet, see `docs/api-gaps.md`)
   - **User data deletion**: instructions URL (e.g. `/help/security#delete-account`) — required for Live
3. **Use cases → Facebook Login → Settings**
   - Client OAuth login: **On**; Web OAuth login: **On**; Enforce HTTPS: **On**;
     Use Strict Mode for redirect URIs: **On**
   - Valid OAuth Redirect URIs: `https://<project-ref>.supabase.co/auth/v1/callback`
4. **Permissions**: `email` and `public_profile` (Standard Access is enough; no App Review needed).
5. Copy **App ID** and **App secret** into Supabase → Providers → Facebook.
6. Switch **App Mode** to **Live**. In Development mode only app roles/testers can sign in.
7. In Supabase → Providers → Facebook, enable it. Then set `enabled: true` for `facebook` in the
   `auth.providers` config. The button and "Facebook" copy appear automatically.

Some Facebook accounts have no email (phone sign-ups) or an unverified one. The app handles both:
no email → explained error; unverified → onboarding asks for an email and confirms it by link.

## 6. Vercel

- The project gives `https://<vercel-project>.vercel.app`. Full variable list: `docs/launch-checklist.md` section 3.
- After adding a custom domain, add it to: Supabase redirect URLs, Google JS origins and authorized
  domains, Meta app domains.
- Preview deployments get a different URL each time; sign-in only works on URLs in the Supabase allow-list.

## 7. Sign in with Apple: disabled at launch

**Status:** disabled (`auth.providers` → `apple`, `enabled: false`). Requires a paid Apple Developer
Program membership ($99/yr) and a client secret that must be regenerated every 6 months. To enable later:
create a Services ID + Sign in with Apple key in the Apple Developer portal, add the Supabase callback as
the return URL, configure Supabase → Providers → Apple, then set `enabled: true` for `apple` in the
`auth.providers` config. The button and "Apple" copy appear automatically.

## 8. Brand assets
<a id="brand-assets"></a>
The buttons show the official Google, Apple and Facebook marks to the left of the label. The files are
loaded from `public/brand/{google,apple,facebook}.svg`. Download them from each provider's official
brand resources (see `public/brand/README.md`); until a file exists, that button shows its label only.

## 9. Tests that cover this setup

| Command | What it proves |
|---|---|
| `pnpm test` | validation, redirect sanitising, error mapping, route rules, photo prep, **RLS** (PGlite) |
| `pnpm build:e2e && pnpm test:e2e` | sign-in page, OAuth success/cancel/no-email/duplicate (mocked provider round-trip via `e2e/mock-supabase`), magic link + code, expired links, rate limit, redirects, onboarding validation, photo upload, completion, mode switch, axe on every new page |
| `pnpm test:guard` | a production build made **with** `NEXT_PUBLIC_DEV_MOCK_SESSION=1` contains no mock session |

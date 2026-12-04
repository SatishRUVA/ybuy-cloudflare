# Local real-environment testing

Uses the real Supabase dev project and Stripe **test** keys in `.env.local` (not the mock). Ten
`@ybuy.test` accounts, plus a dev-only "Switch profile" dropdown in the header.

## Setup
1. `.env.local`: Supabase URL and keys of the dev project, `sk_test_` Stripe key, `CRON_SECRET`,
   `STRIPE_PAYMENT_METHOD_CONFIG` (card-only `pmc_`), `ENABLE_DEV_SWITCHER=1`.
2. Migrations applied: `pnpm supabase link --project-ref <ref>`, then `pnpm supabase db push --remote`.
3. `pnpm dev` (keep it running; the seed drives its API). If it is not on the site URL's port, set
   `SEED_APP_URL=http://localhost:<port>`. Unset `RESEND_API_KEY` to avoid emailing `@ybuy.test`.

## Local concurrency script: handoff PIN key

The PIN scenario in `scripts/db/booking-concurrency.mjs` needs `handoff_pin_key` in the local
Supabase Vault. After `pnpm supabase start`, open the local SQL editor at
`http://127.0.0.1:54323` (or connect to the local database) and create a local-only random key:

```sql
select vault.create_secret('<random 32+ character value>', 'handoff_pin_key');
```

Do not use a production or dev-project key and do not commit the generated value. Run the
concurrency script against the local database only; changing this key invalidates any PINs issued
with the old key.

The balance Checkout lease can be checked independently with
`pnpm db:concurrency -- --yes --only balances`; it does not need the PIN key.

## Seed (idempotent)
`pnpm seed:testusers [--skip-bookings] [--auto-pay]`
- Creates users, profiles, Stripe Connect accounts, listings, the auction, then bookings through the
  app's own API (create booking, Checkout, reconcile, holds, PIN handoff).
- Checkout links are printed. Pay them with card `4242 4242 4242 4242`, any future date and CVC
  (`--auto-pay` tries a headless browser first; Stripe may block it). **Re-run the seed afterwards**:
  it confirms payments, places holds, and moves bookings to their target state.
- Connect onboarding links are printed for owners who need it. Finish with Stripe test data
  (SSN `000-00-0000`, routing `110000000`, account `000123456789`), then re-run the seed.

## Switch
Header dropdown, grouped Owners / Renters. Works only when `NODE_ENV=development`,
`ENABLE_DEV_SWITCHER=1`, the site URL is localhost, and the email ends in `@ybuy.test`. Each switch
is logged (`[dev-switcher]`). `pnpm test:guard` proves it is absent from production builds.

## Reset
Re-running is safe. Full reset of the dev project: `pnpm supabase db reset --linked` (wipes it), then
push and seed again. Stripe test objects can be cleared in the Stripe dashboard (test mode).

## Which account for which flow
| Account | Use for |
|---|---|
| Maya Lindqvist (owner 1) | Published listings, one opening next month ("Available from"), one closed (Reopen), owner dashboard, also rents (booking) |
| Dre Whitaker (owner 2) | No payouts yet: live listings, earnings held, "Set up payouts" prompts |
| Sofia Brandt (owner 3) | Drafts, publish flow (no payout setup needed), live screen, open dates for bids |
| Marcus Okafor (owner 4) | Pending-review listing |
| Priya Nair (owner 5) | Listing open for bids (per-day bids, Book now) |
| Tyler Hansen (renter 1) | Upcoming booking; bid on the auction |
| Alicia Moreno (renter 2) | Active rental, return handoff due |
| Jordan Pierce (renter 3) | Completed, awaiting review |
| Keisha Dawson (renter 4) | Unpaid balance (`/payments/due`) |
| Ben Sorensen (renter 5) | New account, first booking |

## Address autocomplete
- **Without a key:** leave `GOOGLE_MAPS_API_KEY` unset. Every address field is a plain input; type the full
  address and ZIP by hand. The server still checks ZIPs.
- **With a key:** put a restricted dev key (Places API (New) only) in `.env.local` as `GOOGLE_MAPS_API_KEY` and
  restart `pnpm dev`. Type 3+ characters in the wizard handoff step, the booking review address, onboarding city,
  or the search/home location field. Billing applies; use a separate dev key with a low budget alert.
- **Automated tests** never call Google: unit tests mock `fetch`, e2e uses the mock server (`GOOGLE_PLACES_API_BASE`).

## Known limits
- Connect accounts are created with Accounts v2 (recipient, Express dashboard); reads and onboarding
  links still use the v1 endpoints, which work on v2 accounts. Moving webhooks to v2 thin events is not done.
- Stripe's hosted Checkout may block headless browsers, so payments are paid by hand (see Seed).
- Renter 2's first booking can sit in a lapsed hold; the next seed run replaces it.

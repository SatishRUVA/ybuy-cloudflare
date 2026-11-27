# API gaps

Endpoints the UI needs that don't exist yet. Each is stubbed behind a typed service in
`src/lib/api/*` (fixtures in `src/lib/fixtures`, tagged `TODO-REMOVE`). The UI never computes
business values; it formats whatever these return.

| Id | Needed by | Endpoint (proposed) | Shape (Zod) | Status |
|---|---|---|---|---|
| <a id="viewer-summary"></a>viewer-summary | Header (all screens) | `GET /me/summary` → unread message + notification counts | `ViewerSchema.unread` (`src/lib/api/schemas/viewer.ts`) | Stub: identity, name, avatar and mode are real (Supabase session + `profiles`); counts are `0` |
| <a id="config"></a>config | Sign-in (providers, resend cooldown), onboarding (terms version, legal URLs, avatar limits), wizard (photo limits, AI flag), bidding (cap/floor flags) | `GET /config` | `AppConfigSchema` (`src/lib/api/schemas/config.ts`) | Fixture (`src/lib/fixtures/config.ts`). Values follow the approved decisions: Google ✓, Facebook ✓, Email ✓, Apple ✗; AI off; bid cap/floor off; photos 1–4 / 3 MB each after browser compression / 320 px; avatar 512 px WebP; terms version `2026-11` |
| <a id="account-deletion"></a>account-deletion | Account area (Phase 7); Meta requires data-deletion instructions for Live mode | `POST /me/delete` (server, service role) | n/a | Not built. Needs a policy for active bookings/holds before deleting. |

Implemented directly on Supabase (no gap): `profiles` read/update (RLS), `account_email_conflict()` RPC,
`avatars` storage (RLS), Supabase Auth.

## Content gaps (not API)

| Id | Where | Note |
|---|---|---|
| <a id="content"></a>legal | Footer, sign-in, onboarding → `/legal/terms`, `/legal/privacy` | Pages don't exist. Needed for Facebook Login **Live** mode and the onboarding agreement. Version string lives in config (`legal.termsVersion`). |
| <a id="request-item"></a>request-an-item | Search results (screen 02 "Can't find what you need?" banner), empty state | Deliberately omitted from `/search` until **Phase 10** (requests). Add the banner and its link then. "Instant delivery" badges are also omitted (no such feature in scope). |
| <a id="tax"></a>tax | Quotes (`POST /api/quote`), booking review (Phase 4) | **Needs tax review before launch.** `platform_config` uses one flat 7% (`tax_rate_bps = 700`) on rental + service fee (`tax_base = rental_and_service_fee`); delivery is not taxed. This is a placeholder: real rates depend on the jurisdiction (state/county/city), whether rentals, service fees and delivery are taxable there, and marketplace-facilitator rules. Decide on per-jurisdiction rates or a tax provider (e.g. Stripe Tax) before charging real tax. |
| <a id="tax-review"></a>tax-review | Checkout (Phase 4b): each part is a separate Checkout line | **Tax review (accountant), per state we launch in.** Questions: (1) **Rental** of tangible personal property: taxable in most states (some add rental/lease surtaxes); is the platform the marketplace facilitator that collects and remits? (2) **Service fee**: taxable as part of the rental's sales price, or a non-taxable marketplace/service charge? (3) **Delivery**: taxable when the item is taxable in some states, exempt if separately stated in others (we state it separately). (4) **Installation/setup**: labour on movable items: taxable service or exempt? (`tax_includes_installation`, default off). (5) **Damage protection**: a taxable optional charge, or an insurance-like product that must not be taxed (and may need licensing, see legal-protection)? (`tax_includes_protection`, default off). (6) Is the tax line computed on the discounted rental? Today: yes. Decide whether Stripe Tax replaces the flat rate. The platform charges the renter in full (separate charges and transfers), so the platform is the seller of record for tax purposes until reviewed. |
| <a id="legal-protection"></a>legal-protection | Review page "Damage protection", Checkout line, confirmation email | **Legal review before launch.** Current wording: "Damage protection" priced at `protection_rate_bps` (10% of the rental) with a coverage cap of `protection_coverage_cents` ($150). Confirm: (1) it isn't sold as "insurance" or "guarantee" unless we hold the licences (use "protection plan"/"damage waiver" wording as advised); (2) what is covered (accidental damage? theft? normal wear excluded?), deductible, the claim process and time limit, and who pays (platform vs owner); (3) how it interacts with the refundable security hold (Phase 8); (4) required disclosures next to the toggle and in the terms; (5) whether refunds of protection follow the booking refund. Until then copy stays minimal and the price/coverage are placeholders. |

## Phase 6: owner listing wizard

| Id | Where | Note |
|---|---|---|
| <a id="auction-end-before-cutoff"></a>auction-end-before-cutoff | Wizard auction step (design 07b) | The auction end must be at least `platform_config.auction_min_end_before_cutoff_minutes` (90) before the pickup cutoff. Read the value from config; don't hardcode it. `create_auction` already rejects shorter gaps with `invalid_times`, so the wizard should block them first and explain why. Defaults: 10 min max anti-sniping + 10 min minimum offer + 34 min checkout + 15 min pickup margin = 69, enforced by a config check. |
| <a id="auction-pickup-only"></a>auction-pickup-only | Wizard auction step (design 07b/07c) | Auctions are pickup-only for now. The wizard sets auction listings to pickup-only and doesn't offer delivery for them. The pay routes already reject delivery with `pickup_only` (422), and the UI shows "Pickup only" on auction cards, the bid page and the pay dialog. Delivery for auctions comes later and will need delivery windows and an address in the winner's pay step. |

| <a id="listing-review"></a>listing-review | Admin (out of scope) | Listings valued $1,000.01–$5,000.00 go to `pending_review` on publish. No admin queue yet; until one exists, review them in the Supabase **SQL editor** (runs as a privileged session; the functions refuse client callers). List: `select id, owner_id, title, item_value_cents, updated_at from listings where status = 'pending_review' order by updated_at;`. Approve: `select approve_listing('<listing id>');` → `published` (starts its saved auction, if any; if the owner's payouts are off it becomes `paused` / `payouts_disabled` and resumes with payouts). Reject: `select reject_listing('<listing id>', 'Reason the owner will see');` → back to `draft`, reason in `listings.review_note` (owner-visible; cleared when they publish again). Both refuse anything not `pending_review` (`not_pending_review`) and are logged in `listing_review_events`. No owner email is sent yet. |
| <a id="zip-accuracy"></a>zip-accuracy | Wizard handoff step, delivery radius checks | The approximate point and delivery radius use the ZIP centroid (`zip_centroids`), so accuracy is ZIP-level: an address near a ZIP edge can be wrongly in or out of range. Add geocoding of the private address later. |

## Phase 11: performance (from Phase 3 Lighthouse, mobile perf 55 to 66)

| Id | Where | Note |
|---|---|---|
| <a id="perf"></a>perf | Homepage, listing sections, /search | ISR or server-render the first screen of the homepage sections and listing detail data so LCP no longer waits for hydration plus an API call (LCP 4.1 to 4.9 s now). Weigh against Worker CPU. |
| bundle | Shared JS chunk (4447-*.js) | Reduce it: 0.4 to 1.7 s of scripting under throttling (TBT up to 2.1 s). Split or lazy-load what pages don't need on first paint. |
| popular | Homepage Popular | Currently best-match order. After Phase 4, rank by bookings and saves (saved_listings). |

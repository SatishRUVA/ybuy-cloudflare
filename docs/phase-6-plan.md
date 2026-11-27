# Phase 6 plan: owner listing wizard + Stripe Connect

Sub-phases: **6a** schema + RPCs + Connect, **6b** wizard UI, **6c** edit/archive rules + e2e. Designs 07, 07a–07d.

## Tables and columnsgit add -A
- `platform_config` add/update: `max_photo_bytes` 3 MB, `max_discount_tiers` 3, `max_discount_bps` 5000, `max_blocked_ranges` 50, `default_delivery_radius_miles` 10, `max_delivery_radius_miles` 25, `delivery_slot_minutes` 180, `default_slot_capacity` 2, `max_slot_capacity` 10, `delivery_horizon_days` 60, `max_installation_fee_cents` 10000, `auction_min_duration_minutes` 60, `auction_max_duration_minutes` 10080. Reused: `max_delivery_fee_cents`, photo limits, `min_photo_edge_px`, `max_rental_days`, `auction_min_end_before_cutoff_minutes`.
- `listing_value_tiers`: unchanged; current exclusive bounds already give $1,000.00 publish, $1,000.01–$5,000.00 review, above refused.
- `listings` add: `pickup_only boolean` (forced true when `bidding_enabled`), `wizard_step smallint`, `paused_reason text check in ('owner','payouts_disabled')`.
- `listing_handoff` add: `delivery_days smallint[]`, `delivery_start time`, `delivery_end time`, `slot_capacity smallint`.
- New `owner_payout_accounts` (owner_id PK, `stripe_account_id` unique, `details_submitted`, `payouts_enabled`, `charges_enabled`, `requirements_due jsonb`, `updated_at`). Owner reads own row; writes service role only.
- `delivery_slots` add `generated boolean`; regeneration never removes slots with reservations.

## Server functions (security definer; caller must own the listing)
- `listing_draft_create()`; `listing_save_basics(...)` returns the tier outcome, `reject` → `value_too_high`.
- `listing_photos_commit(id, paths[])`: count, order, folder `listing-photos/<owner_id>/<listing_id>/`.
- `listing_save_pricing`, `listing_save_availability` (replaces blocked ranges), `listing_save_handoff` (approx point from `zip_centroids`, then `listing_generate_delivery_slots`: 3-hour windows from owner hours), `listing_save_bidding` (auction draft; publish calls `create_auction`).
- `listing_publish(id)` → `connect_required` unless details submitted and payouts enabled; else `published` or `pending_review`.
- `listing_edit_locks(id)`, enforced in every save RPC.
- `listing_delete_draft(id)` (drafts only; the route also removes storage objects) and `listing_archive(id)` (refuses `has_upcoming_bookings`, `auction_open`).
- `owner_payouts_changed(owner_id, enabled)` (service role): disabled → published listings become `paused`/`payouts_disabled` and an owner email is queued in `notification_emails`; restored → only those listings return to `published`.
- `create_booking`/`place_bid` already require a published listing; tests confirm paused listings reject both.
- Owner direct `update` on listing tables is limited to drafts; published edits go through RPCs only.

## Routes
- Pages: `/owner/listings/new` (creates a draft, redirects), `/owner/listings/[id]/edit?step=…`, `/owner/become`.
- API: `POST /api/owner/connect/account` (Express, idempotent), `POST /api/owner/connect/link`, `GET /owner/connect/return`, `GET /owner/connect/refresh`, `DELETE /api/owner/listings/[id]`, `POST /api/owner/listings/[id]/archive`.
- `POST /api/stripe/connect-webhook` (separate route, `STRIPE_CONNECT_WEBHOOK_SECRET`): `account.updated` upserts flags, calls `owner_payouts_changed` on change, deduped via `stripe_events`.
- `src/lib/api/owner-listings.ts`: typed service + Zod shared with route handlers. AI title only when `features.aiListingDraft`.

## Screens
Seven-step stepper; mobile one column with sticky Back / Save & continue, desktop with summary. Each continue saves to the server. Review step: section summaries with Edit links, Connect banner, tier outcome copy from config. Account menu and listing CTA → `/owner/become` or the wizard. Owner listing menu: Delete draft / Archive, with a reason when refused.

## Validation (form and SQL)
- Title 3–100, description ≤ 4000, active category, value ≥ $1 and ≤ $5,000.
- Photos per config (count, 3 MB, 320 px); JPEG/PNG/WebP in, WebP out.
- Rate > 0; quantity 1–999; tiers: min_days 2…`max_rental_days`, unique, discount rising with days, ≤ 50%.
- Blocked ranges: end ≥ start, not past, merged server-side.
- Delivery: fee ≤ max, radius ≤ 25, hours end > start and fit at least one 3-hour window, capacity 1–10; installation requires delivery, fee ≤ $100.
- Auction: pickup-only, quantity ≤ listing quantity, duration 1 h–7 days, end ≤ cutoff − 90 min (config), dates not blocked.

## Edge cases and edit locks
- Upcoming bookings lock: quantity below booked units, blocking booked dates, turning off delivery/installation or removing reserved slots, item value. Price changes reach new quotes only; holds and bookings keep their snapshot.
- Bids lock: every auction field, quantity, the auction's dates; no archive while open or offered.
- Value change on a published listing re-tiers; up-tier → `pending_review`.
- Payouts disabled: paused for new bookings/bids, existing bookings and paid offers continue; restore resumes only `payouts_disabled` pauses, not owner pauses.
- Stale save from a second tab → `stale` via `updated_at`. Non-owner `/edit` → 404. Orphan uploads removed on commit.

## Tests
1. `supabase/tests/listing-wizard.test.ts`: non-owner rejected per RPC; $1,000.00/$1,000.01/$5,000.00/$5,000.01 outcomes; discount > 50% rejected; blocked merge; fee, radius, capacity, installation caps; installation needs delivery; 3-hour slots idempotent, reserved slots kept; auction duration and cutoff gap from config; auction forces pickup-only; publish blocked without Connect; locks with bookings and with bids; quotes use new price while existing bookings keep theirs; delete draft only; archive refused with upcoming booking or open auction; direct update on published denied.
2. `supabase/tests/connect.test.ts`: payouts off pauses and queues email; on resumes only those; owner-paused stays paused; paused listing rejects booking and bid; existing booking untouched; other owners can't read the row.
3. `src/lib/api/owner-listings.test.ts`: Zod mirrors server errors.
4. `src/lib/photos/compress.test.ts`: size/edge rejects, WebP under limit.
5. `src/app/api/owner/connect/*.test.ts`: account idempotent, link, refresh, return.
6. `src/app/api/stripe/connect-webhook/route.test.ts`: bad signature 400, duplicate ignored, flag change calls RPC.
7. `src/app/api/owner/listings/[id]/route.test.ts`: delete removes photos; archive refusals.

E2E `e2e/owner-wizard.spec.ts`: become owner → Connect → wizard publishes; draft resumes; $2,000 pending copy; $6,000 refused; publish without Connect blocked; auction gap error; locks shown; delete/archive; a11y per step at 390 and 1280.

## Decisions (answered)
1. Tiers as above. 2. Defaults as listed in config. 3. ZIP centroid only (`api-gaps.md#zip-accuracy`). 4. Payout loss pauses and auto-resumes. 5. Delete drafts, archive with limits. 6. 3-hour slots from owner hours. 7. Price snapshots kept. 8. Admin review queue out of scope (`api-gaps.md#listing-review`). Connect webhook on its own route.

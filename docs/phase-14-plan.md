# Phase 14 plan: Customer-facing redesign (prototype parity)

Bring the customer site up to the Dec 2026 customer prototype. Reference UI:
`public/ybuy-customer-prototype.html` (open it in a browser; sign in with `maya.l@example.com`, code `000000`).
One sub-phase per session, each ending with `docs/phase-14x-review.md` (under 250 words).
Gap analysis done on 2026-12-11 against `main` @ `46ec391`. Staff portals (`/admin`, `/control`) are Phase 15.

## What already exists (keep, restyle only)
Search with filters panel, map (`search-map.tsx`) and hearts; wishlist; item requests (`/requests`);
public profile with per-role ratings (`/users/[id]`); booking detail, cancel dialog, handoff with
condition photos and PIN; messages inbox (one thread per booking); legal pages; points; earnings.

## Gaps this phase closes

| Sub-phase | Scope | Model |
|---|---|---|
| 14a | **Marketplace tokens.** Replace the forest-green palette in `globals.css` with the marketplace palette (table below). Light only on the customer site: drop dark tokens for `(site)`. Keep Inter. Radius 12–16px, soft shadows. Add an `accent-fill` token for any coral surface that carries white text. Staff routes keep their own theme (scope with a `data-portal` attribute on the staff layouts). Update `/dev/ui` gallery. | Sonnet |
| 14b | **Motion.** Add `motion` (Framer Motion). Patterns: `layoutId` sliding pill for the header nav, mobile tab bar and segmented tabs; page content fade + 8–12px rise with a short stagger; `AnimatePresence` for dialogs (scale on desktop, bottom sheet on phones), toasts and the help panel; card hover lift + photo zoom; press scale 0.96. Springs: snappy `{stiffness: 420, damping: 34}`, soft `{stiffness: 220, damping: 24}`. Everything off under `prefers-reduced-motion`. One `src/lib/ui/motion.ts` with the presets. | Sonnet |
| 14c | **Search and discovery.** Add **sort** (Recommended, Nearest, Lowest price, Top rated), **max price** and **distance** to the filters panel; read/write them as URL params; apply them in `/api/search` (server-side, never filter prices in the browser). List/Map toggle on phones; selected-pin preview card with "View". "Saved (n)" and "Requests" entry points on the search header. Empty state links to "Post a request". | Sonnet |
| 14d | **Profiles, report and block.** Profile shows the person's live listings and only badges that are true (Email and age verified; "ID verified" only after a passed Stripe Identity check; never "Phone and ID verified" for everyone). New tables `user_blocks` and `user_reports` with RLS. Blocking is enforced in the database: blocked pairs can't message, book or offer on requests; the blocker stops seeing the other person's listings and requests. Reports land in the Trust & Safety queue (Phase 13i reviews & reports). Account → Blocked people list with Unblock. | Opus |
| 14e | **Messenger.** Two-pane inbox on desktop (chat list + conversation), full-screen conversation on phones with the tab bar hidden. Chat list: search, avatar + active dot, last message preview ("You: …"), unread count, item tile. Conversation: booking header card, booking-state system line, day dividers, bubbles grouped by sender (time once per group), Delivered/Seen from a `read_at` column, typing indicator via Realtime presence, quick replies, auto-growing composer (Enter sends, Shift+Enter new line), photo attach to Storage, "Keep payments on YBuy" note. Phone numbers stay hidden before sending. | Opus |
| 14f | **Rental changes.** **Extend rental** (renter, active booking): server quotes extra days + service fee from config; instant-book listings extend at once, request-mode listings go to the owner (12 h to approve); Stripe charge with idempotency key; `money_ledger` rows; availability re-checked in the RPC. **Running late**: message + push to the other party with 15/30/60/60+ options; late-return fee text comes from config. **At pickup** checklist card for renters before the PIN (check item, add condition photos, then give PIN), reusing `condition-gallery`/`photo-field`. | Opus |
| 14g | **Money pages.** `/bookings/[id]/receipt`: printable receipt built from the ledger (rental, discount, service fee, waiver, delivery, extension, points, refunds, card brand + last 4, public code), `@media print` styles. Account → **Receipts** (all payments) and **Tax forms** (Stripe Connect tax info status, "Add tax info with Stripe" link via Connect, form availability; no thresholds or advice hardcoded). | Sonnet |
| 14h | **Safety center** at `/safety`: before you meet, at pickup, if something goes wrong (911 first), how protection works (payment held until pickup, waiver cap from config), report or block entry, link to Blocked people. Linked from Help and the footer. Content lives in `src/lib/help/` like the FAQ. | Sonnet |
| 14i | **Home polish.** Signed-out home: headline next to four live nearby listings with prices, three truthful trust points, a three-step "How renting works". Phone: listings first. No new data sources (reuse the `near` section). e2e for 14c–14h happy paths, refused actions for blocked users, docs (api-gaps, launch checklist), review doc. | Sonnet |

## Marketplace palette (14a)

| Token | Light | Use |
|---|---|---|
| background | `#FAF8F5` | Page (warm ivory) |
| surface | `#FFFFFF` | Cards |
| primary | `#202B3C` | Navy: main buttons, active nav, links |
| accent | `#F26A4F` | Coral: logo tile, brand moments, icons (no small text on it) |
| accent-fill | `#C94A31` | Coral surfaces with white text (List an item, badges, send) – 4.66:1 |
| secondary | `#E9A23B` | Amber highlights (not for text) |
| text / muted | `#20242D` / `#5F6773` | Body / secondary text (muted darkened from `#6F7782` for 4.5:1) |
| border | `#E9E5DF` | Hairlines |
| success / text | `#27856A` / `#1D6E53` | Fills / text on tints |
| warning / text | `#B7791F` / `#8A5A12` | Fills / text on tints |
| danger / text | `#D14343` / `#B83636` | Fills / text on tints |
| info / text | `#5268D8` / `#3F53BE` | Fills / text on tints |

The "text" variants exist because the base semantic colours measure 3.2–4.1:1 as small text on their
pale tints. Use base colours for icons, borders and fills only.

## Rules for every sub-phase
- Follow docs/ui-motion-rules.md; tick its checklist in each review doc.
- CLAUDE.md rules apply: the server decides money, availability and statuses; UI only formats; no hardcoded fees, limits or categories.
- Copy and labels follow the prototype: plain, neutral, say what happens next. Every risky action shows a "What happens" list before confirming.
- Accessibility floor: 44px touch targets on phones, visible focus, 4.5:1 text, no horizontal scroll at 375px, tables become cards on phones.
- Compliance items (terms checkbox, legal footer, data export, cookie consent, review policy, DMCA) are NOT in this phase; they're tracked in `docs/launch-checklist.md` §5a.
- Run only the tests you touch, then `pnpm q:types` and `pnpm q:lint` once.


## Remaining sessions (planned Dec 11, 2026)

Done: 14a, 14a-fix, 14b, 14c, 14d, 14e, 14f-1. One Copilot chat per row, strongest model, fresh chat each time.
Each chat: read CLAUDE.md, docs/phase-14-decisions.md and the previous review doc only; if the tree has passing uncommitted work, commit it
first; one commit at the end; never end with passing work uncommitted; write docs/phase-<id>-review.md with the
docs/ui-motion-rules.md checklist ticked.

| # | Session | Scope (only this) | Done when |
|---|---|---|---|
| 1 (done) | 14f-2a Hold the days | `booking_extensions` table + RLS; pending extensions count toward stock and return-slot capacity; RPCs request / confirm / release; expiry from config | DB tests: overlap refused, slot taken refused, confirm frees original window, release keeps it, double confirm idempotent |
| 2 (done) | 14f-2b Dialog + approval | Quote API, Extend dialog (return window preselect, price lines, What happens), request API, owner Approve/Decline + notification, $0/waived confirm | Unit tests + e2e instant $0/waived extend and owner decline |
| 3a (done) | 14f-2c-a Payments DB | docs/phase-14f-2c-spec.md "Session 3a" only | The 3a DB test list in the spec |
| 3b (done) | 14f-2c-b Payments app | docs/phase-14f-2c-spec.md "Session 3b" only | 3b tests + e2e paid extend (Stripe mock) |
| 4 (done) | 14f-3 Pickup checklist | At-pickup card before the PIN (decisions §5); chat-photo EXIF fix (A1); api-gaps booking-late (A2); Running late checks (A3) | e2e checklist → PIN; review checklist ticked |
| 5 (done) | 14g-1 Receipt | `/bookings/[id]/receipt` from money_ledger (all lines incl. extensions, waivers, refunds, card last 4, public code), print styles | Unit tests for line building incl. extension/waiver; e2e print view |
| 6 (done) | 14g-2 Account money | Account → Receipts list, Tax forms (Connect tax-info status + link; no thresholds/advice) | Unit + e2e |
| 7 (done) | 14h + home | `/safety` page (content in src/lib/help), links from Help/footer; signed-out home polish (listings first on phones, 3 truthful trust points, How renting works) | e2e safety + home at 375px |
| 8 (done) | 14i-1 Motion + UI sweep | Fix 14b conflicts with docs/ui-motion-rules.md (no stagger on re-render, nothing > 500 ms, toast stack, success check, button states); 375px sweep of all customer screens | Rules checklist ticked for every screen; types + lint |
| 9 (done) | 14i-2 Wrap-up | Missing e2e (happy paths 14c–14h, refusals for blocked users), docs/launch-checklist §6 test script, docs/api-gaps rows, Phase 14 summary + Phase 15 follow-ups | `pnpm q:types`, `pnpm q:lint`; then the owner runs `pnpm check` + `pnpm check:e2e`, pushes, opens the PR |

**Status:** Sessions 1–8, 9a and 9b are done. Session 9b completes the payment-return refresh and wrap-up
documentation; owner validation and merge steps remain in the decisions document §6.

### Notes from the 14f-2a audit (apply in sessions 2 and 3)
- Session 2: add money columns to `booking_extensions` (rental, service fee, total, charge class, idempotency key) in a
  new migration. Request-mode holds must last the owner approval window from config, not `extension_hold_minutes`
  (60 min). Owner Decline = `release_booking_extension`. Add a DB test that the functions 14f-2a patched at runtime
  (`listing_units_available`, `listing_unavailable_days`, `get_delivery_slots`, `create_booking_unchecked`,
  `respond_reschedule`, `bookings_before_write`) still contain `booking_reserved_last_day` / `delivery_slot_used`, so a
  later migration can't silently drop the extension holds.
- Session 3: the Stripe payment must finish before the hold expires: Checkout/PaymentIntent lifetime shorter than
  `expires_at`, and the renter can't start paying with less than a safe margin left. If a payment succeeds but
  `confirm_booking_extension` refuses (expired, released by the owner, booking changed), refund it automatically with an
  idempotency key and tell the renter. Owners can't release a hold while its payment is in progress.

### Notes from the 14f-2b audit (apply in session 3)
- Payout linkage: 14f-2b makes the WHOLE booking's `rental_share` transfer drop its `source_transaction`
  (charge id) once any waived extension exists. Undo that: the original rental share stays linked to the original
  charge; each extension's owner share is its own transfer (linked to the extension's charge when paid; platform
  balance only for the waived part). Payout tests must cover: no extension, waived extension, paid extension,
  paid extension refunded.
- Paid request-mode order: the owner approves first (sets `approved_at`, hold continues), then the renter pays within
  the remaining hold; the webhook confirms. No charge before approval, so a decline never needs a refund.
  `respond_booking_extension` must not call confirm for `charge` extensions; it only approves and notifies the renter
  to pay.
- Keep the patched-function regression test updated for every function session 3 patches.

### Notes from the 14f-2c-a audit (apply in session 3b, before the app work)
- `booking_owner_net_cents` now only subtracts refunds whose `payment_intent_id` equals the original booking payment.
  Before Phase 14 it subtracted every refund row on the booking (including refunds of other payments, e.g. fee
  charges or hold captures). Preserve the old behaviour exactly: subtract all refund rows `where r.extension_id is null`.
  Add a payouts test with a non-extension refund on a second payment intent to prove the rental share is unchanged.
- Refund after an extension payout was already sent: reuse the existing transfer-reversal path the rental share uses
  (reverse up to the refund's `owner_cents` from that extension's transfer). Test it.

### Restart after the Dec 12 audit (see docs/phase-14-audit.md)
- R0/R1 done: extension migrations consolidated into `20270108150300_rental_extensions.sql` (proven identical) plus
  `20270108150400_rental_payment_fixes.sql` (refund filter, extension clawback, failed-payout clawback cancel); the
  security test fix (H1). Full unit suite green.
- R2, session 3b and sessions 4–9 are done. **Every session now ends with the full unit suite
  (`pnpm q:unit`), not only touched files.**

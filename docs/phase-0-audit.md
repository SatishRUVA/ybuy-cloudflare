# YBuy — Phase 0 audit

Date: 2026-11-26 · Status: **approved** (see §8). Phase 1 delivered: see docs/phase-1-review.md.

## 0. Blocking findings (read first)

| # | Finding | Impact | Proposed fix |
|---|---|---|---|
| B1 | **No `screen.png` in any of the 47 folders.** Only `code.html`. | The "match screen.png" gate has nothing to compare against. | Render each `code.html` with Playwright at 390 px and 1280 px into `design/stitch/<folder>/reference-390.png` / `reference-1280.png` and use those as the baseline. If you have the real Stitch PNGs, drop them in and they take precedence. |
| B2 | Exports sit at the **workspace root**, not `/design/stitch/`. | Path mismatch with the brief. | Move (never delete) all 47 folders + both design-system `.md` files into `design/stitch/` and scaffold the app at the root. |
| B3 | Both design-system docs reference a `components/` sticker-sheet folder (`badge.html`, `button.html`, …). **It is not in the export.** | Fewer canonical component specs. | Derive components from screens (§3). Add the folder if you have it. |
| B4 | No existing backend, schema, `package.json` or git repo found. | Nothing to protect, but also no real endpoints. | Every data call starts as a typed stub in `src/lib/api/*` and is logged in `docs/api-gaps.md`. |
| B5 | Several screens **contradict the brief's rules** (SMS, card fields, AI, bid increment…). | Need decisions before building. | See §5. |

## 1. Folder inventory

All folders contain `code.html`; **none** contain `screen.png` (B1).

| Screen | Mobile folder | Desktop folder | Notes |
|---|---|---|---|
| 00 Sign in / join | `00._sign_in_ybuy_story` | `00._sign_in_ybuy_story_desktop` | Google / Apple / Facebook buttons + "story" panel |
| 00b Profile setup & verification | `00b._profile_setup_verification` | `…_desktop` | Uses phone + SMS code ⚠ |
| 01 Homepage | `01._homepage` | `01._homepage_desktop` | |
| 02 Search results | `02._search_results` | `02._search_results_desktop` | Filters dialog + map toggle |
| 03 Listing detail | `03._listing_detail` | `03._listing_detail_desktop` | Booking card, gallery |
| 04 Review booking — pickup | `04._review_booking_pickup` | `…_desktop` | → merged with 05 |
| 05 Review booking — delivery | `05._review_booking_delivery` | `…_desktop` | Windows, installation, protection |
| 06 Live bidding | `06._live_bidding` | `06._live_bidding_desktop` | 10 bid states shown as a state switcher |
| 07 Wizard step 1 — item & photos | `07._owner_listing_wizard` | `07a._wizard_item_photos_desktop` | **Name mismatch** (`07` vs `07a…_desktop`) |
| 07b Wizard step 2 — pricing & availability | **missing** | `07b._wizard_pricing_availability` | Desktop only (body `min-h-[1024px]`) |
| 07c Wizard step 3 — handoff & delivery | **missing** | `07c._wizard_handoff_delivery` | Desktop only |
| 07d Wizard step 4 — review & publish | **missing** | `07d._wizard_review_publish` | Desktop only |
| 08 Renter dashboard | `08._renter_dashboard` | `…_desktop` | |
| 09 Owner dashboard | `09._owner_dashboard` | `…_desktop` | |
| 10 Messaging | `10._messaging` | `10._messaging_desktop` | |
| 11 Account area | `11._account_area` | `11._account_area_desktop` | Renting/Owning switch lives here |
| 12 Handoff & PIN exchange | `12._handoff_pin_exchange` | `…_desktop` | Renter/Owner views |
| 13 Notifications | `13._notifications` | `13._notifications_desktop` | Desktop has extra preference inputs |
| 14 Banners, toasts & validation | `14._feedback_banners_validation` | `…_desktop` | **Component sheet, not a page** |
| 15 Payment, hold & receipt | `15._payment_hold_receipt` | `…_desktop` | Contains card fields ⚠ |
| 16 Damage & dispute resolution | `16._damage_dispute_resolution` | `…_desktop` | |
| 17 Request an item | `17._request_an_item` | `17._request_an_item_desktop` | 4 tabs: create / mine / compare offers / owner inbox |
| 18 Support, safety & security | `18._support_safety_security` | `…_desktop` | Only mobile screen with a bottom tab bar |
| Admin 01 Operations overview | **missing** | `admin_01._operations_overview` | Desktop only (ops theme) |
| Admin 02 User management & detail | **missing** | `admin_02._user_management_detail` | Desktop only |
| Super admin 01 Platform overview | **missing** | `super_admin_01._platform_overview` | Desktop only |
| Super admin 02 Policy, auction & fee config | **missing** | `super_admin_02._policy_auction_fee_config` | Desktop only |

Missing mobile designs (07b–d, all admin) will be built mobile-first from the token system, and I'll flag them when I show screenshots. The ops design doc already specifies a slide-over drawer for small screens.

## 2. Design-system extraction

### 2.1 What is consistent
Every consumer screen (43) ships an **identical** inline `tailwind.config`, and every ops screen (4) ships an identical ops config. Colors, radii, spacing, font families and type scale match the two `.md` design docs exactly. **No arbitrary hex values, no default Tailwind palette classes (`gray-*`, `emerald-*`…), no default type scale (`text-sm` etc.) anywhere.** The token layer itself is clean; the drift is in how it's *applied*.

Two separate systems exist, by design:

| | Consumer (YBuy) | Ops (Admin / Super Admin) |
|---|---|---|
| Primary | Forest `#0F5A43` | Cobalt `#002C55` (admin) / Indigo `#4E45D5` (super admin) |
| Canvas / card | `#FAF8F4` / `#FFFFFF` | `#F8F9FF` / `#FFFFFF` |
| Fonts | Inter only | Red Hat Text, Instrument Sans, Spline Sans Mono |
| Radii sm/md/lg/xl | 8 / 12 / 16 / 20 | 4 / 10 / 12 / 16 (DEFAULT 8) |
| Motion | 120 / 220 / 150 ms | 100 / 200 / 150 ms |

### 2.2 Inconsistencies found

| # | Issue | Evidence | Resolution |
|---|---|---|---|
| I1 | **Primary button heights vary**: 40, 44, 48, 52, 56 px on `bg-primary` buttons. Spec says 52–56 for primary. | 44 px ×79, 52 px ×21, 48 px ×23, 56 px ×12, 40 px ×10 | 3 sizes: `sm` 44, `md` 48, `lg` 52 (primary/sticky CTA). Drop 40 and 56. |
| I2 | **Sub-44 px tap targets**: `min-h-[40px]` / `min-h-10` (~180 uses), `min-h-[36px]`, `min-h-[32px]`, `h-7`. | 15 screens | All interactive elements ≥ 44 px; visually small chips get a 44 px hit area. |
| I3 | Button label size mixes `label-md` (13) and `label-lg` (15) at the same height. | 44 px buttons: 42× label-md, 37× label-lg | `sm` → label-md, `md`/`lg` → label-lg. |
| I4 | **10 arbitrary icon sizes** (14, 15, 16, 18, 20, 22, 24, 28, 32, 40 px). | ~455 uses | Icon scale `xs 16 / sm 20 / md 24 / lg 32`. |
| I5 | **Spec shadows never used.** The doc defines `0 2px 10px rgba(20,32,27,.04)` and an upward `0 -4px 20px rgba(20,32,27,.08)`, but the exports use Tailwind defaults `shadow-sm/md/lg/xs`. | 92 uses | Tokens `shadow-card`, `shadow-raised`, `shadow-sheet`. |
| I6 | `rounded` (DEFAULT 12) and `rounded-md` (12) are duplicates. | 68 / 698 uses | Keep `rounded-md`; drop the DEFAULT alias. |
| I7 | Viewport scaffolding from Stitch: `min-h-[884px]`, `min-h-[1024px]`, `data-stitch-vh`. | all screens | Remove; use `min-h-dvh`. |
| I8 | **Header differs by screen**: mobile shows a chat icon, desktop shows "+ List item"; 14/16/17/18 mobile drop the nav; 17 desktop adds a **"Requests"** nav item no other screen has; 02 puts search in the header. | header text diff | One `SiteHeader` with slots (search, contextual action). Nav = Explore · Live bids · Activity · Requests · Messages. |
| I9 | **No mobile bottom nav except on 18** (Explore · Bids · List · Activity · Account). Every other mobile screen uses a hamburger menu. No footer on any screen. | 18 only | Adopt 18's bottom nav app-wide on mobile (hidden on review/checkout/wizard where a sticky CTA bar takes the slot). Design a minimal footer (legal, help, safety), marked as **not in Stitch**. |
| I10 | **Super-admin sidebar differs between its two screens** (different items and order). | SA01 vs SA02 | One `OpsSidebar` with a union of items from config. |
| I11 | **Semantic aliasing**: `surface-container` = `secondary-container` = `success-container` = `#E3F1EA`; `outline` = `on-surface-variant` = `#5B6A62`; `success` = `primary`. | config | Keep the values, but components reference role tokens (`selected`, `success`) so they can diverge later. |
| I12 | **Contrast failures**: amber `warning #B76A1E` text is 4.12:1 on white and 3.76:1 on `warning-container`, failing AA for body text. Input/card hairline `#DCE2DD` on white is 1.32:1, below the 3:1 non-text minimum, so form fields have no perceivable boundary. | computed | Hold-callout text uses `on-warning-container #7A430D` (7.26:1) and amber only for icon/border. Inputs get a `#8A978F`-class border (≥3:1); cards keep the hairline (decorative). |
| I13 | Toggles built from `peer-checked` checkboxes; **zero `role="switch"`** anywhere. PIN inputs on 12 are unlabeled (4 inputs, 2 labels). | grep | `Switch` component (Radix, `role="switch"`); `PinInput` with a group label + per-digit `aria-label`. |
| I14 | All images hot-link `lh3.googleusercontent.com` (Stitch placeholders). | 136 `<img>` | Must not ship. Fixtures use local placeholder assets + `ImageWithFallback`. |
| I15 | Inline JS (`oninput="syncSummary()"`, `onclick`) **computes totals client-side** (17) and switches states. | 17, 06, 12, 15 | Drop entirely. States come from server data. |
| I16 | Icons are the Material Symbols web font via CDN (104 distinct glyphs, `display=block`, so it blocks text rendering). | all | Replace with `lucide-react` (tree-shaken SVG; shadcn's default). I'll keep a glyph→icon map. |

## 3. Proposal

### 3.1 Consolidated tokens

CSS variables (consumer default on `:root`; ops scoped under `[data-theme="ops"]` and `[data-theme="platform"]`), exposed to Tailwind as semantic colors. I'll use shadcn's variable names where they overlap so shadcn primitives pick them up.

```css
/* src/styles/tokens.css — consumer */
:root {
  --background: #FAF8F4;   --foreground: #14201B;
  --card: #FFFFFF;         --card-foreground: #14201B;
  --surface-low: #F3F1EC;  --surface-high: #EAE7E0;  --surface-highest: #DCE2DD;
  --primary: #0F5A43;      --primary-foreground: #FFFFFF;  --primary-strong: #003828;
  --secondary: #256A52;    --secondary-foreground: #FFFFFF;
  --selected: #E3F1EA;     --selected-foreground: #0F5A43;   /* always paired with 2px border + check */
  --muted-foreground: #5B6A62;
  --border: #DCE2DD;       /* decorative hairline */
  --input: #8A978F;        /* ≥3:1 field boundary (I12) */
  --ring: #0F5A43;
  --success: #0F5A43;      --success-container: #E3F1EA;
  --warning: #B76A1E;      --warning-container: #FDF3E7;  --warning-foreground: #7A430D;
  --destructive: #BA1A1A;  --destructive-container: #FFDAD6; --destructive-foreground: #93000A;
  --radius-sm: 8px; --radius-md: 12px; --radius-lg: 16px; --radius-xl: 20px;
  --shadow-card: 0 2px 10px rgb(20 32 27 / .04);
  --shadow-raised: 0 4px 16px rgb(20 32 27 / .08);
  --shadow-sheet: 0 -4px 20px rgb(20 32 27 / .08);
  --dur-state: 120ms; --dur-enter: 220ms; --dur-exit: 150ms;
  --ease-enter: cubic-bezier(.2,0,0,1); --ease-exit: cubic-bezier(.3,0,1,1);
}
[data-theme="ops"]      { --background:#F8F9FF; --foreground:#0B1C30; --primary:#002C55; --muted-foreground:#43474F; --border:#C3C6D0; --input:#737780; --success:#146C43; --success-container:#D1FADF; --warning:#92400E; --warning-container:#FEF3C7; --warning-foreground:#451A03; --radius-sm:4px; --radius-md:10px; --radius-lg:12px; --radius-xl:16px; --dur-state:100ms; --dur-enter:200ms; /* … */ }
[data-theme="platform"] { --primary:#4E45D5; --selected:#E3DFFF; --selected-foreground:#100069; }
```

```ts
// tailwind.config.ts (excerpt)
theme: {
  extend: {
    colors: { background:'var(--background)', foreground:'var(--foreground)', card:'var(--card)',
      primary:{ DEFAULT:'var(--primary)', foreground:'var(--primary-foreground)', strong:'var(--primary-strong)' },
      selected:{ DEFAULT:'var(--selected)', foreground:'var(--selected-foreground)' },
      warning:{ DEFAULT:'var(--warning)', container:'var(--warning-container)', foreground:'var(--warning-foreground)' },
      destructive:{ DEFAULT:'var(--destructive)', container:'var(--destructive-container)', foreground:'var(--destructive-foreground)' },
      muted:{ foreground:'var(--muted-foreground)' }, border:'var(--border)', input:'var(--input)', ring:'var(--ring)',
      surface:{ low:'var(--surface-low)', high:'var(--surface-high)', highest:'var(--surface-highest)' } },
    borderRadius: { sm:'var(--radius-sm)', md:'var(--radius-md)', lg:'var(--radius-lg)', xl:'var(--radius-xl)' },
    boxShadow: { card:'var(--shadow-card)', raised:'var(--shadow-raised)', sheet:'var(--shadow-sheet)' },
    spacing: { 'tap': '44px', 'btn-md':'48px', 'btn-lg':'52px' },   // otherwise Tailwind's 4px scale; gutters map 1:1 (4/8/12/16/24/32)
    fontFamily: { sans:['var(--font-inter)','system-ui','sans-serif'], heading:['var(--font-heading)'], mono:['var(--font-mono)'] },
    fontSize: { /* display-lg 44/50, display-sm 30/36, headline-lg 28/34, headline-md 22/28, title-lg 18/24,
                   title-md 16/22, body-lg 16/24, body-md 14/20, label-lg 15/20, label-md 13/18, label-sm 12/16,
                   price-lg 22/28 tnum, price-md 16/22 tnum — exact values from the design doc */ },
    transitionDuration: { state:'var(--dur-state)', enter:'var(--dur-enter)', exit:'var(--dur-exit)' },
  },
}
```

Fonts come through `next/font/google` (self-hosted at build, no runtime CDN). Inter loads globally. The three ops fonts load **only** in the `(ops)` route-group layout, so consumer pages never download them.

The spacing tokens `gutter-*`/`page-margin` map 1:1 onto Tailwind's default 4 px scale (`1,2,3,4,6,8`), so I'll use the defaults instead of aliases. Page margin is `px-4 lg:px-8`, container `max-w-screen-xl` (1280).

### 3.2 Component inventory

**Shell:** `SiteHeader` (session-aware, mode badge, search slot, contextual action), `MobileBottomNav`, `SiteFooter`, `StickyActionBar` (mobile CTA bar; on desktop it becomes the right rail), `PageContainer`, `ModeSwitch` (Renting ↔ Owning), `OpsShell` (sidebar 248/72 px + top bar + role indicator), `OpsSidebar`, `GovernanceBanner`.

**Primitives (shadcn-based, restyled):** `Button` (primary/secondary/outline/ghost/destructive; sm/md/lg), `IconButton` (requires `aria-label`), `Input`, `Textarea`, `Select`, `Checkbox`, `Switch` (`role="switch"`), `RadioGroup`, `Tabs`, `Dialog`/`Sheet` (focus-trapped), `Popover`, `Tooltip`, `Badge`/`StatusPill` (icon + text, never color alone), `Avatar`, `Skeleton`, `Toast` (sonner), `Banner`/`Alert` (info/success/warning/error; from 14), `FormField` (label + hint + error, RHF-wired), `Stepper` (wizard + handoff 5-step), `Progress`, `EmptyState`, `ErrorState`, `ImageWithFallback`.

**Domain:** `ListingCard` (grid + compact), `ListingGallery`, `CategoryChips`, `FilterChips` + `FiltersSheet`, `SearchBar` (location · dates), `MapPanel` (MapLibre, lazy-loaded), `DateRangePicker` (keyboard grid per WAI-ARIA date-picker pattern; unavailable days from API), `QuantitySelect`, `RadioCard` (sage tint + 2px border + check icon), `HandoffModeToggle` (pickup/delivery), `DeliveryTypeSelector`, `TimeWindowPicker` (full windows disabled with a "Full" text label), `AddOnCard` (protection, installation), `PriceSummary` (renders server `Quote` only), `HoldCallout`, `OwnerCard`/`TrustBadges`, `ReviewList`, `BidPanel`, `BidStatusBanner` (10 server states), `Countdown` (tabular-nums, `aria-live="polite"` throttled), `BidHistory`, `PhotoUploader` (limits from config), `PinInput`/`PinDisplay`, `HandoffTimeline`, `ConditionPhotoCheck`, `BookingCard` (dashboards), `EarningsSummary`, `ThreadList`/`MessageThread`/`Composer`, `NotificationItem`, `ReceiptCard`, `DisputeForm`, `RequestForm`/`OfferCompare`, `HelpTopicList`, `DataTable` + `KpiTile` (ops), `PolicyEditor` (super admin, diff + confirm with reason).

### 3.3 Route map

Route groups: `(marketing)` static, `(app)` consumer and authed, `(ops)` admin.

| Screen | Route | Auth | Render |
|---|---|---|---|
| 00 | `/sign-in` (+ `/auth/callback` route handler) | public | static |
| 00b | `/onboarding` | user | static shell + client |
| 01 | `/` | public | static, client-hydrated feeds |
| 02 | `/search?q&loc&from&to&cat…` | public | static shell + client query |
| — | `/bids` (nav "Live bids" — **no Stitch screen**, reuses search layout with an `auction=live` filter) | public | static shell + client |
| 03 | `/listings/[id]` | public | ISR shell + client availability/quote |
| 04+05 | `/book/[listingId]/review?handoff=pickup\|delivery&from&to&qty` (one page, two states) | user | client |
| 15 | `/bookings/[id]/payment` (Stripe return: processing/paid/failed/hold-failed/refunded) + `/bookings/[id]/receipt` | user | client |
| 06 | `/listings/[id]/bid` | user to bid, public to view | client + Realtime |
| 07–07d | `/owner/listings/new/[step]` with step ∈ `photos · pricing · handoff · review` (server-side draft id in query) | owner | client |
| 08 | `/activity` (renter dashboard; nav "Activity") | user | client |
| 09 | `/owner` (owner dashboard) | owner | client |
| 10 | `/messages`, `/messages/[threadId]` (two-pane on lg) | user | client + Realtime |
| 11 | `/account` (+ `/account/payouts` → Stripe Connect Express onboarding/dashboard links) | user | client |
| 12 | `/bookings/[id]/handoff` | user (party to booking) | client + Realtime |
| 13 | `/notifications` | user | client |
| 14 | No route. Its variants become `Banner`/`Toast`/`FormField` states, shown on a dev-only `/dev/ui` page that 404s in production. | — | — |
| 16 | `/bookings/[id]/dispute` | user | client |
| 17 | `/requests` (mine), `/requests/new`, `/requests/[id]` (compare offers), `/owner/requests` (owner inbox) | user / owner | client |
| 18 | `/help`, `/help/safety`, `/help/security` | public | static |
| A01 | `/admin` | role `admin` | client |
| A02 | `/admin/users`, `/admin/users/[id]` | role `admin` | client |
| SA01 | `/platform` | role `super_admin` | client |
| SA02 | `/platform/policy` | role `super_admin` | client |

The middleware protects `(app)` user routes, `/owner/**` (requires an owner profile; otherwise redirects to owner setup), `/admin/**` and `/platform/**`. Role checks also run server-side in Supabase RLS / RPC; the middleware is not the security boundary.

### 3.4 Data layer shape (for approval, not code)

`src/lib/api/{listings,search,availability,quotes,bookings,checkout,bids,owner,messages,notifications,account,config,admin}.ts`: each exports typed functions validated with Zod schemas in `src/lib/api/schemas/*`. During development they read from `src/lib/fixtures/**` (every file tagged `// TODO-REMOVE`). An ESLint `no-restricted-imports` rule blocks `@/lib/fixtures` everywhere except `src/lib/api`. `config.ts` serves categories, listing value tiers, photo limits, booking horizon and bid rules, so no component holds a business constant.

## 4. Platform capability check

### 4.1 Cloudflare Workers + OpenNext adapter

**Supported** per Cloudflare's OpenNext page: App Router, RSC, SSG, SSR, ISR, route handlers, server actions, streaming, `next/after`, middleware, image optimization (via Cloudflare Images), PPR / `"use cache"` (both experimental).

**Does not work / caveats**

| Item | Detail | Plan |
|---|---|---|
| Node.js middleware | Not supported (Next 15.2+ Node middleware). | Middleware must be Edge-compatible: `@supabase/ssr` cookie refresh + redirects only. |
| Next 16 `proxy.ts` | Next 16 renamed middleware to `proxy.ts`, which is Node-only; OpenNext doesn't recognise it yet. | Pin the newest Next minor OpenNext supports at scaffold time and keep `middleware.ts`. |
| `export const runtime = "edge"` | Not supported by OpenNext (it uses the Node runtime + `nodejs_compat`). | Never set it. |
| **CPU 10 ms per request (Free)** | The largest risk. RSC/SSR of data-heavy pages, Zod parsing large payloads, or Stripe/crypto work can exceed it (error 1102). | Static/ISR shells; data fetched client-side from Supabase (RLS) via TanStack Query; server code limited to auth callback, Stripe session creation and webhooks. |
| 100,000 requests/day (Free) | Static assets are free and unlimited, and don't count. | Keep pages static so most hits are asset hits. |
| Worker size | Cloudflare removed the 3 MiB (free) compressed cap in Sept 2026; the limit is now 64 MiB uncompressed on all plans. | No longer a blocker, but I'll still track bundle size for cold-start/CPU. |
| Subrequests 50/request (Free) | Fine for our server routes. | — |
| Image optimization | Cloudflare Images free tier: 5,000 unique transformations/month. Beyond that, new transforms return error 9422 (not billed). | Custom `next/image` loader that serves **pre-sized variants** generated at upload (see Supabase below), so the transform budget isn't needed. |
| ISR / cache | Needs an incremental cache binding (R2/KV) configured in `open-next.config.ts`. | R2 free tier for the ISR cache; use it sparingly. |
| Stripe SDK | Needs `Stripe.createFetchHttpClient()`; webhook verification must use `constructEventAsync` (WebCrypto). | Will do. |
| Windows dev | OpenNext / Wrangler has historically been unreliable on native Windows; your path is `D:\`. | Recommend running the dev toolchain in WSL 2. |
| Strategic note | Cloudflare's own page now recommends **vinext** over OpenNext for *new* Next.js apps on Workers. | Staying with OpenNext as specified unless you'd prefer to evaluate vinext. |

### 4.2 Supabase Free

| Limit | Value | Risk for YBuy |
|---|---|---|
| Database | 500 MB / project, shared CPU, ~500 MB RAM | OK for launch scale; PostGIS is available as an extension. |
| **File storage** | **1 GB** | **High.** Raw uploads at the allowed 4 × 3 MB would fill it in about 85 listings. Plan: compress and resize in the browser before upload (target about 1 MB, a third of the cap, so typical phone photos pass; ~2–4 WebP variants). The server enforces 3 MB per stored photo (`max_photo_bytes`, bucket limit); the 320 px minimum edge is checked in the browser before compression. Supabase's on-the-fly image transformations are not on Free. |
| Egress | 5 GB + 5 GB cached / month | Medium. Serve images with long cache headers through the CDN. |
| Auth MAU | 50,000 | OK. |
| Realtime | 200 concurrent connections, 2 M messages/month | Medium. Subscribe only on bid, handoff and message screens and unsubscribe on leave; notifications poll. |
| **Pausing** | Project pauses after 1 week of inactivity; no automatic backups on Free | **High for production.** Fine for build/staging, but a live marketplace with payments shouldn't run on Free. Flagging it now rather than at launch. |
| Auth email | Default SMTP is ~2/hour and sends only to org members | Must use custom SMTP → Resend. |
| Phone / SMS auth | Not used (requirement) | Matches the brief. |
| Scheduled jobs | `pg_cron` available | Auction close/extension, payment-window expiry and hold timing run in Postgres; Cloudflare Cron Triggers are a backup. |

### 4.3 Other free-tier checks

| Service | Constraint | Risk |
|---|---|---|
| **Sign in with Apple** | Requires a **paid Apple Developer Program membership ($99/yr)** to create the Services ID and key, and the client secret must be rotated every 6 months. | **Conflicts with "no paid services".** Options: (a) accept the Apple fee, (b) ship Google + Facebook and render the Apple button disabled/hidden behind a config flag. |
| Facebook Login | Free; production needs app review for anything beyond `email` / `public_profile`. | Low. |
| Resend Free | **100 emails/day**, 3,000/month, 1 domain; the cap covers auth emails *and* transactional notifications. | Medium. Bookings, handoffs, outbid alerts and receipts plus sign-ups can hit 100/day quickly. Send email only for critical events; everything else goes in-app. |
| Stripe Checkout + Connect Express | No monthly fee (per-transaction fees only). | See hold design in §5 (I). |
| Map tiles | **OpenFreeMap**: free, no key, no request limits, OSM-based, MapLibre styles; provided as-is with no SLA. | Low–medium. The tile URL comes from config so it can be swapped. |
| Geocoding / address autocomplete | **Not included in any free tile provider.** The public Nominatim policy forbids autocomplete and heavy use. | Medium. Store listing locations as approximate PostGIS points from owner input (ZIP/neighborhood centroid) and geocode server-side at low volume. Address autocomplete goes in `api-gaps.md`. |

## 5. Design-vs-brief conflicts needing your decision

| # | Screen(s) | Design shows | Brief says | My recommendation |
|---|---|---|---|---|
| A | 00b, 11, 13D, 14D, 18 | Mobile number + 6-digit **SMS** code; "SMS & push" alert toggles | No SMS / phone OTP | Replace with email verification (Supabase email OTP via Resend). Notification channels: email + in-app. |
| B | 12 | **"Masked call"** button; PIN alerts by SMS | Free stack only | Remove calling (needs paid telephony); keep in-app chat. PIN shown in-app (and by email if needed). |
| C | 15 | **Card number / expiry / CVC / ZIP fields**, "Save card" | No card fields | Replace with hosted Stripe flows only: Checkout for payment, Checkout (setup mode) or the Customer Portal for updating a card. Keep the status / receipt / refund states. |
| D | 07 | "**AI drafted** your title & description" | No paid services; nothing in the stack does this | Build manual title/description fields; keep the AI slot behind a config flag that's off by default; log it in `api-gaps.md`. |
| E | 07 | "Up to **4** photos" | 1–4 photos, 3 MB each, 320 px min | Keep the "up to 4" copy; values come from config. |
| F | 06 | Min increment **+$0.50/day**; max bid **130% of list**; starting bid **30% below list**; owner gets **1 h to select** a bidder, then the selected bidder has 1 h to pay; extensions "never past pickup cutoff" | Increment ≥ **$1/day**; "winner has 1 h to pay" | Server enforces the rules either way and the UI only displays server values. Please confirm the increment ($1 vs $0.50), whether the 130% cap / 30% floor exist, and whether the owner-selection hour is real. |
| G | 05 | "**Use YBuy points** · −$4.20" line in the price summary | Price format list doesn't include points | Omit until you confirm; if kept, it's a server-returned line item. |
| H | 03, 17 | "Max 30 days · 180-day horizon" | — | Treat as config (booking max length / horizon). Please confirm. |
| I | 03/04, 08, 12, 14D | Hold copy disagrees: "not charged today" / "authorizes at handoff" / "authorize within 24 h of your window" / "hold authorized · PIN active" | $15 hold shown separately, never in total | Card authorizations expire after ~7 days (Visa merchant-initiated ~5). So: Checkout pays the rental and saves the card (`setup_future_usage=off_session`); the server places the $15 manual-capture hold ~24 h before the window; if that fails, a hosted re-authorization session (the 14D "Authorize hold" banner). One Checkout session can't both charge and hold separately. Copy everywhere: "Refundable hold $15.00 · not charged today". |
| J | 01, 02, 03 | Hard-coded "$15 hold", "3 bids", example prices | Never hard-code | All come from config / server. |
| K | — | "Live Bids" nav item with no screen | — | `/bids` reusing the search layout (§3.3). |
| L | — | No footer in any design | Footer required | Minimal footer, flagged as non-Stitch, for your review in Phase 1. |

## 6. Remaining risks (summary)

1. **No reference PNGs** (B1). Visual QA will compare against renders of the Stitch HTML.
2. **Workers 10 ms CPU**: mitigated by a static-first, client-data architecture. Most at-risk routes: `/listings/[id]` (if SSR), `/search` (if SSR), admin tables, Stripe webhook handler (fast; verify + enqueue only).
3. **Supabase 1 GB storage and inactivity pausing**: the photo pipeline must compress; Free isn't production-safe.
4. **Apple sign-in isn't free.**
5. **Resend 100/day**, shared between auth and notifications.
6. **Geocoding/autocomplete** has no free production-grade option.
7. **Hold timing vs Stripe authorization windows** (§5 I): needs backend work outside this frontend; logged as API gaps.
8. **Missing mobile designs** for wizard steps 2–4 and all ops screens.
9. **OpenNext + Next 16** churn (`proxy.ts`). Pin versions.

## 7. Requested approvals

1. Move exports into `design/stitch/` and scaffold the app at the workspace root (B2).
2. Generate reference PNGs from `code.html` at 390/1280 (B1), unless you can supply the originals.
3. Tokens (§3.1), component inventory (§3.2), route map (§3.3).
4. Decisions A–L in §5, especially **A, B, C, D, F, I** and **Apple sign-in** (§4.3).
5. Dev in WSL 2, pnpm via Corepack (`pnpm` isn't installed on this machine; Node 22.23 is).

## 8. Approved decisions (2026-11-26)

1. Exports moved to `design/stitch/` (move only); app at repo root.
2. Reference images rendered from each `code.html` at 390/1280 → `reference-390.png`, `reference-1280.png`.
3. Tokens, component inventory and route map approved, incl. `/bids` and screen 14 as components.
4. Admin / super-admin screens are **out of scope**.
5. Single-version screens are built responsive from the version that exists. Wizard steps map to
   `/owner/listings/new/[step]` with `step ∈ photos (07 + 07a) · pricing (07b) · handoff (07c) · review (07d)`.
6. OpenNext with a pinned Next version (15.5.29) and `middleware.ts`. No vinext.
7. SMS → email everywhere (onboarding verification, alert toggles).
8. Masked-call button removed; in-app chat only.
9. No card fields. Stripe hosted Checkout saves the card for off-session use; the $15 hold is placed
   ~24 h before handoff. If 3-D Secure is required, the renter gets a confirmation link with a deadline
   before handoff.
10. AI title/description: manual fields only; AI behind a config flag, default off.
11. Photos 1–4, 3 MB each after browser compression (keep the "up to 4" copy).
12. Bidding: $1/day minimum increment; highest eligible bid wins automatically (no owner pick); winner
    has 1 hour to pay. 130% cap and 30% floor exist as config values, default **off** until confirmed.
13. "Use YBuy points" dropped.
14. Auth at launch: Google, Facebook, email. Sign in with Apple kept as a disabled config option.
15. Address: manual form; server-side geocode on submit only, to check the 10-mile delivery limit.
    No autocomplete.
16. Photos compressed in the browser before upload.
17. Development in WSL 2; pnpm via Corepack.

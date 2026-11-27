# Phase 1 review: tokens, layout shell, base components

Status: **ready for review**. Screenshots are in the chat and in `docs/screenshots/phase-1/`.

## What was built
- **Tokens** in `src/app/globals.css` (Tailwind v4 `@theme`). Tailwind's default palette, type scale,
  radii and shadows are reset, so only approved tokens exist. Audit fixes applied: spec shadows (I5),
  ≥3:1 field border (I12), amber text uses `warning-foreground` (I12), 44/48/52 px button sizes (I1/I2),
  icon sizes limited to 16/20/24/32 (I4).
- **Shell**: `SiteHeader` (session-aware: loading / signed-out / signed-in with unread counts),
  `PrimaryNav` (lg+), `MobileBottomNav` (adopted from screen 18; hidden on sticky-CTA routes),
  `SiteFooter` (**not in Stitch**, please review), `UserMenu` (Renting/Owning switch, account links,
  sign out), `ModeSwitch`, `SkipLink`, `PageContainer`.
- **Base components** (`src/components/ui`): Button, IconButton, CountBadge, StatusPill, Input,
  Textarea, FormField (error / warning / success), CheckboxField, SwitchField (`role="switch"`),
  RadioCard(Group), Tabs, Dialog (bottom sheet on mobile), DropdownMenu, Avatar, Skeleton, Spinner,
  Banner (inline + global), Toaster, Stepper, EmptyState, ErrorState, ImageWithFallback.
- **`/dev/ui` gallery** shows every component, including screen 14's banners, toasts and validation
  states (screen 14 has no route of its own, as approved). It returns 404 in production builds unless
  `ENABLE_DEV_UI=1` is set at build time.
- **Data layer skeleton**: `src/lib/api/*` typed services + Zod schemas; fixtures only in
  `src/lib/fixtures` (lint-enforced: components can't import them).

## Quality gates (all passing)
| Gate | Result |
|---|---|
| `tsc --noEmit` (strict + `noUncheckedIndexedAccess`) | clean |
| ESLint (next/core-web-vitals + TS) + Prettier | clean |
| `scripts/check-classes.mjs` (no arbitrary Tailwind values, no raw hex) | clean |
| Vitest | 14/14 |
| Playwright at 390 + 1280 (incl. axe WCAG 2.2 AA) | 22/22 |
| Lighthouse accessibility, `/` and `/dev/ui`, mobile + desktop | 100 / 100 / 100 / 100 |
| `opennextjs-cloudflare build` + local `wrangler dev` (workerd) | builds; `/` 200, `/dev/ui` 404 in prod |
| Worker bundle | 5.86 MiB raw / 1.23 MiB gzip (limit 64 MiB) |

## Deviations / decisions taken during the build. Please check.
1. **Tailwind v4.** The approved "tailwind.config + CSS variables" is implemented as v4's CSS-first
   `@theme` block (same tokens, one file, no JS config). v4 is what current shadcn/ui targets.
2. **shadcn/ui components were written by hand** in the shadcn pattern (Radix + cva + `cn`):
   the shadcn registry isn't reachable from my build environment. Running `pnpm dlx shadcn` locally
   later is compatible.
3. **Next.js 15.5.29** pinned (OpenNext 1.20 supports `>=15.5.29 <16 || >=16.4.5`). 15.x keeps
   `middleware.ts` as a first-class (non-deprecated) Edge middleware, matching decision 6.
4. **Fonts are self-hosted** (`@fontsource-variable/inter` via `next/font/local`). Material Symbols are
   replaced by `lucide-react`.
5. **Radix radio-group keyboard bug**: in radix-ui 1.8, quick arrow presses move focus without
   selecting. `RadioCardGroup` includes a small, commented workaround and an e2e test guards it.
6. **Active nav item** gets an underline in addition to the sage tint (selection not by colour alone).
   The Stitch tint alone is ~1.1:1 against the header.
7. **Location pill and search pill** in the header are deferred to Phase 3 (they're page-specific:
   homepage / search).
8. **Stitch mobile header overflows 390 px** (renders 424 px wide; see `reference-390.png` files).
   Ours fits at 390 with no horizontal scroll (tested).

## Known gaps / follow-ups
- Route protection and real sign-in land in Phase 2. Until Supabase env vars are set, the header uses
  a signed-in fixture viewer so the shell can be reviewed.
- Mobile Lighthouse performance is 83–86 (throttled); desktop 100. Revisit once real pages exist.
- Stitch reference renders show grey boxes instead of photos (Stitch's image host is unreachable from
  the build environment), which doesn't affect layout comparison.

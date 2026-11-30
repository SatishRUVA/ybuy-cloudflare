# Phase 12h — skip link keyboard-only reveal

Built: `src/components/layout/skip-link.tsx` now uses `sr-only` with
`focus-visible:not-sr-only` (no plain `focus:`). On keyboard focus it becomes a fixed pill at
top-3/left-3, z-50, px-4 py-2, rounded-full, primary/primary-foreground, text-label-md,
`shadow-raised`, with a 2px foreground outline and offset. It never takes layout space, so the
header is neither pushed nor covered except for the small floating pill while focused.

Checked focus management: `src/app/(site)/bids/page.tsx` only calls the server-side
`redirect("/search?bidding=1")` and no layout or route code focuses the link. `main` already has
`id="main"` and `tabIndex={-1}` in `src/app/(site)/layout.tsx`; the link's `href="#main"` is
unchanged.

Tests to run: `pnpm build:e2e` then `pnpm q:e2e:file e2e/shell.spec.ts` (skip link is first tab
stop and moves focus to main). Not run here; e2e build is required.

Decisions: kept the link; `focus-visible` is the only reveal trigger so mouse clicks and route
changes cannot show it. Focus ring uses the foreground token because the default ring token is
the same green as the pill's background.

Open questions: none.

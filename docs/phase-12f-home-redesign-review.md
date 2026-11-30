# Phase 12f review: homepage redesign

## What was built

The landing page now follows `YBuy homepage redesign-project/Main.dc.html` (design export, not committed).

- **Hero** (`home-hero.tsx`): deep-green card, decorative rings, location badge, "Someone on your street already owns it.", search panel, three example-search chips, and a story reel on the right.
- **Story reel** (`hero-stories.tsx`): five past-rental photos with floating handoff cards and captions. Tabs, arrow keys, auto-advance every 6s, pause button, pauses on hover and under reduced motion.
- **Category tiles** (`category-tiles.tsx`): one tile per real category from `useSearchOptions`, icon by slug, keeps `category-chips` test id and `/search?cat=` links.
- **Sections** (`home-sections.tsx`): "How renting works", owner band with the illustrative example month (same wording as the listing prototype), and four trust items.
- `home-view.tsx` composes hero, categories, the three real listing sections, then the new bands. `hero-search.tsx` restyled into a white panel inside the hero; labels, validation and the `Search` button are unchanged.
- Tokens added in `globals.css`: `hero*` colours, `display-xl`, radius `2xl`/`3xl`, `shadow-hero`/`story`/`float`, story animations. No inline styles.

## Tests to run

- `pnpm q:e2e:file e2e/home.spec.ts` (desktop) — labels, ZIP validation, category links, section names, loading/empty/error, location, axe, no overflow.
- `pnpm q:types`, `pnpm q:lint`.

## Decisions

- Section titles stay "Near you / Popular / Live bidding" (e2e contract); the design's "Ready today" wording was not adopted.
- Category tiles keep real categories, not the design's activity names.
- Design's five photos copied to `public/home/` (740 KB total).
- Example-month money is marketing copy; no price, fee or limit is read from it.

## Open questions

- Story copy uses sample neighbours; confirm wording before launch.
- Design's "Today / This weekend / Delivers to me" chips were not added.

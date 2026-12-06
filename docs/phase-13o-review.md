# Phase 13o review — category photography

## Built

- Replaced homepage category icons with eight self-hosted Unsplash WebP photos.
- Kept category names, slugs, links, and dynamic server-provided categories unchanged. Unknown categories retain an icon fallback.
- Made the cards compact with a responsive grid, legible gradients, hover zoom,
  reduced-motion handling and focus-visible styling.
- Added a homepage e2e check for loaded category photos.

## Test files

- `pnpm q:e2e:file e2e/home.spec.ts`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and open questions

- Downloaded the selected CDN variants without recompression: all eight files
  are WebP, 600x360 and below 120,000 bytes (20,276-107,894 bytes).
- `sports` uses the local `fitness.webp` filename; category slugs remain server-owned.
- Source/photographer page links are retained above every entry in
  [category-tiles.tsx](../src/components/home/category-tiles.tsx).
- Staged types/lint passed. All 12 homepage E2E cases passed across the full
  run and the isolated retry described in the sizing review.

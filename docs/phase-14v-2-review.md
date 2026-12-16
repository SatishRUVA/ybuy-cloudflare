# Phase 14v-2 review

- Hid the phone location chip, removed header points, and applied coral avatar and phone-tab
  styling. The avatar initials are enlarged and bold to meet contrast requirements.
- Signed-out home keeps the story hero, adds the three truthful trust points, then shows up to
  four real nearby listings and three numbered renting steps. Signed-in sections remain unchanged.
- Parity captures: `.logs/parity/v2/` at 375 and 1280. The app deliberately keeps its dark
  story/search hero, real navigation and footer; the prototype uses a light welcome and sign-up
  buttons. The app places four listings below the hero at both widths; the prototype places them
  beside the welcome on desktop and shows two first on phones. Mock listings have no photos;
  prototype listings use colored placeholders. Copy and actual listing data also differ.
- Validation: `pnpm build:e2e`; `e2e/home.spec.ts` and `e2e/shell.spec.ts` (92 passed, one
  avatar contrast failure fixed and its test passed on rerun); `pnpm q:unit` (1353 passed);
  `pnpm q:types` and `pnpm q:lint` passed. `pnpm lint:classes`: 82 existing findings, down
  from 83.
- UI checklist: existing animated navigation and reduced-motion behavior retained; phone target
  and overflow checks passed. The prototype coral text on its coral tint has approximately
  3.98:1 contrast for small selected-tab text; an accessible palette adjustment remains open.

# Phase 14v-1 review

- Updated desktop and phone navigation, account actions and search shortcuts; retained the location
  chip, sliding pills, account modes, real unread counts and the home story hero.
- Activity badge sums the existing server-provided renting and owning dashboard counts; these are
  dashboard booking counts, not the prototype's full attention list.
- Screenshots: `.logs/parity/v1/` (signed-in mock app and signed-in prototype, 375 and 1280).
- Remaining differences: the location chip and points balance are intentional app additions; at
  375 the location text can truncate. Phone selection uses the existing neutral pill rather than
  the prototype's coral tint. The search heading, filters, cards and grid differ and are V4 scope;
  the mock app has no listing photos. Counts and avatars differ because data is real/mock, not demo.
- Validation: `pnpm build:e2e`; `e2e/shell.spec.ts`, `e2e/home.spec.ts`, `e2e/search.spec.ts`;
  `pnpm q:unit` (1353 passed). The new shell badge test initially failed due to whitespace in its
  accessible-name locator and passed on rerun.
- `pnpm q:types` and `pnpm q:lint` could not start: PowerShell `AuthorizationManager check failed`.
  The production build's type and lint checks passed with two existing warnings.
- UI checklist: badges animate with reduced-motion support; phone controls use existing minimum
  targets; no new dependencies. Reduced-motion interaction and contrast were not separately tested.

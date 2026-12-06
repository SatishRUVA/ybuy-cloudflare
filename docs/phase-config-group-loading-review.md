# Configuration group loading review

## Built

- Configuration group selection now requests that group from the server instead
  of filtering only the initial capped result.
- The page warns that each server result is capped.

## Tests

- `pnpm q:unit:file src\components\portal\control-views.test.tsx`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and open questions

- Group options come from returned rows; groups absent from the initial result
  are not discoverable yet, and a group larger than the server limit is still
  truncated. Full server-side pagination remains needed.
- The deployed platform group includes `ai_draft_model` within the current cap.
  The approved model change was saved; an end-to-end draft retry remains.
- Isolated staged-state validation passed: four focused files / 29 tests, types
  and lint. Included config passthrough, safe-update and audited-read fixes;
  preserved applied migration filenames and contents. Full pagination remains
  outside this bounded group-loading fix.

# Manual pickup review

## Built

- Google-selected addresses fill location details without displaying separate
  apartment, city, state or ZIP inputs.
- Manual street entry asks for a ZIP and allows public location descriptions.
- The database accepts an absent city and state while still validating the ZIP.

## Tests

- `pnpm q:unit:file src\components\owner\step-handoff.test.tsx`
- `pnpm q:unit:file supabase\tests\listing-rules-v2.test.ts -t "manual pickup address"`
- `pnpm q:types`
- `pnpm q:lint`

## Decisions and open questions

- Automatic public landmark selection remains unimplemented. The user chose
  Google place IDs, owner confirmation and a roughly one-mile search area.
- The new database migration and application changes are local, not deployed.

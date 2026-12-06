# Hosted phone uniqueness review

## Built
- Moved verified-phone uniqueness to active, non-null `profiles.phone`, whose contents are protected by the Auth-confirmation mirror and profile guard.
- Removed the redundant dev Auth-table index; the public index covers real and dev test phones.
- Added a regression proving confirmation rolls back on a duplicate even when the request guard is bypassed.

## Decisions
- Hosted `postgres` can create Auth triggers but cannot create indexes on Auth-owned tables. No ownership changes or privilege escalation.
- The initial push applied migrations 1208-1210, then rolled back 1211. Both corrected migration files (1211 and 1213) were still unapplied; no applied migration was edited.
- Advisory locking retains the friendly duplicate-number refusal; the public index is the transactional backstop.

## Tests
- `supabase/tests/verified-phone-rewards.test.ts`
- Isolated staged types and lint.
- Isolated staged validation passed all 14 phone-reward database tests, types, and lint.

## Deployment
- Pending validation and retry of unapplied phone migrations.

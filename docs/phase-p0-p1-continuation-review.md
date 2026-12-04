# P0/P1 continuation review

## Built

- Restored `get_app_config.environment`, `featureFlags`, and `features.aiListingDraft` in new
  migration `20270106120000_restore_app_config_flags.sql`; made the public schema require them.
- Corrected damage-claim/dispute authorization tests and the item-value hold fixture; no hold
  behavior changed.
- Matched the staff payout retry success type to SQL (`status: failed`). UI/tests do not use
  `reason_or_code_required` or `not_failed`; restoring those remains a product/API decision.
- RPC shape gaps found: `get_quote_inputs` and `get_app_config`, both restored and schema-tested.

## Verification

- Clean local reset; `pnpm test:db`: 554 passed / 57 files.
- `listing-detail.test.ts`: 10 passed. Targeted disputes: 6 passed.
- `pnpm q:types` and `pnpm q:lint`: passed.
- `pnpm q:unit`: 1,065 passed, 1 failed, 2 worker-start errors. Portal tests pass alone on this
  branch; they are absent from main, so load-only status is unproven. Owner pause expects 409 but
  returns 422 on both branch and main; pre-existing and unchanged.

## Open

- No commits: the unit suite is not green and the portal errors are not proven load-only.
- Linked migration list was read-only; five migrations remain pending on the configured project.
- No migration push, deploy, or remote write was performed.

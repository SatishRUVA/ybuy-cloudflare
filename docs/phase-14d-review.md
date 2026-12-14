# Phase 14d review

## Built
- Report people, listings, and messages to Trust & Safety; block or unblock people from profiles, threads, and account settings.
- Database rules refuse new contact, bookings, and request replies between blocked people while preserving message history. Search hides blocked owners' listings and requests from the blocker. Block warnings list open bookings and link to Support.
- Profiles show live listings, role-specific reviews, and verified email only. No age or ID badge is shown.
- At 375px, manually checked profile, report and block dialogs, blocked thread, and blocked-people settings. Adjusted header overflow, touch targets, and the settings anchor.

## Tests
- `pnpm q:unit:file safety-actions.test.tsx account-view.test.tsx`
- `pnpm q:unit:file safety\schema.test.ts`
- `pnpm q:unit:file user-safety.test.ts`
- `pnpm build:e2e`; `pnpm q:e2e:file safety.spec.ts`; `pnpm q:e2e:file messaging.spec.ts`
- `pnpm q:types`; `pnpm q:lint`

All passed. The first production build exposed a server-only import in a client component; the existing browser-safe avatar helper fixed it.

## Decisions and open questions
- Signed-out searches retain a short public cache. Signed-in searches use `getUser` and a private, uncached response so blocks apply; this adds an auth request and forgoes shared caching. `server.ts` has no `getClaims` helper.
- No verified age or Stripe Identity result exists; add badges only when reliable sources are available.

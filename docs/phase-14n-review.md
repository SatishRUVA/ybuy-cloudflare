# Phase 14n review

## Changes and decisions
- Reused the existing shared `useHydrated()` in
  `src/lib/hooks/use-hydrated.ts`: `useSyncExternalStore` returns false during
  SSR/hydration, true afterwards. No duplicate hook.
- Audited `src/components` and `src/app` for `useViewer`, `useAuthUser`,
  `useProfile` and the actual profile hook, `useMyProfile`.
- Gated SSR-visible consumers:
  - `safety/listing-report.tsx`: null until hydrated.
  - `home/home-view.tsx`: signed-out order/copy only after hydration.
  - `safety/profile-actions.tsx`: preserve loading actions.
  - `layout/site-header.tsx`: preserve header skeleton/default navigation.
  - `layout/mobile-bottom-nav.tsx`: defer mode-specific home link.
  - `layout/mode-switch.tsx`: defer selection and cached badge counts.
  - `account/account-view.tsx`: defer profile-dependent points/save state and
    phone verification.
  - `onboarding/onboarding-view.tsx`: preserve skeleton before session/error/form.
  Paths above are relative to `src/components`.
- Left `help/help-assistant.tsx` unchanged: viewer-dependent content is inside
  the initially closed dialog; callback resume opens it in an effect.
  No additional direct consumers in `src/app`.
- Removed hydration `fixme`; regression visits `/search` before home/listing
  in the same test/worker. Added deterministic viewer-resolves-before-hydration tests.
- `booking.spec.ts:48` ("Powered by Google") fails on main too, verified on a
  clean main build per the session input: pre-existing, not Phase 14.

## Validation
Sequentially passed:
- `pnpm build:e2e`
- `pnpm q:e2e:file home.spec.ts search.spec.ts listing.spec.ts`: 107 passed.
- `pnpm q:types`, `pnpm q:lint`
- `pnpm q:unit`: 175 files, 1,352 tests passed.
- Targeted `src/components/safety/listing-report.test.tsx`: 2 passed.

UI checklist: existing actions, targets and motion preserved; loading states
reused. No dependencies. No dedicated reduced-motion retest.

Open questions: none.

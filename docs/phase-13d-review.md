# Phase 13d review

Built the staff portal shell at `/admin` and `/control` with sidebar navigation, scoped monochrome Control theme, global `staff_search` UI, keyboard navigation and masked contact results. Added shared table/detail/reason components, loading/empty/error/no-access states and a portal landing view. Server gates use `staff_me` and AAL2; Control requires `super_admin`.

Follow-up: sign-in flows are separate. `/admin/sign-in` uses `admin@demo.test`; `/control/sign-in` uses `superadmin@demo.test`. Both emails are seeded in the mock and prefilled in the UI. After TOTP, each flow checks the exact role through `staff_me` and signs out a mismatched account. A Super Admin still reaches `/admin` from the Control shell using the same AAL2 session.

Decisions: customer onboarding never applies to staff paths. Contact details stay masked until a later audited Reveal action. New `public.staff_search` uses `staff_assert`, returns JSON refusals, supports `public_code` dynamically for 13c, and grants only to authenticated/service_role. All staff browser calls use `callStaffRpc`.

Test files: `supabase/tests/staff-search.test.ts`, `src/lib/auth/routes.test.ts`, `src/lib/api/staff-auth.test.ts`, `src/components/ui/data-table.test.tsx`, `src/components/portal/detail-panel.test.tsx`, `src/components/portal/global-search.test.tsx`, `src/components/portal/staff-sign-in-form.test.tsx`. `pnpm q:types` and `pnpm q:lint` pass.

Open questions: live sign-in needs seeded staff users plus applied 13a/13b/13d migrations. Full BK/SP/DP search remains gated on 13c columns. Dashboard counts and module screens remain in 13e–13l.

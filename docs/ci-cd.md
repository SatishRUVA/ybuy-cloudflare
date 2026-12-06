# CI/CD

## What runs when

| Event | Workflow | What happens |
|---|---|---|
| Pull request into `main` | `ci.yml` | Migration rules, types, lint, unit tests, database tests on a local Supabase. Nothing deploys. |
| Merge (push) to `main` | `deploy.yml` | If `supabase/migrations/**` changed: apply to the **dev** project. If app files changed: build and deploy to Vercel production alias. Migrations always run before the app. |
| Manual (Actions -> Deploy -> Run workflow) | `deploy.yml` | Same, with "force app" / "force db" switches. |

Feature branches still get Vercel preview deployments from the Vercel Git integration.
`vercel.json` turns off Vercel's own automatic deploy for `main`, so the workflow controls the
order (database first, then app).

## Rules enforced
- Applied migrations are never edited, renamed or deleted (CI fails).
- A new migration must have a timestamp newer than the newest one on `main`.
- Migrations only ever go to `pchowdsutookdorsprec` (dev). The workflow refuses any other ref.
  Production (`xwmnfnhnnxxaarbfkqrp`) is not wired up; add a separate, approval-gated job later.
- If migrations fail, the app is not deployed.

## One-time setup (GitHub -> repo Settings)
1. **Environments -> New environment `dev`.** Optionally add yourself as a required reviewer
   to approve each deploy.
2. In environment `dev`, **secrets**:
   - `SUPABASE_ACCESS_TOKEN`: Supabase dashboard -> Account -> Access tokens -> generate.
   - `SUPABASE_DB_PASSWORD`: the dev project's database password.
   - `VERCEL_TOKEN`: Vercel -> Account settings -> Tokens -> create (scope: your team).
3. In environment `dev`, **variables** (not secret):
   - `SUPABASE_PROJECT_REF` = `pchowdsutookdorsprec`
   - `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID`: from `.vercel/project.json` (`orgId`, `projectId`).
4. **Branch protection on `main`**: require pull requests and the CI checks
   ("Migration rules", "Types, lint, unit tests", "Database tests").

Never paste these values into chat or commit them.

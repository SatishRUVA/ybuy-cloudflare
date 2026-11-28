# Phase 11b review: launch docs

## Built
- `docs/launch-checklist.md`: Supabase Pro (extensions, migrations, Vault, Auth rate limits, config), Stripe live + Connect (card-only config, two webhooks), Cloudflare (R2, secrets, WAF), Resend (paid plan, domain), legal content, an 18-step manual test script, open external reviews, after-launch checks.
- `docs/runbook.md`: parts and cron jobs, daily routine, manual approvals, money, disputes and claims, reviews and requests, account deletion, backups and a restore drill, deploying, incidents, rotating secrets.

## Decisions
1. Both documents point to `api-gaps.md` for the step lists per alert instead of copying them.
2. Sign-in rate limits are a Supabase Auth dashboard setting (listed in the checklist).
3. Storage objects are not in database backups; the runbook says to copy the buckets.

## Open questions
- Cloudflare WAF numbers and the Auth limits are suggestions; tune them to real traffic.
- No code changes in this phase.

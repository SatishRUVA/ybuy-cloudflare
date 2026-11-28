# AI listing draft and hidden rules: review

## Built
- Wizard now starts with photos. Once one is up, `POST /api/owner/listings/[id]/ai-draft` sends downscaled (w640) photos to OpenRouter and returns a title, description and suggested category. The owner edits both or presses Regenerate; labelled "AI draft - please review". Failure, timeout or rate limit shows a friendly message and manual entry.
- Server: `src/lib/ai/listing-draft.ts` (prompt, Zod validation, no prices/links/contacts), `OPENROUTER_API_KEY` (+ test-only `OPENROUTER_API_BASE`) in `env.server.ts`, `.env.example`, `docs/launch-checklist.md`.
- Migration `20261217120000_ai_listing_draft.sql`: `ai_draft_*` config (model, regenerations per listing, daily calls per user, timeout), `ai_draft_usage` log (no images), reserve/finish RPCs, old `ai_listing_draft` flag removed, `listing_touch` swaps steps 2 and 3 so progress follows the new order.
- Hidden rules: no tiers, thresholds or numeric limit hints in the wizard; only "Item value", the above-maximum message and the post-publish review message.
- Privacy placeholder and api-gaps legal note mention the AI provider.

## Tests
- `pnpm q:unit:file "src/app/api/owner/listings/[id]/ai-draft/route.test.ts"` (passes)
- `pnpm q:e2e:file e2e/owner-wizard.spec.ts` (updated, **not run**: needs `pnpm build:e2e`)
- Types and lint pass.

## Decisions
- Text typed on step 1 reaches step 2 through sessionStorage until the item step saves.
- Failed calls don't use up a regeneration; they still count toward the daily limit.

## Open questions
- Default model `google/gemini-2.5-flash` and limits (5 regenerations, 30 per day, 25 s) are guesses.
- No pgTAP-style DB test for `ai_draft_reserve` yet.

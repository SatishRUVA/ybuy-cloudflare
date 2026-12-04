# AI draft failure diagnostics review

## Built
- Added sanitized provider failure diagnostics: transport kind, upstream HTTP status, failure stage, and response JSON validity.
- Kept customer responses and provider/body/photo data unchanged.

## Test files
- `pnpm q:unit:file "src/app/api/owner/listings/[id]/ai-draft/route.test.ts"`

## Decisions
- Existing production failures could not be attributed to storage download versus OpenRouter because both were collapsed to `ai_failed`.

## Open questions
- Retry the AI draft after deployment to capture the safe failure category.

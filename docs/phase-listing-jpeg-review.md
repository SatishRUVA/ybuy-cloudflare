# Listing JPEG upload fix review

## Built
- Added a forward-only migration allowing JPEG and WebP in `listing-photos`; existing size limits and policies are unchanged.
- Both photo steps preserve storage errors and share MIME/size, network, and generic failure messages.
- AI drafting uses the downloaded Blob's MIME type instead of hardcoding WebP.

## Tests
- Passed 36 tests: `pnpm q:unit:file src/lib/images/compress.test.ts supabase/tests/listing-photos-storage.test.ts src/components/owner/step-item.test.tsx`.
- Covers Safari JPEG fallback at every width, both photo steps' error messages, JPEG headers, previews, and automatic drafting.
- PGlite checks the migrated JPEG allowlist and owner-folder RLS, not a live HTTP upload; MIME enforcement lives in the Storage API.
- Added WebP/JPEG regressions in `src/app/api/owner/listings/[id]/ai-draft/route.test.ts`; not run, respecting the three-file test scope.
- `pnpm q:types` passed. `pnpm q:lint` flagged two test-only inline type imports; corrected them and passed targeted ESLint.

## Decisions
- Keep `.webp` names for compatibility. Variant helpers, image loader, listing detail URLs, owner previews, and AI downloads construct names; none infers format from the extension.
- AI data URLs previously assumed WebP; corrected to match Storage's response Content-Type, accepting only JPEG/WebP.

## Open questions
- None. Hosted migration application and iPhone smoke testing remain deployment checks.

# Phase 14e review

## Built
- Responsive inbox and conversation, grouped messages, receipts, private photo attachments, typing presence, quick replies and blocked-thread handling.
- Recipient-only read receipts and private photo/presence authorization; the photo size limit follows platform configuration.

## Tests
- `pnpm q:unit:file supabase/tests/messaging.test.ts`
- `pnpm q:unit:file src/lib/messaging/group.test.ts`
- `pnpm build:e2e`
- `pnpm q:e2e:file e2e/messaging.spec.ts`
- `pnpm q:e2e:file e2e/safety.spec.ts`
- `pnpm q:types`; `pnpm q:lint`

## Decisions and open questions
- Opening a conversation marks received messages read; the read endpoint takes a thread ID.
- The mock does not support WebSockets. Private Realtime presence and its behavior when a participant is blocked during an existing subscription still need validation against local Supabase.

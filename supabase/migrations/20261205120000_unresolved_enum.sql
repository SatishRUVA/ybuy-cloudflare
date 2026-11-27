-- Phase 8a part 2: a missed handoff nobody reports or reschedules ends as `unresolved`.
-- A new enum value can't be used in the transaction that adds it, so it has its own migration.
alter type public.booking_status add value if not exists 'unresolved';

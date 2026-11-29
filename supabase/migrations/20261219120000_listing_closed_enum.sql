-- Phase 12a part 1: a listing whose window has ended is `closed` (owner can reopen it).
-- A new enum value can't be used in the transaction that adds it, so it has its own migration.
alter type public.listing_status add value if not exists 'closed';

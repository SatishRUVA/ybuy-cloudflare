-- =============================================================================================
-- Phase 8a: new booking states. Kept in its own migration: a new enum value can't be used in the
-- transaction that adds it, and 20261204120100_handoff.sql uses them in checks and indexes.
-- =============================================================================================
alter type public.booking_status add value if not exists 'ready';
alter type public.booking_status add value if not exists 'in_progress';
alter type public.booking_status add value if not exists 'return_due';
alter type public.booking_status add value if not exists 'overdue';
alter type public.booking_status add value if not exists 'owner_review';
alter type public.booking_status add value if not exists 'completed';
alter type public.booking_status add value if not exists 'no_show';

create type public.handoff_leg as enum ('pickup', 'return');

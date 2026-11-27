-- Phase 5b: Realtime for live bidding. Clients subscribe to UPDATEs on public.auctions
-- (RLS applies: published listings only). Bids are not published; they stay private.
-- Requires the Supabase Realtime publication, so it is skipped by the PGlite tests.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables
                      where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'auctions') then
    alter publication supabase_realtime add table public.auctions;
  end if;
end;
$$;

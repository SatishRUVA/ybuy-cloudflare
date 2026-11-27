-- =============================================================================================
-- Safe duplicate-account removal (docs/auth-setup.md#account-linking).
-- The OAuth callback may delete a freshly created duplicate user, but never one that holds data.
-- This answers "does this account own anything?" so the server can refuse to delete. Tables that
-- don't exist yet (bookings, messages, bids, payouts) are skipped until their migrations land,
-- then picked up automatically. Callable by the service role only.
-- =============================================================================================
create function public.account_has_related_data(target uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  ref record;
begin
  for ref in
    select * from (values
      ('listings', 'owner_id'),
      ('saved_listings', 'user_id'),
      ('bookings', 'renter_id'),
      ('bookings', 'owner_id'),
      ('messages', 'sender_id'),
      ('bids', 'bidder_id'),
      ('payouts', 'owner_id')
    ) as r (tbl, col)
  loop
    if exists (
      select 1 from information_schema.columns c
      where c.table_schema = 'public' and c.table_name = ref.tbl and c.column_name = ref.col
    ) then
      declare
        found boolean;
      begin
        execute format('select exists (select 1 from public.%I where %I = $1)', ref.tbl, ref.col)
          into found using target;
        if found then return true; end if;
      end;
    end if;
  end loop;
  return false;
end;
$$;

revoke execute on function public.account_has_related_data(uuid) from public, anon, authenticated;
grant execute on function public.account_has_related_data(uuid) to service_role;

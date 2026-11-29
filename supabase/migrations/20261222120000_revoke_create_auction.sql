-- create_auction is an internal helper: the only owner path is listing_save_bidding (security
-- definer), which applies the floor, cap and close-time rules before calling it. Direct calls
-- would skip those rules.
revoke execute on function public.create_auction(uuid, date, date, integer, integer, timestamptz,
  timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.create_auction(uuid, date, date, integer, integer, timestamptz,
  timestamptz, timestamptz) to service_role;

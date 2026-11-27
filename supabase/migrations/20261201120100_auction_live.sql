-- =============================================================================================
-- Phase 5b: live bidding UI support.
--
--   * Every bid touches its auction row (updated_at), so a single Realtime subscription on
--     public.auctions (id=eq.<id>) hears bids, extensions, closing and offers. Bids stay
--     private (RLS); clients refetch get_auction_state on each change.
--   * listing_auctions: the current auction per listing for the bid page and the live cards.
--   * get_auction_state: viewer.offer.rank (1 = winner, 2+ = the offer passed down to them).
-- =============================================================================================

create function public.bids_touch_auction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.auctions set updated_at = now() where id = new.auction_id;
  return new;
end;
$$;

create trigger bids_touch_auction after insert on public.bids
  for each row execute function public.bids_touch_auction();

-- One summary per listing: the open/offered auction, else the most recent one. Only listings the
-- caller can read (published, or their own). At most 60 ids per call.
create function public.listing_auctions(p_listings uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_listings is null or cardinality(p_listings) > 60 then
    raise exception 'invalid_request' using errcode = 'P0001';
  end if;
  return jsonb_build_object(
    'serverNow', now(),
    'auctions', coalesce((
      select jsonb_agg(jsonb_build_object(
               'listingId', a.listing_id, 'auctionId', a.id,
               'phase', case
                 when a.status <> 'open' then a.status::text
                 when now() < a.starts_at then 'scheduled'
                 when now() < a.ends_at then 'live'
                 else 'ended' end,
               'startingPriceCents', a.starting_price_cents,
               'highestBidCents', (select max(b.amount_cents) from public.bids b
                                    where b.auction_id = a.id and b.eligible),
               'bidCount', (select count(*) from public.bids b where b.auction_id = a.id and b.eligible),
               'startsAt', a.starts_at, 'endsAt', a.ends_at))
        from (select distinct on (x.listing_id) x.*
                from public.auctions x
                join public.listings l on l.id = x.listing_id
               where x.listing_id = any (p_listings)
                 and x.status <> 'cancelled'
                 and (l.status = 'published' or l.owner_id = (select auth.uid()))
               order by x.listing_id, (x.status in ('open', 'offered')) desc,
                        case when x.status in ('open', 'offered') then x.starts_at end asc,
                        x.created_at desc) a), '[]'::jsonb));
end;
$$;

create or replace function public.get_auction_state(target uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  a public.auctions;
  s jsonb;
  my_rank integer;
begin
  select * into a from public.auctions x where x.id = target;
  if a.id is null or not exists (select 1 from public.listings l where l.id = a.listing_id
                                  and (l.status = 'published' or l.owner_id = (select auth.uid()))) then
    return null;
  end if;
  if (a.status = 'open' and a.ends_at <= now()) or a.status = 'offered' then
    perform public.auction_advance(target);
  end if;
  s := public.auction_state_json(target);
  if jsonb_typeof(s #> '{viewer,offer}') = 'object' then
    select o.rank into my_rank from public.auction_offers o
     where o.auction_id = target and o.bidder_id = (select auth.uid())
     order by o.created_at desc limit 1;
    s := jsonb_set(s, '{viewer,offer,rank}', to_jsonb(my_rank));
  end if;
  return s;
end;
$$;

revoke execute on function public.bids_touch_auction() from public, anon, authenticated, service_role;
revoke execute on function public.listing_auctions(uuid[]) from public;
grant execute on function public.listing_auctions(uuid[]) to anon, authenticated, service_role;

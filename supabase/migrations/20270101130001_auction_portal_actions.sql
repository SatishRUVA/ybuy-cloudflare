-- The Admin auctions screen offers "Offer to next bidder" and "Flag". The earlier staff action
-- used those labels; the later admin_modules contract renamed the first to `offer_next` and
-- dropped `flag`. Keep both aliases so the portal and the original contract stay usable. No rule
-- snapshot, bid or payout decision is changed here.
create or replace function public.staff_auction_action(
  p_auction uuid, p_action text, p_reason text, p_code text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'auction_action', 'Auctions');
  actor uuid := (authz ->> 'staff')::uuid;
  a public.auctions;
  hold_id uuid;
  outcome text;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into a from public.auctions where id = p_auction for update;
  if a.id is null
     or p_action not in ('pause', 'resume', 'cancel', 'offer', 'offer_next', 'flag')
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;

  if p_action = 'pause' then
    if a.status not in ('open', 'offered') then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_live');
    end if;
    if not exists (select 1 from public.auction_staff_holds
                    where auction_id = p_auction and released_at is null) then
      insert into public.auction_staff_holds (auction_id, created_by, reason)
      values (p_auction, actor, btrim(p_reason)) returning id into hold_id;
    end if;
    outcome := 'paused';
  elsif p_action = 'resume' then
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    if not found then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_paused');
    end if;
    outcome := 'resumed';
  elsif p_action = 'cancel' then
    if a.status not in ('open', 'offered') then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_live');
    end if;
    update public.auctions
       set status = 'cancelled', closed_at = coalesce(closed_at, now())
     where id = p_auction;
    update public.auction_staff_holds
       set released_at = now(), released_by = actor
     where auction_id = p_auction and released_at is null;
    perform public.log_auction_event(p_auction, 'cancelled', actor,
      jsonb_build_object('reason', btrim(p_reason)));
    outcome := 'cancelled';
  elsif p_action in ('offer', 'offer_next') then
    if a.status <> 'open' then
      perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
        p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'not_open');
    end if;
    outcome := public.auction_offer_next(a, 1);
  else
    insert into public.listing_review_events (listing_id, action, reason, actor)
    values (a.listing_id, 'flagged', btrim(p_reason), actor::text);
    outcome := 'flagged';
  end if;

  perform public.write_admin_audit(actor, 'auction_action', 'Auctions', 'auction', p_auction::text,
    jsonb_build_object('status', a.status), jsonb_build_object('outcome', outcome), btrim(p_reason));
  return jsonb_build_object('ok', true, 'action', p_action, 'outcome', outcome);
end $$;
revoke all on function public.staff_auction_action(uuid, text, text, text) from public, anon;
grant execute on function public.staff_auction_action(uuid, text, text, text) to authenticated, service_role;

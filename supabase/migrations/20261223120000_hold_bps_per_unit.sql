-- =============================================================================================
-- Refundable hold: hold_bps of the declared item value, per unit.
--
-- Was a flat amount picked from hold_amount_tiers by item value. Now: 30% of the item's value
-- (what it would cost to replace one unit), multiplied by the units in the quote. The listing
-- detail shows the one-unit amount before dates are picked; the quote shows the total.
--
-- Config: platform_config.hold_bps (default 3000). hold_amount_cents and hold_amount_tiers stay
-- for history but nothing reads them.
-- =============================================================================================

alter table public.platform_config
  add column hold_bps integer not null default 3000 check (hold_bps between 0 and 10000);

comment on column public.platform_config.hold_bps is
  'Refundable hold per unit = this share of the declared item value. Quotes multiply by units.';
comment on column public.platform_config.hold_amount_cents is
  'Legacy flat hold. Unused: holds come from hold_bps and the declared item value.';
comment on table public.hold_amount_tiers is
  'Legacy value tiers. Unused: holds come from hold_bps and the declared item value.';

-- Per-unit hold. Same half-up rounding as every other bps amount (public.apply_bps).
create or replace function public.hold_for_item_value(p_value integer)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select public.apply_bps(coalesce(p_value, 0), c.hold_bps)::integer
    from public.platform_config c
   limit 1;
$$;

-- Listing detail: show the one-unit hold before a quote exists.
do $$
declare
  src text := pg_get_functiondef('public.get_listing_detail(uuid)'::regprocedure);
begin
  if position('cfg.hold_amount_cents' in src) > 0 then
    execute replace(src, 'cfg.hold_amount_cents',
      'public.hold_for_item_value(l.item_value_cents)');
  elsif position('hold_for_item_value' in src) = 0 then
    raise exception 'get_listing_detail: hold not patched';
  end if;
end;
$$;

-- Auction winner quote: the hold is per unit, so multiply by the auction's units.
do $$
declare
  src text := pg_get_functiondef('public.auction_booking_quote(public.auctions,integer)'::regprocedure);
  per_unit constant text :=
    'public.hold_for_item_value((select l.item_value_cents from public.listings l where l.id = a.listing_id))';
begin
  if position('* greatest(a.quantity, 1)' in src) > 0 then
    null; -- already per unit
  elsif position(per_unit in src) > 0 then
    execute replace(src, per_unit,
      '(' || per_unit || ' * greatest(a.quantity, 1))');
  else
    raise exception 'auction_booking_quote: hold not patched';
  end if;
end;
$$;

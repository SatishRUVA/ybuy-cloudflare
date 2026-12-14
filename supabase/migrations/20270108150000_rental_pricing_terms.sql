-- Existing bookings and auctions intentionally remain without a price snapshot.
alter table public.bookings add column pricing_terms jsonb;
alter table public.auctions add column extension_daily_rate_cents integer
  check (extension_daily_rate_cents > 0);

create function public.snapshot_booking_pricing_terms()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  pr public.listing_pricing;
  cfg public.platform_config;
  auction_id uuid;
  auction_rate integer;
  auction_closed_at timestamptz;
begin
  if new.pricing_terms is not null then
    raise exception 'pricing_terms_server_only' using errcode = 'P0001';
  end if;
  select * into pr from public.listing_pricing where listing_id = new.listing_id for update;
  select * into cfg from public.platform_config;
  auction_id := nullif(new.quote #>> '{auction,id}', '')::uuid;
  if auction_id is not null then
    select extension_daily_rate_cents, closed_at into auction_rate, auction_closed_at
      from public.auctions where id = auction_id and listing_id = new.listing_id for update;
    if not found then raise exception 'invalid_auction' using errcode = 'P0001'; end if;
    if auction_rate is null then
      if auction_closed_at is not null then return new; end if;
      auction_rate := pr.daily_rate_cents;
      update public.auctions set extension_daily_rate_cents = auction_rate where id = auction_id;
    end if;
    new.pricing_terms := jsonb_build_object('kind', 'auction', 'daily_rate_cents', auction_rate,
      'weekly_discount_bps', 0, 'monthly_discount_bps', 0,
      'weekly_discount_min_days', cfg.weekly_discount_min_days,
      'monthly_discount_min_days', cfg.monthly_discount_min_days);
  else
    new.pricing_terms := jsonb_build_object('kind', 'standard', 'daily_rate_cents', pr.daily_rate_cents,
      'weekly_discount_bps', pr.weekly_discount_bps, 'monthly_discount_bps', pr.monthly_discount_bps,
      'weekly_discount_min_days', cfg.weekly_discount_min_days,
      'monthly_discount_min_days', cfg.monthly_discount_min_days);
  end if;
  return new;
end $$;
revoke all on function public.snapshot_booking_pricing_terms() from public, anon, authenticated, service_role;
create trigger bookings_snapshot_pricing_terms before insert on public.bookings
  for each row execute function public.snapshot_booking_pricing_terms();

create function public.protect_booking_pricing_terms()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.pricing_terms is distinct from old.pricing_terms then
    raise exception 'booking pricing terms cannot change' using errcode = 'check_violation';
  end if;
  return new;
end $$;
create trigger bookings_protect_pricing_terms before update on public.bookings
  for each row execute function public.protect_booking_pricing_terms();

revoke all on function
  public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
    boolean, boolean, public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz),
  public.create_booking_checked(uuid, uuid, date, date, integer, text, jsonb, jsonb,
    boolean, boolean, public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz),
  public.create_booking_unchecked(uuid, uuid, date, date, integer, text, jsonb, jsonb,
    boolean, boolean, public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz)
  from public, anon, authenticated, service_role;

-- Reject a stale server quote while holding the same pricing lock used by booking creation.
create function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean, installation boolean, delivery_type public.delivery_type,
  delivery_street text, delivery_unit text, delivery_postal_code text, drop_off_slot uuid, return_slot uuid,
  pickup_window timestamptz, return_window timestamptz, p_pricing_inputs jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  pr public.listing_pricing;
begin
  select * into pr from public.listing_pricing where listing_id = target for update;
  perform 1 from public.platform_config for share;
  if pr.listing_id is null or p_pricing_inputs is distinct from jsonb_build_object(
    'dailyRateCents', pr.daily_rate_cents, 'discountTiers', public.listing_discount_tiers_json(target)) then
    perform public.raise_code('price_changed');
  end if;
  return public.create_booking(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code,
    drop_off_slot, return_slot, pickup_window, return_window);
end $$;
revoke all on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
  boolean, boolean, public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_booking(uuid, uuid, date, date, integer, text, jsonb, jsonb,
  boolean, boolean, public.delivery_type, text, text, text, uuid, uuid, timestamptz, timestamptz, jsonb)
  to service_role;

-- Computes the cumulative rental delta, less earlier extension rental charges.
create function public.extension_rental_cents(b public.bookings, original_end date, new_end date, previously_charged integer)
returns integer language plpgsql stable security definer set search_path = '' as $$
declare
  original_days integer := greatest(original_end - b.start_date, 1);
  extended_days integer := greatest(new_end - b.start_date, 1);
  terms jsonb := b.pricing_terms;
  gross bigint;
  discount_bps integer;
  cumulative bigint;
begin
  if original_end < b.start_date or new_end <= original_end or previously_charged < 0 then
    perform public.raise_code('invalid_dates');
  end if;
  if terms is null then
    if b.quote ? 'auction' then perform public.raise_code('extension_needs_support'); end if;
    cumulative := round((b.rental_cents - b.discount_cents)::numeric *
      (extended_days - original_days) / original_days);
  elsif terms ->> 'kind' = 'auction' then
    cumulative := (terms ->> 'daily_rate_cents')::bigint * b.quantity * (extended_days - original_days);
  elsif terms ->> 'kind' = 'standard' then
    gross := (terms ->> 'daily_rate_cents')::bigint * b.quantity * extended_days;
    discount_bps := case
      when extended_days >= (terms ->> 'monthly_discount_min_days')::integer then (terms ->> 'monthly_discount_bps')::integer
      when extended_days >= (terms ->> 'weekly_discount_min_days')::integer then (terms ->> 'weekly_discount_bps')::integer
      else 0 end;
    cumulative := greatest(0, gross - public.apply_bps(gross, discount_bps) - (b.rental_cents - b.discount_cents));
  else
    perform public.raise_code('extension_needs_support');
  end if;
  return greatest(0, cumulative - previously_charged)::integer;
end $$;
revoke all on function public.extension_rental_cents(public.bookings, date, date, integer)
  from public, anon, authenticated, service_role;

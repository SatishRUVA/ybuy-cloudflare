alter table public.platform_config
  add column stripe_min_charge_cents integer not null default 50
    check (stripe_min_charge_cents > 0);

create function public.extension_charge_amounts(p_rental_cents integer, p_service_fee_cents integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  total bigint;
  minimum integer;
begin
  if p_rental_cents is null or p_service_fee_cents is null
     or p_rental_cents < 0 or p_service_fee_cents < 0 then
    perform public.raise_code('invalid_request');
  end if;
  total := p_rental_cents::bigint + p_service_fee_cents;
  if total > 2147483647 then perform public.raise_code('invalid_request'); end if;
  select stripe_min_charge_cents into strict minimum from public.platform_config;
  return jsonb_build_object(
    'rentalCents', p_rental_cents,
    'serviceFeeCents', p_service_fee_cents,
    'chargeCents', case when total < minimum then 0 else total end,
    'waivedCents', case when total > 0 and total < minimum then total else 0 end,
    'ownerShareCents', p_rental_cents);
end $$;
revoke all on function public.extension_charge_amounts(integer, integer)
  from public, anon, authenticated, service_role;

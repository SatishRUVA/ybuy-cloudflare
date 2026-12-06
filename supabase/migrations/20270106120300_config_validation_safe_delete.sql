create or replace function public.config_validate(p_changes jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  base jsonb;
  merged jsonb;
  k text;
  max_review_value integer;
begin
  lock table public.config_validation in exclusive mode;
  if p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    return jsonb_build_object('ok', false, 'code', 'validation_failed', 'message', 'No config keys supplied.');
  end if;
  select to_jsonb(c) into base from public.platform_config c limit 1;

  for k in select jsonb_object_keys(p_changes) as key loop
    if k in ('id', 'updated_at') or not exists (
      select 1 from information_schema.columns
       where table_schema = 'public' and table_name = 'platform_config' and column_name = k) then
      return jsonb_build_object('ok', false, 'code', 'validation_failed',
                                'message', format('Unknown config key: %s', k));
    end if;
  end loop;
  merged := base || p_changes;

  if (merged ->> 'bid_floor_bps')::integer >= (merged ->> 'bid_cap_bps')::integer
     or (merged ->> 'auction_floor_bps')::integer >= (merged ->> 'auction_cap_bps')::integer then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'The bid floor must be below Book now.');
  end if;
  select max(t.max_value_cents) into max_review_value
    from public.listing_value_tiers t where t.outcome = 'review' and t.max_value_cents is not null;
  if max_review_value is not null
     and (merged ->> 'new_owner_review_value_cents')::integer >= max_review_value then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'The review value must be below the maximum item value.');
  end if;
  if (merged ->> 'service_fee_min_cents')::integer > (merged ->> 'service_fee_max_cents')::integer
     or (merged ->> 'default_admin_refund_limit_cents')::integer
        > (merged ->> 'default_admin_refund_daily_limit_cents')::integer then
    return jsonb_build_object('ok', false, 'code', 'validation_failed',
                              'message', 'A minimum cannot exceed its maximum.');
  end if;

  begin
    delete from public.config_validation where id is not null;
    insert into public.config_validation
      select (jsonb_populate_record(null::public.config_validation, merged)).*;
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'validation_failed', 'message', sqlerrm);
  end;
  return jsonb_build_object('ok', true, 'before', base, 'after', merged);
end $$;

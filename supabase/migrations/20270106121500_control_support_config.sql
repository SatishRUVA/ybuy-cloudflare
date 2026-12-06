create or replace function public.config_group(p_key text)
returns text language sql immutable set search_path = '' as $$
  select case
    when p_key like 'support\_%' escape '\' or p_key like 'callback\_%' escape '\' then 'support'
    when p_key like 'reward%' or p_key like '%points%' then 'rewards'
    when p_key like 'staff%' or p_key like '%refund_limit%' or p_key like 'default_admin_refund%' then 'staff'
    when p_key like '%tax%' then 'tax'
    when p_key like '%delivery%' then 'delivery'
    when p_key like '%bid%' or p_key like '%auction%' then 'bidding'
    when p_key like '%protection%' or p_key like '%damage%' or p_key like '%insurance%' then 'protection'
    when p_key like '%fee%' or p_key like '%commission%' then 'fees'
    when p_key like '%photo%' or p_key like '%listing%' or p_key like '%review%'
      or p_key like '%window%' or p_key like '%value%' then 'listings'
    else 'platform'
  end;
$$;

drop function public.staff_config_rows(text);
create function public.staff_config_rows(p_group text, p_search text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'config_rows_viewed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  wanted text := nullif(btrim(coalesce(p_group, '')), '');
  search text := nullif(btrim(coalesce(p_search, '')), '');
  col record;
  value jsonb;
  v_by uuid;
  v_at timestamptz;
  v_version integer;
  items jsonb := '[]'::jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin' then
    perform public.write_admin_audit(actor, 'config_rows_viewed', 'Configuration',
      p_reason => p_group, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;
  for col in
    select c.column_name from information_schema.columns c
    where c.table_schema = 'public' and c.table_name = 'platform_config'
      and c.column_name not in ('id', 'updated_at')
    order by c.ordinal_position
  loop
    continue when wanted is not null and lower(public.config_group(col.column_name)) <> lower(wanted);
    execute format('select to_jsonb(c) -> %L from public.platform_config c limit 1', col.column_name)
      into value;
    continue when search is not null and
      strpos(lower(col.column_name || ' ' || public.config_group(col.column_name) || ' ' || coalesce(value #>> '{}', value::text, '')), lower(search)) = 0;
    select v.created_by, v.created_at,
      (select count(*)::integer from public.config_versions x
       where x.key = col.column_name and x.status in ('active', 'superseded'))
      into v_by, v_at, v_version
      from public.config_versions v where v.key = col.column_name
      order by case when v.status = 'active' then 0 when v.status = 'scheduled' then 1 else 2 end,
        v.created_at desc limit 1;
    items := items || jsonb_build_array(jsonb_build_object(
      'key', col.column_name, 'value', value, 'version', coalesce(v_version, 0),
      'changedBy', v_by, 'changedAt', v_at, 'group', public.config_group(col.column_name)));
  end loop;
  perform public.write_admin_audit(actor, 'config_rows_viewed', 'Configuration',
    btrim(coalesce(p_group, 'all')));
  return jsonb_build_object('ok', true, 'items', items);
end $$;
revoke all on function public.staff_config_rows(text, text) from public, anon, authenticated;
grant execute on function public.staff_config_rows(text, text) to authenticated, service_role;

create function public.staff_save_support_config(p_changes jsonb, p_reason text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'support_config_changed', 'Configuration');
  actor uuid := (authz ->> 'staff')::uuid;
  checked jsonb;
  result jsonb;
  entry record;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if (authz ->> 'role') <> 'super_admin'
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or p_changes is null or jsonb_typeof(p_changes) <> 'object' or p_changes = '{}'::jsonb then
    perform public.write_admin_audit(actor, 'support_config_changed', 'Configuration',
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  if exists (select 1 from jsonb_object_keys(p_changes) k
       where k not in ('support_phone', 'support_timezone', 'support_hours', 'support_holidays',
         'callback_enabled', 'callback_slots_per_window', 'callback_window_minutes', 'callback_business_days')) then
    perform public.write_admin_audit(actor, 'support_config_changed', 'Configuration',
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  checked := public.config_validate(p_changes);
  if not (checked ->> 'ok')::boolean then
    perform public.write_admin_audit(actor, 'support_config_changed', 'Configuration',
      p_reason => p_reason, p_result => 'refused');
    return checked;
  end if;
  for entry in select key, value from jsonb_each(p_changes) loop
    result := public.config_change(entry.key, entry.value, btrim(p_reason), null, actor, 'config_changed');
    if not (result ->> 'ok')::boolean then
      raise exception 'Support config change failed: %', result;
    end if;
  end loop;
  return jsonb_build_object('ok', true);
end $$;
revoke all on function public.staff_save_support_config(jsonb, text) from public, anon, authenticated;
grant execute on function public.staff_save_support_config(jsonb, text) to authenticated, service_role;

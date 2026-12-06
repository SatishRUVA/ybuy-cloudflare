-- Only the allowlisted dev database receives this Vault marker during deployment.
create function public.canonical_verified_phone(p_phone text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare phone text;
begin
  phone := public.canonical_us_phone(p_phone);
  if phone is not null then return phone; end if;
  if p_phone ~ '^\+?1555555010[0-2]$' and exists (
    select 1 from vault.decrypted_secrets
    where name = 'sms_test_otp_project_ref' and decrypted_secret = 'pchowdsutookdorsprec'
  ) then
    return '+' || regexp_replace(p_phone, '^\+', '');
  end if;
  return null;
end $$;
revoke all on function public.canonical_verified_phone(text) from public, anon, authenticated, service_role;

create unique index auth_one_verified_dev_test_phone
  on auth.users(regexp_replace(phone, '^\+', ''))
  where phone_confirmed_at is not null and phone ~ '^\+?1555555010[0-2]$';

do $$
declare signature text; src text; updated text;
begin
  foreach signature in array array[
    'public.guard_verified_phone()', 'public.sync_verified_phone()', 'public.guard_profile_phone()'
  ] loop
    src := pg_get_functiondef(signature::regprocedure);
    updated := replace(src, 'public.canonical_us_phone(', 'public.canonical_verified_phone(');
    if src = updated then raise exception '%: verified phone patch not applied', signature; end if;
    execute updated;
  end loop;

  -- Signup eligibility deliberately keeps canonical_us_phone: fictional test phones
  -- never claim a lifetime phone hash or earn credit, even if rewards are enabled.
  src := pg_get_functiondef('public.grant_verified_signup(uuid)'::regprocedure);
  updated := replace(src, 'if phone is null then return; end if;',
    'if phone is null or phone ~ ''^\+155555501[0-9]{2}$'' then return; end if;');
  if src = updated then raise exception 'grant_verified_signup: test phone exclusion not applied'; end if;
  execute updated;
end $$;

create or replace function public.canonical_verified_phone(p_phone text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare phone text;
begin
  phone := public.canonical_us_phone(p_phone);
  if phone is not null then return phone; end if;
  if p_phone ~ '^\+?155555501[0-9]{2}$' and exists (
    select 1 from vault.decrypted_secrets
    where name = 'sms_test_otp_project_ref' and decrypted_secret = 'pchowdsutookdorsprec'
  ) then
    return '+' || regexp_replace(p_phone, '^\+', '');
  end if;
  return null;
end $$;

create or replace function public.grant_verified_signup(p_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  phone text; secret text; hashed bytea; claim public.reward_phone_claims;
  award integer; balance integer;
begin
  select public.canonical_verified_phone(u.phone) into phone from auth.users u
    join public.profiles p on p.id = u.id
    where u.id = p_user and u.phone_confirmed_at is not null
      and u.email_confirmed_at is not null and nullif(u.email, '') is not null
      and p.deleted_at is null;
  if phone is null then return; end if;
  select s.decrypted_secret into secret from vault.decrypted_secrets s where s.name = 'reward_phone_hmac_key';
  if secret is null or length(secret) < 32 then raise exception 'reward_phone_hmac_key is missing or too short'; end if;
  hashed := extensions.hmac(phone, secret, 'sha256');
  insert into public.reward_phone_claims(phone_hash, user_id) values (hashed, p_user)
    on conflict do nothing;
  select * into claim from public.reward_phone_claims
    where phone_hash = hashed and user_id = p_user for update;
  if claim.user_id is null or claim.granted_at is not null then return; end if;
  if not public.flag_enabled('rewards_enabled', p_user) then return; end if;
  select reward_signup_points into award from public.platform_config limit 1;
  insert into public.reward_balances(user_id) values(p_user) on conflict do nothing;
  update public.reward_balances set points = points + award, lifetime_points = lifetime_points + award,
    last_activity = now(), updated_at = now() where user_id = p_user returning points into balance;
  insert into public.reward_ledger(user_id, kind, points, balance_after, cost_cents, reason)
    values(p_user, 'signup', award, balance, public.reward_cost_cents(award), 'signup_verified');
  update public.reward_phone_claims set granted_at = now() where user_id = p_user;
end $$;

do $$
declare me uuid;
begin
  for me in select id from auth.users where phone_confirmed_at is not null loop
    perform public.grant_verified_signup(me);
  end loop;
end $$;

create function public.my_signup_reward_status()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid(); u auth.users; award public.reward_ledger;
  phone text; secret text; claim public.reward_phone_claims;
  outcome text := 'unverified'; balance integer; grant_json jsonb;
begin
  if me is null then raise exception 'Sign in to view signup rewards'; end if;
  select a.* into u from auth.users a join public.profiles p on p.id = a.id
    where a.id = me and p.deleted_at is null;
  if not found then raise exception 'Active account required'; end if;
  select coalesce(b.points, 0) into balance from public.reward_balances b where b.user_id = me;
  select * into award from public.reward_ledger
    where user_id = me and kind = 'signup' and reason = 'signup_verified';
  if award.id is not null then
    if award.cost_cents is null then raise exception 'Signup reward ledger credit is missing'; end if;
    grant_json := jsonb_build_object('id', award.id, 'points', award.points, 'creditCents', award.cost_cents);
  end if;
  phone := public.canonical_verified_phone(u.phone);
  if u.phone_confirmed_at is not null and phone is not null then
    outcome := 'pending';
    if not public.flag_enabled('rewards_enabled', me) then
      outcome := 'rewards_off';
    elsif u.email_confirmed_at is not null and nullif(u.email, '') is not null then
      select decrypted_secret into secret from vault.decrypted_secrets where name = 'reward_phone_hmac_key';
      if secret is null or length(secret) < 32 then raise exception 'reward_phone_hmac_key is missing or too short'; end if;
      select * into claim from public.reward_phone_claims
        where phone_hash = extensions.hmac(phone, secret, 'sha256');
      if claim.user_id = me and claim.granted_at is not null and award.id is not null then
        outcome := 'granted';
      elsif claim.user_id <> me then
        outcome := case when exists(select 1 from public.profiles where id = claim.user_id and deleted_at is null)
          then 'ineligible' else 'already_claimed' end;
      elsif award.id is not null then
        outcome := 'already_granted';
      end if;
    end if;
  end if;
  return jsonb_build_object('userId', me, 'status', outcome, 'grant', grant_json,
    'balancePoints', coalesce(balance, 0));
end $$;
revoke all on function public.my_signup_reward_status() from public, anon, service_role;
grant execute on function public.my_signup_reward_status() to authenticated;

-- Final fixes: account deletion anonymizes the auth user itself (no ban, so the same person can sign up
-- again as a new user), and signed-out visitors can send support messages (rate limited from config).

alter table public.platform_config
  add column support_public_rate_limit_per_hour integer not null default 3
    check (support_public_rate_limit_per_hour between 1 and 100),
  add column support_public_global_per_hour integer not null default 60
    check (support_public_global_per_hour between 1 and 10000);
comment on column public.platform_config.support_public_rate_limit_per_hour is
  'Signed-out support messages allowed per sender (hashed IP and email) per hour.';

alter table public.support_requests
  alter column user_id drop not null,
  add column source_hash text,
  add constraint support_requests_sender check (user_id is not null or reply_email is not null);
create index support_requests_source_idx on public.support_requests (source_hash, created_at desc)
  where source_hash is not null;

create function public.get_support_email()
returns text language sql stable security definer set search_path = '' as $$
  select c.support_email from public.platform_config c limit 1;
$$;
revoke execute on function public.get_support_email() from public;
grant execute on function public.get_support_email() to anon, authenticated, service_role;

create function public.submit_public_support_request(p_topic text, p_message text, p_email text, p_source text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config; r public.support_requests; mail text := lower(btrim(coalesce(p_email, '')));
begin
  select * into cfg from public.platform_config limit 1;
  if char_length(btrim(coalesce(p_topic, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_message, ''))) not between 1 and cfg.support_message_max_chars
     or mail !~ '^[^@\s]+@[^@\s]+$' or char_length(mail) > 254
     or char_length(coalesce(p_source, '')) not between 8 and 128 then
    perform public.raise_code('invalid_request', jsonb_build_object('max', cfg.support_message_max_chars));
  end if;
  if (select count(*) from public.support_requests s where s.user_id is null
       and (s.source_hash = p_source or s.reply_email = mail)
       and s.created_at > now() - interval '1 hour') >= cfg.support_public_rate_limit_per_hour
     or (select count(*) from public.support_requests s where s.user_id is null
       and s.created_at > now() - interval '1 hour') >= cfg.support_public_global_per_hour then
    perform public.raise_code('rate_limited');
  end if;
  insert into public.support_requests (user_id, kind, topic, message, reply_email, source_hash)
  values (null, 'contact', btrim(p_topic), btrim(p_message), mail, p_source) returning * into r;
  return jsonb_build_object('id', r.id);
end;
$$;
revoke execute on function public.submit_public_support_request(text, text, text, text) from public;
grant execute on function public.submit_public_support_request(text, text, text, text) to anon, authenticated;

-- Account deletion: profile anonymized, personal data removed from the auth user, sign-in methods and
-- sessions dropped. Bookings, ledger and claims stay under the same (now anonymous) id. The auth row is
-- not banned: bans are only for fraud/abuse removals, so the person can register again as a new user.
create or replace function public.delete_my_account()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); blockers jsonb;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  if exists (select 1 from public.profiles p where p.id = me and p.deleted_at is not null) then
    perform public.raise_code('account_deleted');
  end if;
  blockers := public.account_deletion_blockers(me);
  if exists (select 1 from jsonb_each_text(blockers) as e(k, v) where v::int > 0) then
    perform public.raise_code('deletion_blocked', blockers);
  end if;
  update public.listings set status = 'archived' where owner_id = me and status <> 'archived';
  delete from public.saved_listings where user_id = me;
  delete from public.notification_preferences where user_id = me;
  delete from public.notifications where user_id = me;
  delete from public.item_requests where requester_id = me;
  delete from public.item_request_replies where owner_id = me;
  update public.support_requests set reply_email = null where user_id = me;
  update public.profiles set first_name = 'Deleted', last_name = null, avatar_path = null, city = null,
         postal_code = null, intended_use = null, active_mode = 'renting', deleted_at = now()
   where id = me;
  update auth.users set email = 'deleted-' || me || '@deleted.invalid', phone = null, encrypted_password = null,
         raw_user_meta_data = '{}'::jsonb, raw_app_meta_data = '{}'::jsonb, updated_at = now()
   where id = me;
  if to_regclass('auth.identities') is not null then execute 'delete from auth.identities where user_id = $1' using me; end if;
  if to_regclass('auth.sessions') is not null then execute 'delete from auth.sessions where user_id = $1' using me; end if;
  if to_regclass('auth.refresh_tokens') is not null then
    execute 'delete from auth.refresh_tokens where user_id = $1::text' using me;
  end if;
  return jsonb_build_object('ok', true);
end;
$$;

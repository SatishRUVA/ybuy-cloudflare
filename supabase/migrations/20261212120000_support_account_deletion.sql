-- =============================================================================================
-- Phase 10b: support requests (contact form, "Report a problem") and account deletion.
-- Support requests are saved here and emailed to platform_config.support_email by the cron.
-- Deleting an account is blocked while money or a rental is still open; otherwise the profile is
-- anonymized and personal extras are removed, while bookings, ledger and claims stay untouched.
-- =============================================================================================

alter table public.platform_config
  add column support_email text check (support_email is null or support_email ~ '^[^@\s]+@[^@\s]+$'),
  add column support_rate_limit_per_hour integer not null default 5 check (support_rate_limit_per_hour between 1 and 100),
  add column support_message_max_chars integer not null default 3000 check (support_message_max_chars between 100 and 10000),
  add column support_email_batch integer not null default 10 check (support_email_batch between 1 and 100);
comment on column public.platform_config.support_email is
  'Where support requests are emailed. Null = saved only (read them in the SQL editor).';

create table public.support_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete restrict,
  kind text not null check (kind in ('contact', 'problem')),
  topic text not null check (char_length(btrim(topic)) between 1 and 120),
  message text not null check (char_length(btrim(message)) between 1 and 10000),
  booking_id uuid references public.bookings (id) on delete set null,
  reply_email text,
  status text not null default 'open' check (status in ('open', 'closed')),
  emailed_at timestamptz,
  email_attempts integer not null default 0,
  created_at timestamptz not null default now()
);
create index support_requests_user_idx on public.support_requests (user_id, created_at desc);
create index support_requests_unsent_idx on public.support_requests (created_at) where emailed_at is null;

alter table public.support_requests enable row level security;
revoke all on public.support_requests from anon, authenticated;
create policy "support_requests: read own" on public.support_requests for select to authenticated
  using (user_id = (select auth.uid()));
grant select on public.support_requests to authenticated;

create function public.submit_support_request(
  p_kind text, p_topic text, p_message text, p_booking uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config; b public.bookings; r public.support_requests;
  mail text;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  select * into cfg from public.platform_config;
  if p_kind not in ('contact', 'problem')
     or char_length(btrim(coalesce(p_topic, ''))) not between 1 and 120
     or char_length(btrim(coalesce(p_message, ''))) not between 1 and cfg.support_message_max_chars then
    perform public.raise_code('invalid_request', jsonb_build_object('max', cfg.support_message_max_chars));
  end if;
  if p_booking is not null then
    select * into b from public.bookings where id = p_booking;
    if b.id is null or me not in (b.renter_id, b.owner_id) then perform public.raise_code('booking_not_found'); end if;
  end if;
  if (select count(*) from public.support_requests s where s.user_id = me
       and s.created_at > now() - interval '1 hour') >= cfg.support_rate_limit_per_hour then
    perform public.raise_code('rate_limited');
  end if;
  select u.email into mail from auth.users u where u.id = me;
  insert into public.support_requests (user_id, kind, topic, message, booking_id, reply_email)
  values (me, p_kind, btrim(p_topic), btrim(p_message), p_booking, mail) returning * into r;
  return jsonb_build_object('id', r.id);
end;
$$;

-- Cron: hand out unsent support requests (service role only), release on failure (5 tries).
create function public.claim_support_emails()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config; res jsonb;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  if cfg.support_email is null then return '[]'::jsonb; end if;
  with picked as (
    select s.id from public.support_requests s
     where s.emailed_at is null and s.email_attempts < 5
     order by s.created_at limit cfg.support_email_batch for update skip locked
  ), upd as (
    update public.support_requests s set emailed_at = now(), email_attempts = s.email_attempts + 1
      from picked where s.id = picked.id returning s.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'topic', u.topic, 'message', u.message,
      'bookingId', u.booking_id, 'replyEmail', u.reply_email, 'createdAt', u.created_at, 'to', cfg.support_email)
      order by u.created_at), '[]'::jsonb)
    into res from upd u;
  return res;
end;
$$;

create function public.mark_support_email(p_id uuid, p_sent boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if not p_sent then update public.support_requests set emailed_at = null where id = p_id; end if;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Account deletion
-- ---------------------------------------------------------------------------------------------
alter table public.profiles add column deleted_at timestamptz;

create function public.account_deletion_blockers(p_user uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'rentals', (select count(*) from public.bookings b
                 where (b.renter_id = p_user or b.owner_id = p_user)
                   and b.status in ('pending_payment', 'confirmed', 'ready', 'in_progress', 'return_due',
                                    'overdue', 'owner_review', 'unresolved')),
    'auctions', (select count(*) from public.auctions a
                  where a.status in ('open', 'offered')
                    and (a.owner_id = p_user
                         or exists (select 1 from public.bids x where x.auction_id = a.id and x.bidder_id = p_user))),
    'payouts', (select count(*) from public.owner_transfers t
                 where t.owner_id = p_user
                   and t.status in ('accruing', 'scheduled', 'pending', 'failed', 'paused'))
             + (select count(*) from public.owner_deductions d where d.owner_id = p_user and d.status = 'open'),
    'claims', (select count(*) from public.damage_claims c
                where (c.owner_id = p_user or c.renter_id = p_user)
                  and c.status in ('open', 'disputed', 'manual_review')),
    'balances', (select count(*) from public.renter_balances r where r.renter_id = p_user and r.status = 'open')
              + (select count(*) from public.booking_charges c join public.bookings b on b.id = c.booking_id
                  where b.renter_id = p_user and c.status in ('pending', 'requires_action', 'failed')));
$$;

create function public.my_deletion_blockers()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid()); res jsonb;
begin
  if me is null then perform public.raise_code('unauthorized'); end if;
  res := public.account_deletion_blockers(me);
  return jsonb_build_object('blockers', res,
    'canDelete', (select bool_and(v::int = 0) from jsonb_each_text(res) as e(k, v)));
end;
$$;

-- Anonymizes the caller. The route then bans and renames the auth user (service role).
create function public.delete_my_account()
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
  update public.profiles set first_name = 'Deleted', last_name = null, avatar_path = null, city = null,
         postal_code = null, intended_use = null, active_mode = 'renting', deleted_at = now()
   where id = me;
  return jsonb_build_object('ok', true);
end;
$$;

-- Deleted members have no public profile.
create or replace function public.public_profile(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', p.id, 'firstName', p.first_name, 'lastInitial', left(p.last_name, 1),
    'avatarPath', p.avatar_path, 'city', p.city, 'memberSince', p.created_at,
    'owner', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                from public.rating_stats s where s.subject_kind = 'owner' and s.subject_id = p.id),
    'renter', (select jsonb_build_object('average', s.avg_rating, 'count', s.review_count)
                from public.rating_stats s where s.subject_kind = 'renter' and s.subject_id = p.id))
    from public.profiles p
   where p.id = p_id and p.onboarding_completed_at is not null and p.deleted_at is null;
$$;

revoke execute on function public.claim_support_emails(), public.mark_support_email(uuid, boolean),
  public.account_deletion_blockers(uuid) from public, anon, authenticated;
grant execute on function public.claim_support_emails(), public.mark_support_email(uuid, boolean) to service_role;
revoke execute on function public.submit_support_request(text, text, text, uuid), public.my_deletion_blockers(),
  public.delete_my_account() from public, anon;
grant execute on function public.submit_support_request(text, text, text, uuid), public.my_deletion_blockers(),
  public.delete_my_account() to authenticated;

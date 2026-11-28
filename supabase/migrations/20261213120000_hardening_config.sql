-- =============================================================================================
-- Phase 11a: hardening.
--   1. Public app config comes from platform_config (the last UI fixture is gone).
--   2. Rate limits on bookings and bids (messages, support and requests already have them).
--   3. Ops and support emails only use email quota the customer queue doesn't need.
-- =============================================================================================

alter table public.platform_config
  add column auth_google_enabled boolean not null default true,
  add column auth_email_enabled boolean not null default true,
  -- Facebook and Apple stay off. Turning them on also needs the provider set up in Supabase Auth.
  add column auth_facebook_enabled boolean not null default false,
  add column auth_apple_enabled boolean not null default false,
  add column email_resend_seconds integer not null default 60 check (email_resend_seconds between 10 and 600),
  add column terms_version text not null default '2026-11' check (char_length(terms_version) between 1 and 40),
  add column legal_terms_url text not null default '/legal/terms',
  add column legal_privacy_url text not null default '/legal/privacy',
  add column ai_listing_draft boolean not null default false,
  add column avatar_max_input_bytes integer not null default 10485760 check (avatar_max_input_bytes > 0),
  add column avatar_min_edge_px integer not null default 320 check (avatar_min_edge_px > 0),
  add column avatar_output_px integer not null default 512 check (avatar_output_px > 0),
  add column photo_accepted_types text[] not null default array['image/jpeg', 'image/png', 'image/webp'],
  add column booking_rate_limit_per_hour integer not null default 30 check (booking_rate_limit_per_hour between 1 and 1000),
  add column bid_rate_limit_per_minute integer not null default 20 check (bid_rate_limit_per_minute between 1 and 600);

create function public.get_app_config()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'auth', jsonb_build_object(
      'providers', jsonb_build_array(
        jsonb_build_object('id', 'google', 'enabled', c.auth_google_enabled),
        jsonb_build_object('id', 'facebook', 'enabled', c.auth_facebook_enabled),
        jsonb_build_object('id', 'email', 'enabled', c.auth_email_enabled),
        jsonb_build_object('id', 'apple', 'enabled', c.auth_apple_enabled)),
      'emailResendSeconds', c.email_resend_seconds),
    'legal', jsonb_build_object('termsVersion', c.terms_version, 'termsUrl', c.legal_terms_url,
                                'privacyUrl', c.legal_privacy_url),
    'features', jsonb_build_object('aiListingDraft', c.ai_listing_draft, 'bidMaxCap', c.auction_cap_enabled,
                                   'bidStartFloor', c.auction_floor_enabled),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object('photos', jsonb_build_object(
      'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
      'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types))))
  from public.platform_config c limit 1;
$$;
revoke execute on function public.get_app_config() from public;
grant execute on function public.get_app_config() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Rate limits (same wrapper pattern as the unpaid-balance block)
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_booking(
  renter uuid, target uuid, start_date date, end_date date, quantity integer, handoff text, amounts jsonb,
  quote jsonb, protection boolean default false, installation boolean default false,
  delivery_type public.delivery_type default null, delivery_street text default null, delivery_unit text default null,
  delivery_postal_code text default null, drop_off_slot uuid default null, return_slot uuid default null,
  pickup_window timestamptz default null, return_window timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.refuse_if_unpaid_balance(renter);
  if renter is not null and (select count(*) from public.bookings x where x.renter_id = renter
       and x.created_at > now() - interval '1 hour') >= (select c.booking_rate_limit_per_hour from public.platform_config c) then
    perform public.raise_code('rate_limited');
  end if;
  return public.create_booking_unchecked(renter, target, start_date, end_date, quantity, handoff, amounts, quote,
    protection, installation, delivery_type, delivery_street, delivery_unit, delivery_postal_code, drop_off_slot,
    return_slot, pickup_window, return_window);
end;
$$;

create or replace function public.place_bid(target uuid, p_amount_cents integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  perform public.refuse_if_unpaid_balance(me);
  if me is not null and (select count(*) from public.bids x where x.bidder_id = me
       and x.placed_at > now() - interval '1 minute') >= (select c.bid_rate_limit_per_minute from public.platform_config c) then
    perform public.raise_code('rate_limited');
  end if;
  return public.place_bid_unchecked(target, p_amount_cents);
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Email quota: ops alerts and support mail count against the Resend limits, and only use what is
-- left after the queued customer emails.
-- ---------------------------------------------------------------------------------------------
create function public.extra_emails_since(p_since timestamptz)
returns integer language sql stable security definer set search_path = '' as $$
  select ((select count(*) from public.ops_alerts a where a.emailed_at >= p_since)
        + (select count(*) from public.support_requests s where s.emailed_at >= p_since))::integer;
$$;

create function public.email_slack()
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, least(
      c.email_daily_limit - public.extra_emails_since(date_trunc('day', now()))
        - (select count(*) from public.notification_emails e where e.status in ('sending', 'sent')
             and coalesce(e.sent_at, e.claimed_at) >= date_trunc('day', now())),
      c.email_monthly_limit - public.extra_emails_since(date_trunc('month', now()))
        - (select count(*) from public.notification_emails e where e.status in ('sending', 'sent')
             and coalesce(e.sent_at, e.claimed_at) >= date_trunc('month', now())))
    - (select count(*) from public.notification_emails e
        where e.status = 'pending' or (e.status = 'failed' and e.attempts < 5)))::integer
  from public.platform_config c limit 1;
$$;

-- The customer claim also counts ops and support mail already sent.
do $$
declare
  src text := pg_get_functiondef('public.claim_notification_emails(integer)'::regprocedure);
  fixed text;
begin
  fixed := replace(src, 'cfg.email_daily_limit - (select count(*)',
                        'cfg.email_daily_limit - public.extra_emails_since(date_trunc(''day'', now())) - (select count(*)');
  fixed := replace(fixed, 'cfg.email_monthly_limit - (select count(*)',
                          'cfg.email_monthly_limit - public.extra_emails_since(date_trunc(''month'', now())) - (select count(*)');
  if fixed = src or position('extra_emails_since(date_trunc(''month''' in fixed) = 0 then
    raise exception 'claim_notification_emails: patch not applied';
  end if;
  execute fixed;
end $$;

create or replace function public.claim_ops_alert_emails()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  res jsonb;
  allowance integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  if cfg.ops_alert_email is null then return '[]'::jsonb; end if;
  allowance := least(cfg.ops_alert_email_batch, public.email_slack());
  if allowance <= 0 then return '[]'::jsonb; end if;
  with picked as (
    select a.id from public.ops_alerts a
     where a.emailed_at is null and a.email_attempts < 5 and a.created_at > now() - interval '7 days'
     order by a.created_at limit allowance for update skip locked
  ), upd as (
    update public.ops_alerts a set emailed_at = now(), email_attempts = a.email_attempts + 1
      from picked where a.id = picked.id returning a.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', u.id, 'kind', u.kind, 'ref', u.ref, 'bookingId', u.booking_id,
                                               'detail', u.detail, 'createdAt', u.created_at, 'to', cfg.ops_alert_email)
                            order by u.created_at), '[]'::jsonb)
    into res from upd u;
  return res;
end;
$$;

create or replace function public.claim_support_emails()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare cfg public.platform_config; res jsonb; allowance integer;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config limit 1;
  if cfg.support_email is null then return '[]'::jsonb; end if;
  allowance := least(cfg.support_email_batch, public.email_slack());
  if allowance <= 0 then return '[]'::jsonb; end if;
  with picked as (
    select s.id from public.support_requests s
     where s.emailed_at is null and s.email_attempts < 5
     order by s.created_at limit allowance for update skip locked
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

revoke execute on function public.extra_emails_since(timestamptz), public.email_slack() from public, anon, authenticated;
grant execute on function public.extra_emails_since(timestamptz), public.email_slack() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Audit fixes
-- ---------------------------------------------------------------------------------------------
-- Bids need a signed-in caller; there is no reason to expose the function to anon.
revoke execute on function public.place_bid(uuid, integer) from public, anon;
grant execute on function public.place_bid(uuid, integer) to authenticated;

-- The delivery ZIP check compares against the private address, so it only answers for published
-- listings (it said "in range or not" for drafts and paused listings too).
do $$
declare
  src text := pg_get_functiondef('public.listing_delivery_zip_check(uuid,text)'::regprocedure);
  fixed text := replace(src, 'where l.id = target;', 'where l.id = target and l.status = ''published'';');
begin
  if fixed = src then raise exception 'listing_delivery_zip_check: patch not applied'; end if;
  execute fixed;
end $$;

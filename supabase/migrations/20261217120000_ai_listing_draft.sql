-- =============================================================================================
-- AI listing draft (photos first).
--   1. The wizard now starts with photos, so listing_touch swaps progress steps 2 and 3
--      (photos = 2, item details = 3). Existing callers keep passing 2 (details) and 3 (photos).
--   2. The old ai_listing_draft feature flag goes away; the draft is always available when the
--      server has an OpenRouter key. Model, regenerations per listing, calls per user per day and
--      the timeout live in platform_config.
--   3. ai_draft_usage logs each call (never the images; those stay in normal listing storage).
-- =============================================================================================

create or replace function public.listing_touch(target uuid, next_step integer)
returns timestamptz
language sql
security definer
set search_path = ''
as $$
  update public.listings
     set wizard_step = greatest(
           wizard_step,
           least(case next_step when 2 then 3 when 3 then 2 else next_step end, 7)),
         updated_at = now()
   where id = target
  returning updated_at;
$$;

alter table public.platform_config
  add column ai_draft_model text not null default 'google/gemini-2.5-flash'
    check (char_length(ai_draft_model) between 1 and 120),
  -- Regenerations after the first draft, per listing.
  add column ai_draft_max_regenerations integer not null default 5
    check (ai_draft_max_regenerations between 0 and 50),
  add column ai_draft_daily_limit integer not null default 30
    check (ai_draft_daily_limit between 1 and 1000),
  add column ai_draft_timeout_seconds integer not null default 25
    check (ai_draft_timeout_seconds between 5 and 120);

create or replace function public.get_app_config()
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
    'features', jsonb_build_object('bidMaxCap', c.auction_cap_enabled,
                                   'bidStartFloor', c.auction_floor_enabled),
    'avatar', jsonb_build_object('maxInputBytes', c.avatar_max_input_bytes, 'minEdgePx', c.avatar_min_edge_px,
                                 'outputPx', c.avatar_output_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types)),
    'listing', jsonb_build_object('photos', jsonb_build_object(
      'min', greatest(c.min_listing_photos, 1), 'max', c.max_listing_photos, 'maxBytes', c.max_photo_bytes,
      'minEdgePx', c.min_photo_edge_px, 'acceptedTypes', to_jsonb(c.photo_accepted_types))))
  from public.platform_config c limit 1;
$$;

alter table public.platform_config drop column ai_listing_draft;

create table public.ai_draft_usage (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  listing_id uuid not null references public.listings (id) on delete cascade,
  model text not null,
  photo_count smallint not null check (photo_count > 0),
  status text not null default 'pending' check (status in ('pending', 'ok', 'invalid', 'failed')),
  duration_ms integer,
  created_at timestamptz not null default now()
);
create index ai_draft_usage_user_idx on public.ai_draft_usage (user_id, created_at desc);
create index ai_draft_usage_listing_idx on public.ai_draft_usage (listing_id);
-- No policies: only the security-definer functions below (and the service role) touch it.
alter table public.ai_draft_usage enable row level security;

-- Checks the owner's limits and records the call in one step. Returns what the server needs to call
-- the model. Raises ai_daily_limit or ai_listing_limit.
create function public.ai_draft_reserve(target uuid, p_photo_count integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  cfg public.platform_config;
  usage_id uuid;
begin
  if me is null then
    perform public.raise_code('unauthorized');
  end if;
  if p_photo_count is null or p_photo_count < 1 then
    perform public.raise_code('invalid_request');
  end if;
  if not exists (select 1 from public.listings l where l.id = target and l.owner_id = me and l.status <> 'archived') then
    perform public.raise_code('listing_not_found');
  end if;
  select * into cfg from public.platform_config limit 1;
  if (select count(*) from public.ai_draft_usage u
       where u.user_id = me and u.created_at > now() - interval '24 hours') >= cfg.ai_draft_daily_limit then
    perform public.raise_code('ai_daily_limit');
  end if;
  -- The first draft plus the allowed regenerations. Calls that failed don't use up a regeneration.
  if (select count(*) from public.ai_draft_usage u
       where u.listing_id = target and u.status <> 'failed') >= cfg.ai_draft_max_regenerations + 1 then
    perform public.raise_code('ai_listing_limit');
  end if;
  insert into public.ai_draft_usage (user_id, listing_id, model, photo_count)
  values (me, target, cfg.ai_draft_model, p_photo_count)
  returning id into usage_id;
  return jsonb_build_object('usageId', usage_id, 'model', cfg.ai_draft_model,
                            'timeoutSeconds', cfg.ai_draft_timeout_seconds);
end;
$$;

create function public.ai_draft_finish(p_usage uuid, p_status text, p_duration_ms integer)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.ai_draft_usage
     set status = case when p_status in ('ok', 'invalid', 'failed') then p_status else 'failed' end,
         duration_ms = p_duration_ms
   where id = p_usage and user_id = (select auth.uid()) and status = 'pending';
$$;

revoke execute on function public.ai_draft_reserve(uuid, integer) from public, anon;
revoke execute on function public.ai_draft_finish(uuid, text, integer) from public, anon;
grant execute on function public.ai_draft_reserve(uuid, integer) to authenticated, service_role;
grant execute on function public.ai_draft_finish(uuid, text, integer) to authenticated, service_role;

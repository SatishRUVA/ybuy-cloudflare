-- Phase 8 finish: (1) phone redaction matches real phone formats only; (2) when the email quota
-- is short, critical emails go out in priority order (hold confirmation, no-show outcomes, rest).

-- 10-digit North American numbers: optional +1 / 1, area code with or without brackets, and
-- spaces, dashes or dots between the groups. Dates (2026-12-05), money and ids don't match.
create or replace function public.redact_phone_numbers(body text)
returns text language sql immutable set search_path = '' as $$
  select regexp_replace(body,
    '(?<!\d)(?:\+?1[\s.\-]?)?(?:\(\d{3}\)|\d{3})[\s.\-]?\d{3}[\s.\-]?\d{4}(?!\d)',
    '[phone hidden]', 'g');
$$;

alter table public.notification_types add column email_priority smallint not null default 2;
update public.notification_types set email_priority = 0 where type = 'hold_needs_action';
update public.notification_types set email_priority = 1 where type = 'no_show';

alter table public.notification_emails add column priority smallint not null default 2;

create function public.notification_emails_set_priority()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.notification_id is not null then
    select t.email_priority into new.priority
      from public.notifications n join public.notification_types t on t.type = n.type
     where n.id = new.notification_id;
  end if;
  return new;
end;
$$;
revoke execute on function public.notification_emails_set_priority() from public, anon, authenticated;
create trigger notification_emails_priority before insert on public.notification_emails
  for each row execute function public.notification_emails_set_priority();

-- Same function as before with `order by priority, created_at`; priority never starves a row
-- forever because the quota resets daily and every claim drains in priority order.
create or replace function public.claim_notification_emails(p_limit integer default 20)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  cfg public.platform_config;
  allowance integer;
  claimed jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config;
  allowance := greatest(0, least(
    p_limit,
    cfg.email_daily_limit - (select count(*) from public.notification_emails e
                              where e.status in ('sending', 'sent')
                                and coalesce(e.sent_at, e.claimed_at) >= date_trunc('day', now()))::integer,
    cfg.email_monthly_limit - (select count(*) from public.notification_emails e
                                where e.status in ('sending', 'sent')
                                  and coalesce(e.sent_at, e.claimed_at) >= date_trunc('month', now()))::integer));
  if allowance = 0 then
    return '[]'::jsonb;
  end if;

  with picked as (
    select e.id from public.notification_emails e
     where e.status = 'pending'
        or (e.status = 'failed' and e.attempts < 5)
        or (e.status = 'sending' and e.claimed_at < now() - interval '10 minutes')
     order by e.priority, e.created_at
     limit allowance
     for update skip locked
  ), upd as (
    update public.notification_emails e
       set status = 'sending', claimed_at = now(), attempts = e.attempts + 1
      from picked where e.id = picked.id
    returning e.*
  )
  select coalesce(jsonb_agg(case
           when u.kind = 'notification' then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date, 'endDate', b.end_date,
             'title', n.payload ->> 'title', 'body', n.payload ->> 'body', 'notificationType', n.type)
           when u.booking_id is null then jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'pausedListings', (select count(*) from public.listings x
                                 where x.owner_id = u.recipient_id and x.status = 'paused'
                                   and x.paused_reason = 'payouts_disabled'))
           else jsonb_build_object(
             'id', u.id, 'kind', u.kind, 'recipientRole', u.recipient_role,
             'to', au.email, 'firstName', p.first_name,
             'bookingId', b.id, 'listingTitle', l.title, 'startDate', b.start_date,
             'endDate', b.end_date, 'quantity', b.quantity, 'handoff', b.handoff,
             'totalCents', b.total_cents, 'ownerShareCents', public.booking_owner_share_cents(b),
             'refundCents', (select r.amount_cents from public.payment_refunds r
                              where r.booking_id = b.id order by r.created_at desc limit 1)) end
         order by u.priority, u.created_at), '[]'::jsonb)
    into claimed
    from upd u
    left join public.bookings b on b.id = u.booking_id
    left join public.listings l on l.id = b.listing_id
    left join public.notifications n on n.id = u.notification_id
    join public.profiles p on p.id = coalesce(u.recipient_id,
      case when u.recipient_role = 'renter' then b.renter_id else b.owner_id end)
    join auth.users au on au.id = p.id;
  return claimed;
end;
$$;

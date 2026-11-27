-- =============================================================================================
-- Phase 8a part 2: unreported missed handoffs and the dashboards' new states.
--
-- A leg whose window passed with nobody completing, reporting or rescheduling it:
--   * window end + grace + handoff_report_reminder_hours: both parties are reminded (an event 8b
--     turns into a notification) to report or reschedule;
--   * window end + grace + handoff_unresolved_hours: the booking becomes `unresolved`, both are
--     told, the security hold is released (bookings_after_status), and NO money moves. Support
--     resolves it by hand (docs/api-gaps.md `unresolved-handoff`).
-- Unresolved bookings keep their stock until support resolves them (the item may be out).
-- =============================================================================================

alter table public.platform_config
  add column handoff_report_reminder_hours integer not null default 6
    check (handoff_report_reminder_hours between 1 and 72),
  add column handoff_unresolved_hours integer not null default 48
    check (handoff_unresolved_hours between 2 and 336),
  add constraint platform_config_unresolved_after_reminder
    check (handoff_report_reminder_hours < handoff_unresolved_hours);
comment on column public.platform_config.handoff_report_reminder_hours is
  'Hours after a handoff window end + grace when both parties are reminded to report or reschedule a missed handoff.';
comment on column public.platform_config.handoff_unresolved_hours is
  'Hours after a handoff window end + grace when an unreported missed handoff becomes unresolved (hold released, no money moved).';

alter table public.bookings add column unresolved_at timestamptz;

create or replace function public.booking_holds_stock(s public.booking_status, expires timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select public.booking_is_live(s) or s = 'unresolved' or (s = 'pending_payment' and expires > now());
$$;

do $$
declare
  src text;
  fixed text;
begin
  -- Allowed transitions into `unresolved`.
  src := pg_get_functiondef('public.bookings_before_write()'::regprocedure);
  fixed := replace(src, 'new.status in (''ready'', ''no_show'', ''cancelled'')',
                        'new.status in (''ready'', ''no_show'', ''cancelled'', ''unresolved'')');
  fixed := replace(fixed, 'new.status in (''in_progress'', ''confirmed'', ''no_show'', ''cancelled'')',
                          'new.status in (''in_progress'', ''confirmed'', ''no_show'', ''cancelled'', ''unresolved'')');
  fixed := replace(fixed, 'new.status in (''overdue'', ''owner_review''))',
                          'new.status in (''overdue'', ''owner_review'', ''unresolved''))');
  -- Support resolves an unresolved booking by hand (docs/api-gaps.md unresolved-handoff).
  fixed := replace(fixed, 'or (old.status = ''owner_review'' and new.status = ''completed''))',
                          'or (old.status = ''owner_review'' and new.status = ''completed'')'
                          || E'
    or (old.status = ''unresolved'' and new.status in (''confirmed'', ''return_due'', ''no_show'', ''cancelled'')))');
  fixed := replace(fixed, 'if new.status = ''completed'' and old.status <> ''completed'' then',
                          'if new.status = ''unresolved'' and old.status <> ''unresolved'' then new.unresolved_at := coalesce(new.unresolved_at, now()); end if;'
                          || E'\n  if new.status = ''completed'' and old.status <> ''completed'' then');
  if (length(fixed) - length(src)) < 150 then raise exception 'bookings_before_write: patch not applied'; end if;
  execute fixed;

  -- The hold, PINs and open reschedules end with the booking.
  src := pg_get_functiondef('public.bookings_after_status()'::regprocedure);
  fixed := replace(src, 'new.status in (''completed'', ''cancelled'', ''no_show'', ''expired'')',
                        'new.status in (''completed'', ''cancelled'', ''no_show'', ''expired'', ''unresolved'')');
  if fixed = src then raise exception 'bookings_after_status: patch not applied'; end if;
  execute fixed;
end;
$$;

-- Service role (cron): remind, then give up on unreported missed handoffs.
create function public.advance_unresolved_handoffs(p_limit integer default 100)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  grace interval;
  b public.bookings;
  l public.booking_legs;
  reminded integer := 0;
  unresolved integer := 0;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into cfg from public.platform_config;
  grace := make_interval(mins => cfg.handoff_grace_minutes);

  -- A leg is unreported while its booking is waiting on it, nobody rescheduled it and the owner
  -- didn't already miss it (that path belongs to the renter and never goes overdue).
  for l in select x.* from public.booking_legs x join public.bookings y on y.id = x.booking_id
            where x.status <> 'completed' and x.window_end is not null and x.owner_missed_at is null
              and ((x.leg = 'pickup' and y.status in ('confirmed', 'ready')) or (x.leg = 'return' and y.status = 'return_due'))
              and x.window_end + grace + make_interval(hours => cfg.handoff_report_reminder_hours) <= now()
              and not exists (select 1 from public.reschedule_proposals r where r.leg_id = x.id and r.status = 'pending')
              and not exists (select 1 from public.booking_events e
                               where e.booking_id = x.booking_id and e.kind = 'handoff_report_reminder'
                                 and e.data ->> 'leg' = x.leg::text and e.created_at > x.window_end)
            order by x.window_end limit p_limit for update of x skip locked loop
    perform public.log_booking_event(l.booking_id, 'handoff_report_reminder', null,
                                     jsonb_build_object('leg', l.leg, 'windowEnd', l.window_end));
    reminded := reminded + 1;
  end loop;

  for b in select y.* from public.bookings y
            where ((y.status in ('confirmed', 'ready') and exists (
                      select 1 from public.booking_legs x where x.booking_id = y.id and x.leg = 'pickup'
                         and x.status <> 'completed' and x.window_end is not null and x.owner_missed_at is null
                         and x.window_end + grace + make_interval(hours => cfg.handoff_unresolved_hours) <= now()))
                or (y.status = 'return_due' and exists (
                      select 1 from public.booking_legs x where x.booking_id = y.id and x.leg = 'return'
                         and x.status <> 'completed' and x.window_end is not null and x.owner_missed_at is null
                         and x.window_end + grace + make_interval(hours => cfg.handoff_unresolved_hours) <= now())))
              and not exists (select 1 from public.reschedule_proposals r where r.booking_id = y.id and r.status = 'pending')
            order by y.updated_at limit p_limit for update of y skip locked loop
    update public.bookings set status = 'unresolved' where id = b.id;
    update public.booking_legs set status = 'missed', updated_at = now() where booking_id = b.id and status <> 'completed';
    perform public.log_booking_event(b.id, 'handoff_unresolved', null,
                                     jsonb_build_object('previous', b.status, 'moneyMoved', false));
    unresolved := unresolved + 1;
  end loop;
  return jsonb_build_object('reminded', reminded, 'unresolved', unresolved);
end;
$$;
revoke execute on function public.advance_unresolved_handoffs(integer) from public, anon, authenticated;
grant execute on function public.advance_unresolved_handoffs(integer) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Dashboards: tab, next action, badges, lists and detail for the new states
-- ---------------------------------------------------------------------------------------------
create or replace function public.dashboard_booking_tab(b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when b.status = 'draft' then null
    when b.status = 'pending_payment' and b.expires_at > now() then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date < b.start_date then 'upcoming'
    when b.status in ('confirmed', 'ready') and current_date <= b.last_day then 'active'
    when b.status in ('in_progress', 'return_due', 'overdue', 'owner_review', 'unresolved') then 'active'
    else 'past' end;
$$;

create or replace function public.dashboard_next_action(b public.bookings)
returns text language sql stable set search_path = '' as $$
  select case
    when public.dashboard_booking_tab(b) = 'upcoming' and b.status = 'pending_payment' then 'continue_payment'
    when b.needs_windows_at is not null and b.status in ('confirmed', 'ready') then 'choose_windows'
    when b.status = 'unresolved' then 'resolve_handoff'
    when b.status = 'overdue' then 'return_overdue'
    when b.status = 'owner_review' then 'none'
    when public.dashboard_booking_tab(b) = 'upcoming' then 'prepare_handoff'
    when public.dashboard_booking_tab(b) = 'active' then 'return_item'
    else 'none' end;
$$;

do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.dashboard_renter_bookings(text,integer,integer)'::regprocedure);
  fixed := replace(src, '''nextAction'', public.dashboard_next_action(b))',
                        '''nextAction'', public.dashboard_next_action(b), ''needsWindows'', b.needs_windows_at is not null)');
  if fixed = src then raise exception 'dashboard_renter_bookings: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.dashboard_renter_counts()'::regprocedure);
  fixed := replace(src, '''saved'', (select count(*)',
                        '''needsWindows'', (select count(*) from public.bookings b where b.renter_id = me and b.needs_windows_at is not null and b.status in (''confirmed'', ''ready'')), ''saved'', (select count(*)');
  if fixed = src then raise exception 'dashboard_renter_counts: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.get_renter_booking_detail(uuid)'::regprocedure);
  fixed := replace(src, '''expiresAt'', b.expires_at,', '''needsWindows'', b.needs_windows_at is not null, ''expiresAt'', b.expires_at,');
  if fixed = src then raise exception 'get_renter_booking_detail: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.dashboard_owner_summary()'::regprocedure);
  fixed := replace(src, 'b.owner_id = me and b.status = ''confirmed'' and b.last_day >= current_date',
                        'b.owner_id = me and b.status in (''confirmed'', ''ready'', ''in_progress'', ''return_due'', ''overdue'', ''owner_review'', ''unresolved'') and b.last_day >= current_date');
  if fixed = src then raise exception 'dashboard_owner_summary: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.dashboard_owner_bookings(integer,integer)'::regprocedure);
  fixed := replace(src, 'in (''pending_payment'', ''confirmed'', ''cancelled'')',
                        'in (''pending_payment'', ''confirmed'', ''ready'', ''in_progress'', ''return_due'', ''overdue'', ''owner_review'', ''completed'', ''no_show'', ''unresolved'', ''cancelled'')');
  fixed := replace(fixed, '''windows'', public.dashboard_booking_windows(b.id))',
                          '''windows'', public.dashboard_booking_windows(b.id), ''needsWindows'', b.needs_windows_at is not null)');
  if fixed = src then raise exception 'dashboard_owner_bookings: patch not applied'; end if;
  execute fixed;
end;
$$;

-- Badges: what needs the viewer's attention. Renting: upcoming handoffs plus returns that are due
-- or late. Owning: handoffs this week plus reviews, late returns and unresolved handoffs.
create or replace function public.dashboard_badges()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare me uuid := (select auth.uid());
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  return jsonb_build_object(
    'renting', (select count(*) from public.bookings b
                 where b.renter_id = me
                   and ((b.status in ('confirmed', 'ready') and current_date < b.start_date)
                        or b.status in ('return_due', 'overdue', 'unresolved'))),
    'owning', (select count(*) from public.bookings b
                where b.owner_id = me and public.booking_visible_to_owner(b.quote, b.renter_id)
                  and ((b.status in ('confirmed', 'ready') and b.start_date between current_date and current_date + 7)
                       or b.status in ('overdue', 'owner_review', 'unresolved'))));
end;
$$;

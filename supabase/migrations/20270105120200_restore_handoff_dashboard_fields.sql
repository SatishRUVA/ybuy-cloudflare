-- Reference-number read models replaced the unresolved-handoff additions.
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

  src := pg_get_functiondef('public.get_renter_booking_detail(uuid)'::regprocedure);
  fixed := replace(src, '''expiresAt'', b.expires_at,',
                   '''needsWindows'', b.needs_windows_at is not null, ''expiresAt'', b.expires_at,');
  if fixed = src then raise exception 'get_renter_booking_detail: patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.dashboard_owner_bookings(integer,integer)'::regprocedure);
  fixed := replace(src, 'in (''pending_payment'', ''confirmed'', ''cancelled'')',
                   'in (''pending_payment'', ''confirmed'', ''ready'', ''in_progress'', ''return_due'', ''overdue'', ''owner_review'', ''completed'', ''no_show'', ''unresolved'', ''cancelled'')');
  fixed := replace(fixed, '''windows'', public.dashboard_booking_windows(b.id))',
                   '''windows'', public.dashboard_booking_windows(b.id), ''needsWindows'', b.needs_windows_at is not null)');
  if fixed = src or position('needsWindows' in fixed) = 0
     or position('''unresolved''' in fixed) = 0 then
    raise exception 'dashboard_owner_bookings: patch not applied';
  end if;
  execute fixed;
end $$;

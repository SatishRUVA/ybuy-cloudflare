-- Add fields without replacing the existing read models or dropping their other fields.
do $$
declare
  src text;
  fixed text;
begin
  src := pg_get_functiondef('public.get_quote_inputs(uuid,date,date,text)'::regprocedure);
  fixed := replace(src, '''listingId'', l.id,', '''listingId'', l.id, ''bookingMode'', l.booking_mode,');
  if fixed = src then raise exception 'get_quote_inputs: booking mode not added'; end if;
  execute fixed;

  src := pg_get_functiondef('public.get_listing_detail(uuid)'::regprocedure);
  fixed := replace(src, '''id'', l.id,', '''id'', l.id, ''bookingMode'', l.booking_mode,');
  if fixed = src then raise exception 'get_listing_detail: booking mode not added'; end if;
  execute fixed;

  src := pg_get_functiondef('public.get_app_config()'::regprocedure);
  fixed := replace(src, '''maxRentalDays'', c.max_rental_days,',
    '''bookingRequestHours'', c.booking_request_hours, ''maxRentalDays'', c.max_rental_days,');
  if fixed = src then raise exception 'get_app_config: booking request hours not added'; end if;
  execute fixed;
end $$;

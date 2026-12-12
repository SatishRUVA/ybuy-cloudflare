create function public.my_paid_booking_receipts(p_page integer default 1)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  page_size constant integer := 20;
  total_count bigint;
  current_page integer;
  receipt_items jsonb;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_page is null or p_page < 1 then raise exception 'invalid_page' using errcode = '22023'; end if;

  select count(*) into total_count
  from public.bookings b
  join public.booking_payments p on p.booking_id = b.id
  where b.renter_id = me and p.status in ('paid', 'refund_pending', 'refunded') and p.paid_at is not null;

  current_page := least(p_page, greatest(1, ceil(total_count::numeric / page_size)::integer));

  select coalesce(jsonb_agg(jsonb_build_object(
    'id', rows.id,
    'publicCode', rows.public_code,
    'item', rows.item,
    'startDate', rows.start_date,
    'endDate', rows.end_date,
    'paidAt', rows.paid_at
  ) order by rows.paid_at desc, rows.id desc), '[]'::jsonb)
  into receipt_items
  from (
    select b.id, b.public_code, l.title as item, b.start_date, b.end_date, p.paid_at
    from public.bookings b
    join public.booking_payments p on p.booking_id = b.id
    join public.listings l on l.id = b.listing_id
    where b.renter_id = me and p.status in ('paid', 'refund_pending', 'refunded') and p.paid_at is not null
    order by p.paid_at desc, b.id desc
    limit page_size offset ((current_page - 1)::bigint * page_size)
  ) rows;

  return jsonb_build_object(
    'items', receipt_items,
    'page', current_page,
    'pageSize', page_size,
    'total', total_count
  );
end;
$$;

revoke all on function public.my_paid_booking_receipts(integer) from public, anon, authenticated, service_role;
grant execute on function public.my_paid_booking_receipts(integer) to authenticated;

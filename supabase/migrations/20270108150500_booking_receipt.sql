create function public.booking_receipt(p_booking uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := (select auth.uid());
  b public.bookings;
begin
  if me is null then raise exception 'unauthorized' using errcode = '42501'; end if;
  select * into b from public.bookings where id = p_booking and renter_id = me;
  if b.id is null then return null; end if;

  return jsonb_build_object(
    'id', b.id, 'publicCode', b.public_code,
    'item', (select l.title from public.listings l where l.id = b.listing_id),
    'ownerName', (select coalesce(nullif(btrim(p.first_name), ''), 'Member')
                    from public.profiles p where p.id = b.owner_id),
    'startDate', b.start_date, 'endDate', b.end_date,
    'paidAt', (select p.paid_at from public.booking_payments p where p.booking_id = b.id),
    'cardLast4', (select p.card_last4 from public.booking_payments p where p.booking_id = b.id),
    'breakdown', jsonb_build_object(
      'rentalCents', b.rental_cents, 'discountCents', b.discount_cents,
      'serviceFeeCents', b.service_fee_cents, 'deliveryCents', b.delivery_cents,
      'installationCents', b.installation_cents, 'protectionCents', b.protection_cents,
      'taxCents', b.tax_cents, 'totalCents', b.total_cents),
    'holdCents', b.hold_cents,
    'holdCaptured', exists (select 1 from public.booking_holds h
                             where h.booking_id = b.id and h.status = 'captured'),
    'extensions', coalesce((select jsonb_agg(jsonb_build_object(
      'id', e.id, 'originalEndDate', e.original_end_date, 'newEndDate', e.new_end_date,
      'rentalCents', e.rental_cents, 'serviceFeeCents', e.service_fee_cents,
      'totalCents', e.total_cents, 'chargeClass', e.charge_class)
      order by e.original_end_date, e.id)
      from public.booking_extensions e where e.booking_id = b.id and e.status = 'confirmed'), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'amountCents', r.amount_cents, 'status', r.status)
      order by r.created_at, r.id)
      from public.payment_refunds r where r.booking_id = b.id and r.status in ('created', 'pending')), '[]'::jsonb),
    'balancePayments', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.id, 'amountCents', m.amount_cents, 'createdAt', m.created_at)
      order by m.created_at, m.id)
      from public.money_ledger m where m.booking_id = b.id
        and m.party = 'renter' and m.kind = 'balance_payment'), '[]'::jsonb)
  );
end;
$$;

revoke all on function public.booking_receipt(uuid) from public, anon, authenticated, service_role;
grant execute on function public.booking_receipt(uuid) to authenticated;

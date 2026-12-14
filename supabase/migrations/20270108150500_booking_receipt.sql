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
    'cardBrand', (select p.card_brand from public.booking_payments p where p.booking_id = b.id),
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
    'unconfirmedExtensionPayments', coalesce((select jsonb_agg(jsonb_build_object(
      'id', e.id, 'refundId', r.id, 'amountCents', r.amount_cents)
      order by e.created_at, e.id)
      from public.booking_extensions e join public.payment_refunds r on r.id = e.refund_id
      where e.booking_id = b.id and e.status in ('released', 'expired') and e.paid_at is null), '[]'::jsonb),
    'charges', coalesce((select jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'amountCents', c.amount_cents,
      'fromHoldCents', c.from_hold_cents, 'cardCents', c.off_session_cents)
      order by c.created_at, c.id)
      from public.booking_charges c
      where c.booking_id = b.id and c.settled_at is not null and c.status in ('captured', 'succeeded')), '[]'::jsonb),
    'refunds', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'amountCents', r.amount_cents, 'status', r.status,
      'kind', case
        when r.extension_id is not null then 'extension'
        when exists (select 1 from public.booking_payments p where p.booking_id = b.id and p.payment_intent_id = r.payment_intent_id) then 'booking'
        when exists (select 1 from public.booking_charges c where c.booking_id = b.id and c.payment_intent_id = r.payment_intent_id) then 'charge'
        when exists (select 1 from public.booking_holds h where h.booking_id = b.id and h.payment_intent_id = r.payment_intent_id) then 'hold'
        else 'other' end,
      'unconfirmedExtension', exists (select 1 from public.booking_extensions e
        where e.id = r.extension_id and e.refund_id = r.id
          and e.status in ('released', 'expired') and e.paid_at is null))
      order by r.created_at, r.id)
      from public.payment_refunds r where r.booking_id = b.id and r.status in ('created', 'pending')), '[]'::jsonb),
    'balancePayments', coalesce((select jsonb_agg(jsonb_build_object(
      'id', m.id, 'amountCents', m.amount_cents, 'createdAt', m.created_at)
      order by m.created_at, m.id)
      from public.money_ledger m where m.booking_id = b.id
        and m.party = 'renter' and m.kind = 'balance_payment'), '[]'::jsonb),
    'totalPaidCents', b.total_cents
      + coalesce((select sum(e.total_cents) from public.booking_extensions e
          where e.booking_id = b.id and e.status = 'confirmed' and e.charge_class = 'charge' and e.paid_at is not null), 0)
      + coalesce((select sum(r.amount_cents) from public.booking_extensions e
          join public.payment_refunds r on r.id = e.refund_id
          where e.booking_id = b.id and e.status in ('released', 'expired') and e.paid_at is null), 0)
      + coalesce((select sum(c.from_hold_cents + c.off_session_cents) from public.booking_charges c
          where c.booking_id = b.id and c.settled_at is not null and c.status in ('captured', 'succeeded')), 0)
      + coalesce((select sum(m.amount_cents) from public.money_ledger m
          where m.booking_id = b.id and m.party = 'renter' and m.kind = 'balance_payment'), 0)
      - coalesce((select sum(r.amount_cents) from public.payment_refunds r
          where r.booking_id = b.id and r.status = 'created'), 0)
  );
end;
$$;

revoke all on function public.booking_receipt(uuid) from public, anon, authenticated, service_role;
grant execute on function public.booking_receipt(uuid) to authenticated;

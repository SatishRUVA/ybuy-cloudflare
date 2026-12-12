-- Paid rental extension checkout and settlement.
alter table public.booking_extensions
  add column checkout_session_id text unique,
  add column checkout_expires_at timestamptz,
  add column payment_intent_id text,
  add column charge_id text,
  add column paid_at timestamptz,
  add column refund_id uuid references public.payment_refunds (id);

alter table public.payment_refunds
  add column extension_id uuid references public.booking_extensions (id),
  add column extension_rental_cents integer,
  add constraint payment_refunds_extension_owner_check check (
    (extension_id is null and extension_rental_cents is null)
    or (extension_id is not null and extension_rental_cents is not null
      and owner_cents between 0 and extension_rental_cents)
  );

create function public.extension_refund_terms()
returns trigger language plpgsql security definer set search_path = '' as $$
declare e public.booking_extensions;
begin
  if new.extension_id is null then
    select * into e from public.booking_extensions
     where payment_intent_id = new.payment_intent_id and charge_class = 'charge';
    if e.id is not null then new.extension_id := e.id; end if;
  end if;
  if new.extension_id is not null then
    select * into strict e from public.booking_extensions where id = new.extension_id;
    if e.booking_id <> new.booking_id
       or (e.payment_intent_id is not null and e.payment_intent_id <> new.payment_intent_id) then
      raise exception 'extension refund does not match payment';
    end if;
    new.extension_rental_cents := e.rental_cents;
  else
    new.extension_rental_cents := null;
  end if;
  return new;
end $$;
create trigger payment_refunds_extension_terms before insert or update on public.payment_refunds
  for each row execute function public.extension_refund_terms();
revoke all on function public.extension_refund_terms() from public, anon, authenticated, service_role;

alter table public.owner_transfers drop constraint owner_transfers_kind_check;
alter table public.owner_transfers add constraint owner_transfers_kind_check
  check (kind in ('rental_share', 'late_fee', 'damage', 'waiver', 'balance_paid', 'extension'));
alter table public.owner_transfers drop constraint owner_transfers_source_part_check;
alter table public.owner_transfers add constraint owner_transfers_source_part_check
  check (source_part in ('main', 'hold', 'card', 'balance_late_fee', 'balance_damage')
    or (kind = 'extension' and source_part ~ '^extension:[0-9a-f-]{36}$'));
alter table public.payment_disputes drop constraint payment_disputes_kind_check;
alter table public.payment_disputes add constraint payment_disputes_kind_check
  check (kind in ('checkout', 'hold', 'fee', 'balance', 'extension', 'unknown'));

do $$
declare existing text;
begin
  select pg_get_expr(c.conbin, c.conrelid) into strict existing
    from pg_constraint c
   where c.conrelid = 'public.ops_alerts'::regclass and c.conname = 'ops_alerts_kind_check';
  alter table public.ops_alerts drop constraint ops_alerts_kind_check;
  execute 'alter table public.ops_alerts add constraint ops_alerts_kind_check check ('
    || existing || ' or kind = ''extension_amount_mismatch'')';
end $$;

create or replace function public.booking_owner_net_cents(b public.bookings)
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, p.owner_share_cents - coalesce((select sum(r.owner_cents)
    from public.payment_refunds r where r.booking_id = b.id
      and r.payment_intent_id = p.payment_intent_id), 0))::integer
    from public.booking_payments p where p.booking_id = b.id;
$$;

create function public.begin_extension_checkout(
  p_extension uuid, p_session_id text, p_session_expires_at timestamptz
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e public.booking_extensions;
  b public.bookings;
  cfg public.platform_config;
begin
  select * into e from public.booking_extensions where id = p_extension;
  select * into b from public.bookings where id = e.booking_id;
  if b.id is null or b.renter_id is distinct from (select auth.uid()) then
    perform public.raise_code('extension_not_found');
  end if;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  perform 1 from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = p_extension for update;
  if e.status <> 'pending' or e.expires_at <= now() or e.charge_class <> 'charge'
     or e.paid_at is not null then
    perform public.raise_code('extension_closed');
  end if;
  if e.approval_required and e.approved_at is null then
    perform public.raise_code('extension_approval_required');
  end if;
  if e.checkout_expires_at > now() then
    if e.checkout_session_id = p_session_id and e.checkout_expires_at = p_session_expires_at then
      return jsonb_build_object('id', e.id, 'expiresAt', e.checkout_expires_at);
    end if;
    perform public.raise_code('extension_payment_in_progress');
  end if;
  select * into strict cfg from public.platform_config;
  if e.expires_at < now() + make_interval(mins => greatest(30, cfg.checkout_session_minutes) + 5)
     or p_session_expires_at is null
     or p_session_expires_at < now() + interval '30 minutes'
     or p_session_expires_at > e.expires_at - interval '5 minutes' then
    perform public.raise_code('extension_hold_too_short');
  end if;
  if nullif(p_session_id, '') is null then perform public.raise_code('invalid_request'); end if;
  update public.booking_extensions set checkout_session_id = p_session_id,
    checkout_expires_at = p_session_expires_at where id = e.id;
  return jsonb_build_object('id', e.id, 'expiresAt', p_session_expires_at);
end $$;

revoke all on function public.begin_extension_checkout(uuid, text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.begin_extension_checkout(uuid, text, timestamptz) to authenticated;

create function public.owner_transfer_disputed(t public.owner_transfers)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.payment_disputes d
     where d.booking_id = t.booking_id and d.closed_at is null
       and (d.kind <> 'extension' or (
         t.kind = 'extension' and exists (
           select 1 from public.booking_extensions e
            where t.source_part = 'extension:' || e.id
              and (e.payment_intent_id = d.payment_intent_id or e.charge_id = d.charge_id)
         )
       ))
  );
$$;
revoke all on function public.owner_transfer_disputed(public.owner_transfers) from public, anon, authenticated, service_role;

create function public.extension_transfer_charge_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'extension' and new.status = 'scheduled' and new.source_charge_id is null
     and exists (select 1 from public.booking_extensions e
       where new.source_part = 'extension:' || e.id and e.charge_class = 'charge') then
    new.status := 'accruing';
  end if;
  return new;
end $$;

create trigger owner_transfers_extension_charge_guard
  before insert or update of status, source_charge_id on public.owner_transfers
  for each row execute function public.extension_transfer_charge_guard();
revoke all on function public.extension_transfer_charge_guard() from public, anon, authenticated, service_role;

create function public.payout_schedule_extensions(b public.bookings)
returns void language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  eligible timestamptz;
begin
  select * into strict cfg from public.platform_config;
  eligible := case when b.status = 'cancelled' then coalesce(b.cancelled_at, now())
                   else coalesce(b.review_ends_at, b.completed_at, now()) end
              + make_interval(hours => cfg.payout_delay_hours);
  insert into public.owner_transfers
    (booking_id, owner_id, kind, source_part, source_charge_id, gross_cents, amount_cents,
     status, eligible_at, awaiting_fee)
  select b.id, b.owner_id, 'extension', 'extension:' || e.id, e.charge_id, e.rental_cents, e.rental_cents,
    case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, eligible, false
    from public.booking_extensions e
   where e.booking_id = b.id and e.status = 'confirmed' and e.rental_cents > 0
  on conflict (booking_id, kind, source_part) do nothing;
end $$;
revoke all on function public.payout_schedule_extensions(public.bookings) from public, anon, authenticated, service_role;

do $$
declare src text; fixed text;
begin
  src := pg_get_functiondef('public.payout_schedule_booking(public.bookings)'::regprocedure);
  fixed := replace(src,
    '''rental_share'', case when exists (select 1 from public.booking_extensions e where e.booking_id = b.id and e.status = ''confirmed'' and e.charge_class = ''waived'') then null else pay.charge_id end, gross, gross',
    '''rental_share'', pay.charge_id, gross, gross');
  fixed := replace(fixed, 'gross := public.booking_owner_net_cents(b);',
    'perform public.payout_schedule_extensions(b);' || E'\n  gross := public.booking_owner_net_cents(b);');
  if fixed = src or position('perform public.payout_schedule_extensions(b)' in fixed) = 0
     or position('''rental_share'', pay.charge_id, gross, gross' in fixed) = 0 then
    raise exception 'payout_schedule_booking: extension payout patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.claim_due_transfers(integer)'::regprocedure);
  fixed := replace(src, E'  pay public.booking_payments;\n',
    E'  pay public.booking_payments;\n  ext public.booking_extensions;\n  extension_gross integer;\n  restore_cents integer;\n');
  fixed := replace(fixed, 'if t.kind = ''rental_share'' then',
    E'if t.kind = ''extension'' then\n'
    || E'      select * into b from public.bookings x where x.id = t.booking_id;\n'
    || E'      select * into ext from public.booking_extensions e\n'
    || E'       where e.booking_id = t.booking_id and t.source_part = ''extension:'' || e.id;\n'
    || E'      extension_gross := case when pay.status is distinct from ''paid'' or b.status = ''cancelled''\n'
    || E'          or ext.id is null or ext.status <> ''confirmed''\n'
    || E'          or exists (select 1 from public.owner_transfers r where r.booking_id = t.booking_id\n'
    || E'            and r.kind = ''rental_share'' and r.status = ''cancelled'') then 0\n'
    || E'        else greatest(0, ext.rental_cents - coalesce((select sum(r.owner_cents)\n'
    || E'          from public.payment_refunds r where r.extension_id = ext.id), 0)) end;\n'
    || E'      if t.stripe_fee_cents <> 0 then raise exception ''extension transfer has owner Stripe fee''; end if;\n'
    || E'      restore_cents := greatest(0, t.deducted_cents - extension_gross);\n'
    || E'      for d in select a.deduction_id, a.amount_cents from public.owner_deduction_applications a\n'
    || E'        join public.owner_deductions od on od.id = a.deduction_id\n'
    || E'        where a.owner_transfer_id = t.id order by od.created_at desc, od.id desc for update of a, od loop\n'
    || E'        exit when restore_cents <= 0;\n'
    || E'        take := least(restore_cents, d.amount_cents);\n'
    || E'        update public.owner_deductions set remaining_cents = remaining_cents + take,\n'
    || E'          status = case when status = ''waived'' then ''waived'' else ''open'' end, updated_at = now()\n'
    || E'         where id = d.deduction_id;\n'
    || E'        if take = d.amount_cents then\n'
    || E'          delete from public.owner_deduction_applications where deduction_id = d.deduction_id and owner_transfer_id = t.id;\n'
    || E'        else\n'
    || E'          update public.owner_deduction_applications set amount_cents = amount_cents - take\n'
    || E'           where deduction_id = d.deduction_id and owner_transfer_id = t.id;\n'
    || E'        end if;\n'
    || E'        update public.owner_transfers set deducted_cents = deducted_cents - take, amount_cents = amount_cents + take\n'
    || E'         where id = t.id returning * into t;\n'
    || E'        restore_cents := restore_cents - take;\n'
    || E'      end loop;\n'
    || E'      if restore_cents > 0 then raise exception ''extension deduction applications inconsistent''; end if;\n'
    || E'      if extension_gross <= 0 then\n'
    || E'        update public.owner_transfers set status = ''cancelled'', next_attempt_at = null where id = t.id;\n'
    || E'        continue;\n'
    || E'      end if;\n'
    || E'      if ext.charge_class = ''charge'' and t.source_charge_id is null then continue; end if;\n'
    || E'      update public.owner_transfers set gross_cents = extension_gross,\n'
    || E'        amount_cents = extension_gross - deducted_cents where id = t.id returning * into t;\n'
    || E'    end if;\n    '
    || 'if t.kind = ''rental_share'' then');
  if fixed = src or position('extension_gross integer' in fixed) = 0
     or position('extension deduction applications inconsistent' in fixed) = 0 then
    raise exception 'claim_due_transfers: extension refund patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.owner_transfers_dispute_guard()'::regprocedure);
  fixed := replace(src,
    'exists (select 1 from public.payment_disputes d where d.booking_id = new.booking_id and d.closed_at is null)',
    'public.owner_transfer_disputed(new)');
  if fixed = src then raise exception 'owner_transfers_dispute_guard: extension dispute patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.booking_money_check(uuid)'::regprocedure);
  fixed := replace(src,
    E'    if share.status is distinct from ''cancelled'' and pay.status = ''paid'' then\n'
    || E'      if share.id is null then pending := pending + coalesce((select sum(e.rental_cents) from public.booking_extensions e where e.booking_id = target and e.status = ''confirmed''), 0); end if;\n'
    || E'      retained := retained - coalesce((select sum(e.rental_cents) from public.booking_extensions e where e.booking_id = target and e.status = ''confirmed''), 0);\n'
    || E'    end if;',
    E'    retained := retained + coalesce((select sum(case when e.refund_id is not null then r.amount_cents else e.total_cents end)\n'
    || E'      from public.booking_extensions e left join public.payment_refunds r on r.id = e.refund_id\n'
    || E'      where e.booking_id = target and (e.paid_at is not null or e.refund_id is not null)), 0);\n'
    || E'    if pay.status = ''paid'' then\n'
    || E'      pending := pending + coalesce((select sum(e.rental_cents) from public.booking_extensions e\n'
    || E'        where e.booking_id = target and e.status = ''confirmed'' and not exists\n'
    || E'          (select 1 from public.owner_transfers o where o.booking_id = target and o.kind = ''extension'' and o.source_part = ''extension:'' || e.id)), 0);\n'
    || E'      retained := retained - coalesce((select sum(e.rental_cents) from public.booking_extensions e\n'
    || E'        where e.booking_id = target and e.status = ''confirmed'' and not exists\n'
    || E'          (select 1 from public.owner_transfers o where o.booking_id = target and o.kind = ''extension'' and o.source_part = ''extension:'' || e.id)), 0);\n'
    || E'    end if;');
  fixed := replace(fixed,
    'from public.payment_refunds r where r.booking_id = target and r.status = ''created'';',
    'from public.payment_refunds r where r.booking_id = target and r.status = ''created'' and r.payment_intent_id = pay.payment_intent_id;');
  if fixed = src or position('r.payment_intent_id = pay.payment_intent_id' in fixed) = 0 then
    raise exception 'booking_money_check: extension accounting patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.confirm_booking_extension(uuid)'::regprocedure);
  fixed := replace(src,
    'if e.charge_class is null or e.charge_class = ''charge'' then',
    'if e.charge_class is null or (e.charge_class = ''charge'' and e.paid_at is null) then');
  fixed := replace(fixed, 'if e.charge_class = ''waived'' then',
    'if e.charge_class = ''charge'' then'
    || E'\n    perform public.ledger_write(b.id, b.renter_id, ''extension_rental'', ''renter'', e.rental_cents, ''extension_rental:'' || e.id, ''webhook'', e.charge_id);'
    || E'\n    perform public.ledger_write(b.id, b.renter_id, ''extension_service_fee'', ''renter'', e.service_fee_cents, ''extension_service_fee:'' || e.id, ''webhook'', e.charge_id);'
    || E'\n  elsif e.charge_class = ''waived'' then');
  if fixed = src or position('e.paid_at is null' in fixed) = 0
     or position('''webhook'', e.charge_id' in fixed) = 0 then
    raise exception 'confirm_booking_extension: paid confirmation patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.release_booking_extension(uuid)'::regprocedure);
  fixed := replace(src, 'if e.status = ''pending'' then',
    'if e.status = ''pending'' and e.checkout_expires_at > now() and e.paid_at is null then'
    || E'\n    perform public.raise_code(''extension_payment_in_progress'');\n  end if;\n  '
    || 'if e.status = ''pending'' then');
  if fixed = src then raise exception 'release_booking_extension: payment guard not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.respond_booking_extension(uuid,uuid,boolean)'::regprocedure);
  fixed := replace(src, 'result := public.confirm_booking_extension(e.id);',
    'if e.charge_class = ''charge'' then'
    || E'\n      result := jsonb_build_object(''id'', e.id, ''status'', ''pending'', ''expiresAt'', e.expires_at);'
    || E'\n    else\n      result := public.confirm_booking_extension(e.id);\n    end if;');
  fixed := replace(fixed, '''Your return date has changed.''',
    'case when e.charge_class = ''charge'' then ''Approved. Pay by '' || e.expires_at::text || '' to confirm.'''
    || ' else ''Your return date has changed.'' end');
  if fixed = src or position('Approved. Pay by' in fixed) = 0 then
    raise exception 'respond_booking_extension: paid approval patch not applied';
  end if;
  execute fixed;
end $$;

create function public.apply_extension_payment(o jsonb, p_actor text default 'webhook')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  ref uuid;
  e public.booking_extensions;
  b public.bookings;
  r public.payment_refunds;
  amount integer;
  pi text := nullif(o ->> 'payment_intent', '');
  ch text := nullif(o ->> 'charge_id', '');
  mismatch boolean;
  confirmed boolean := false;
begin
  if not public.is_privileged_caller() then raise exception 'forbidden' using errcode = '42501'; end if;
  if o ->> 'payment_status' is distinct from 'paid'
     or coalesce(o -> 'metadata' ->> 'extension_id', '') !~*
       '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return jsonb_build_object('outcome', 'ignored');
  end if;
  ref := (o -> 'metadata' ->> 'extension_id')::uuid;
  select * into e from public.booking_extensions where id = ref;
  if e.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  select * into b from public.bookings where id = e.booking_id;
  perform 1 from public.listing_pricing where listing_id = b.listing_id for update;
  select * into b from public.bookings where id = b.id for update;
  select * into e from public.booking_extensions where id = ref for update;
  if e.refund_id is not null then
    select * into strict r from public.payment_refunds where id = e.refund_id;
    return jsonb_build_object('outcome', 'refund_required', 'bookingId', b.id,
      'refundId', r.id, 'paymentIntentId', r.payment_intent_id,
      'amountCents', r.amount_cents, 'refundStripeKey', r.stripe_key);
  end if;
  if e.paid_at is not null then return jsonb_build_object('outcome', 'already_applied', 'bookingId', b.id); end if;
  amount := (o ->> 'amount_total')::integer;
  if pi is null or amount is null or amount <= 0 then
    raise exception 'invalid extension payment event' using errcode = '22023';
  end if;
  mismatch := amount <> e.total_cents or e.charge_class is distinct from 'charge';
  if mismatch then
    perform public.ops_alert('extension_amount_mismatch', e.id::text, b.id,
      jsonb_build_object('extensionId', e.id, 'expectedCents', e.total_cents, 'amountCents', amount));
  else
    begin
      update public.booking_extensions set payment_intent_id = pi, charge_id = ch, paid_at = now()
       where id = e.id;
      perform public.confirm_booking_extension(e.id);
      confirmed := true;
    exception when raise_exception then
      null;
    end;
    if confirmed then
      if o ->> 'fee_cents' is not null then
        perform public.record_extra_charge_fee(pi, ch, (o ->> 'fee_cents')::integer, p_actor);
      end if;
      return jsonb_build_object('outcome', 'confirmed', 'bookingId', b.id);
    end if;
  end if;
  perform public.ledger_write(b.id, b.renter_id, 'charge', 'renter', amount,
    'extension_failed_charge:' || e.id, p_actor, ch, jsonb_build_object('extensionId', e.id));
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason, idempotency_key, extension_id, owner_cents)
  values (pi, b.id, amount, 'extension_unconfirmed', 'extension_refund:' || e.id, e.id, e.rental_cents)
  on conflict (idempotency_key) do update set idempotency_key = excluded.idempotency_key
  returning * into r;
  update public.booking_extensions set payment_intent_id = pi, charge_id = ch, refund_id = r.id,
    status = case when status = 'pending' then case when expires_at <= now() then 'expired' else 'released' end else status end,
    resolved_at = coalesce(resolved_at, now()) where id = e.id;
  insert into public.notifications (user_id, type, booking_id, payload)
  values (b.renter_id, 'booking_update', b.id,
    jsonb_build_object('event', 'extension_refunded', 'extensionId', e.id,
      'title', 'Extension not confirmed', 'body', 'Your extension couldn''t be confirmed, so we refunded you.',
      'role', 'renter', 'listingTitle', (select l.title from public.listings l where l.id = b.listing_id)));
  return jsonb_build_object('outcome', 'refund_required', 'bookingId', b.id, 'refundId', r.id,
    'paymentIntentId', pi, 'amountCents', amount, 'refundStripeKey', r.stripe_key);
end $$;
revoke all on function public.apply_extension_payment(jsonb, text) from public, anon, authenticated, service_role;
grant execute on function public.apply_extension_payment(jsonb, text) to service_role;

do $$
declare src text; fixed text;
begin
  src := pg_get_functiondef('public.record_extra_charge_fee(text,text,integer,text)'::regprocedure);
  fixed := replace(src, E'  bal public.renter_balances;\n',
    E'  bal public.renter_balances;\n  ext public.booking_extensions;\n');
  fixed := replace(fixed, 'if p_fee is null then return jsonb_build_object(''outcome'', ''ignored''); end if;',
    E'select * into ext from public.booking_extensions e\n'
    || E'   where e.status = ''confirmed'' and e.paid_at is not null\n'
    || E'     and (e.payment_intent_id = p_payment_intent or e.charge_id = p_charge_id) for update;\n'
    || E'  if ext.id is not null then\n'
    || E'    if p_charge_id is not null and ext.charge_id is not null and ext.charge_id <> p_charge_id then\n'
    || E'      raise exception ''extension charge mismatch'';\n    end if;\n'
    || E'    p_charge_id := coalesce(ext.charge_id, p_charge_id);\n'
    || E'    if p_charge_id is null then return jsonb_build_object(''outcome'', ''ignored''); end if;\n'
    || E'    update public.booking_extensions set charge_id = p_charge_id where id = ext.id;\n'
    || E'    update public.owner_transfers t set source_charge_id = p_charge_id,\n'
    || E'      status = case when t.status = ''accruing'' and public.owner_payouts_on(t.owner_id) then ''scheduled'' else t.status end\n'
    || E'      where t.booking_id = ext.booking_id and t.kind = ''extension''\n'
    || E'        and t.source_part = ''extension:'' || ext.id and t.source_charge_id is null;\n'
    || E'    if p_fee > 0 then\n'
    || E'      perform public.ledger_write(ext.booking_id, null, ''stripe_fee'', ''platform'', -p_fee,\n'
    || E'        ''stripe_fee:'' || p_charge_id, p_actor, p_charge_id);\n'
    || E'    end if;\n'
    || E'    return jsonb_build_object(''outcome'', ''recorded'', ''bookingId'', ext.booking_id);\n'
    || E'  end if;\n  '
    || 'if p_fee is null then return jsonb_build_object(''outcome'', ''ignored''); end if;');
  if fixed = src or position('ext public.booking_extensions' in fixed) = 0
     or position('e.charge_id = p_charge_id' in fixed) = 0 then
    raise exception 'record_extra_charge_fee: extension backfill patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.apply_stripe_money_event(text,text,timestamptz,jsonb)'::regprocedure);
  fixed := replace(src, 'elsif p_type = ''payment_intent.succeeded'' then',
    'elsif p_type = ''payment_intent.succeeded'' and p_object -> ''metadata'' ->> ''kind'' = ''extension'' then'
    || E'\n    result := public.record_extra_charge_fee(p_object ->> ''id'', p_object ->> ''latest_charge'', null, ''webhook'');\n  '
    || 'elsif p_type = ''payment_intent.succeeded'' then');
  if fixed = src then raise exception 'apply_stripe_money_event: extension charge patch not applied'; end if;
  execute fixed;

  src := pg_get_functiondef('public.apply_dispute_event(text,jsonb)'::regprocedure);
  fixed := replace(src, 'if bid is not null then src := ''balance''; end if;',
    'if bid is not null then src := ''balance'';'
    || E'\n        else\n'
    || E'          select e.booking_id into bid from public.booking_extensions e\n'
    || E'           where e.paid_at is not null and (e.payment_intent_id = pi or e.charge_id = ch) limit 1;\n'
    || E'          if bid is not null then src := ''extension''; end if;\n'
    || E'        end if;');
  fixed := replace(fixed,
    E'if d.booking_id is not null and not exists (select 1 from public.payment_disputes x\n'
    || E'                                                 where x.booking_id = d.booking_id and x.closed_at is null) then',
    'if d.booking_id is not null then');
  fixed := replace(fixed,
    'where o2.booking_id = d.booking_id and o2.status = ''paused'' and o2.paused_reason = ''dispute'';',
    'where o2.booking_id = d.booking_id and o2.status = ''paused'' and o2.paused_reason = ''dispute'''
    || ' and not public.owner_transfer_disputed(o2);');
  fixed := replace(fixed,
    'where o2.booking_id = d.booking_id and o2.status in (''accruing'', ''scheduled'', ''failed'');',
    'where o2.booking_id = d.booking_id and o2.status in (''accruing'', ''scheduled'', ''failed'')'
    || ' and public.owner_transfer_disputed(o2);');
  if fixed = src or position('and not public.owner_transfer_disputed(o2)' in fixed) = 0
     or position('and public.owner_transfer_disputed(o2)' in fixed) = 0 then
    raise exception 'apply_dispute_event: extension lookup patch not applied';
  end if;
  execute fixed;

  src := pg_get_functiondef('public.payout_reconcile_candidates(integer)'::regprocedure);
  fixed := replace(src, '''moneyCheckFailures'', failures',
    '''extensionsMissingCharge'', coalesce((select jsonb_agg(jsonb_build_object('
    || '''extensionId'', e.id, ''bookingId'', e.booking_id, ''paymentIntentId'', e.payment_intent_id))'
    || ' from (select * from public.booking_extensions where status = ''confirmed'' and paid_at is not null'
    || ' and payment_intent_id is not null and charge_id is null order by paid_at limit p_limit) e), ''[]''::jsonb),'
    || E'\n    ''moneyCheckFailures'', failures');
  if fixed = src then raise exception 'payout_reconcile_candidates: extension patch not applied'; end if;
  execute fixed;
end $$;

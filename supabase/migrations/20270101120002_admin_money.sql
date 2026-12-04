-- =============================================================================================
-- Phase 13g: money views, refund queueing, payout retries and notifications for the Admin portal.
-- Every RPC starts with staff_assert(). Money RPCs only decide and queue: the app layer performs the
-- real Stripe call with the returned idempotency key and records the result through the existing
-- webhook/reconciliation functions. Nobody marks a refund created or a transfer sent from here.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Read models. Stripe identifiers are masked in lists; an action returns the key the app needs.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_transactions(
  p_booking uuid default null, p_kind text default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'transactions_viewed', 'Transactions');
  lim integer;
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'transactions_viewed', 'Transactions',
    p_new => jsonb_build_object('bookingId', p_booking, 'kind', p_kind));
  select count(*)::integer into total from public.money_ledger m
   where (p_booking is null or m.booking_id = p_booking)
     and (p_kind is null or m.kind = p_kind);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', m.id, 'bookingId', m.booking_id,
    'bookingCode', (select b.public_code from public.bookings b where b.id = m.booking_id),
    'kind', m.kind, 'party', m.party, 'amountCents', m.amount_cents,
    'stripeObjectMasked', public.staff_mask_id(m.stripe_object_id),
    'actor', m.actor, 'parts', m.parts, 'createdAt', m.created_at)
    order by m.created_at desc, m.id desc), '[]'::jsonb)
    into items
    from (select * from public.money_ledger m
           where (p_booking is null or m.booking_id = p_booking)
             and (p_kind is null or m.kind = p_kind)
           order by m.created_at desc, m.id desc
           limit lim offset greatest(coalesce(p_offset, 0), 0)) m;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_transactions(uuid, text, integer, integer) from public, anon;
grant execute on function public.staff_transactions(uuid, text, integer, integer) to authenticated, service_role;

create or replace function public.staff_payouts(
  p_status text default null, p_owner uuid default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'payouts_viewed', 'Payouts');
  lim integer;
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'payouts_viewed', 'Payouts',
    p_new => jsonb_build_object('status', p_status, 'ownerId', p_owner));
  select count(*)::integer into total from public.owner_transfers t
   where (p_status is null or t.status = p_status) and (p_owner is null or t.owner_id = p_owner);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', t.id, 'publicCode', t.public_code, 'bookingId', t.booking_id,
    'ownerId', t.owner_id, 'ownerName', public.dashboard_person_name(t.owner_id),
    'kind', t.kind, 'status', t.status, 'amountCents', t.amount_cents,
    'grossCents', t.gross_cents, 'feeCents', t.stripe_fee_cents, 'deductedCents', t.deducted_cents,
    'stripeTransferMasked', public.staff_mask_id(t.stripe_transfer_id),
    'lastError', t.last_error, 'attempts', t.attempts,
    'eligibleAt', t.eligible_at, 'nextAttemptAt', t.next_attempt_at, 'createdAt', t.created_at)
    order by t.eligible_at desc), '[]'::jsonb)
    into items
    from (select * from public.owner_transfers t
           where (p_status is null or t.status = p_status) and (p_owner is null or t.owner_id = p_owner)
           order by t.eligible_at desc
           limit lim offset greatest(coalesce(p_offset, 0), 0)) t;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_payouts(text, uuid, integer, integer) from public, anon;
grant execute on function public.staff_payouts(text, uuid, integer, integer) to authenticated, service_role;

create or replace function public.staff_refunds(
  p_status text default null, p_booking uuid default null,
  p_limit integer default null, p_offset integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'refunds_viewed', 'Refunds');
  lim integer;
  total integer;
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'refunds_viewed', 'Refunds',
    p_new => jsonb_build_object('status', p_status, 'bookingId', p_booking));
  select count(*)::integer into total from public.payment_refunds r
   where (p_status is null or r.status = p_status) and (p_booking is null or r.booking_id = p_booking);
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', r.id, 'publicCode', r.public_code, 'bookingId', r.booking_id,
    'bookingCode', (select b.public_code from public.bookings b where b.id = r.booking_id),
    'paymentIntentMasked', public.staff_mask_id(r.payment_intent_id),
    'amountCents', r.amount_cents, 'reason', r.reason, 'status', r.status,
    'stripeRefundMasked', public.staff_mask_id(r.stripe_refund_id),
    'idempotencyKey', r.idempotency_key, 'stripeKey', r.stripe_key,
    'attempts', r.attempts, 'lastError', r.last_error, 'createdAt', r.created_at)
    order by r.created_at desc), '[]'::jsonb)
    into items
    from (select * from public.payment_refunds r
           where (p_status is null or r.status = p_status) and (p_booking is null or r.booking_id = p_booking)
           order by r.created_at desc
           limit lim offset greatest(coalesce(p_offset, 0), 0)) r;
  return jsonb_build_object('ok', true, 'total', total, 'items', items);
end $$;
revoke all on function public.staff_refunds(text, uuid, integer, integer) from public, anon;
grant execute on function public.staff_refunds(text, uuid, integer, integer) to authenticated, service_role;

create or replace function public.staff_money_notifications(p_limit integer default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'money_notifications_viewed', 'Notifications');
  lim integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  lim := public.admin_page_size(p_limit);
  perform public.write_admin_audit((authz ->> 'staff')::uuid, 'money_notifications_viewed', 'Notifications');
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', e.id, 'kind', e.kind, 'status', e.status,
      'toMasked', public.staff_mask_email(u.email), 'firstName', p.first_name,
      'reason', e.payload ->> 'reason', 'createdAt', e.created_at)
      order by e.created_at desc)
      from (select * from public.notification_emails e
             where e.kind in ('payment_refunded', 'payouts_disabled', 'payout_setup')
             order by e.created_at desc limit lim) e
      left join public.profiles p on p.id = coalesce(e.recipient_id,
        case when e.recipient_role = 'renter' then (select b.renter_id from public.bookings b where b.id = e.booking_id)
             else (select b.owner_id from public.bookings b where b.id = e.booking_id) end)
      left join auth.users u on u.id = p.id), '[]'::jsonb));
end $$;
revoke all on function public.staff_money_notifications(integer) from public, anon;
grant execute on function public.staff_money_notifications(integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Payout retry. The app claims the failed transfer again; no transfer result is invented here.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_payout_retry(p_transfer uuid, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'payout_retried', 'Payouts');
  actor uuid := (authz ->> 'staff')::uuid;
  t public.owner_transfers;
  max_attempts integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into t from public.owner_transfers where id = p_transfer for update;
  if t.id is null or t.status <> 'failed'
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'payout', p_transfer::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_retry');
  end if;
  if not public.owner_payouts_on(t.owner_id) then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'payout', p_transfer::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'payouts_disabled');
  end if;
  select c.payout_max_attempts into max_attempts from public.platform_config c limit 1;
  if t.attempts >= max_attempts then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'payout', p_transfer::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'retry_limit');
  end if;
  update public.owner_transfers
     set next_attempt_at = now(), updated_at = now()
   where id = t.id;
  perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'payout', p_transfer::text,
    jsonb_build_object('nextAttemptAt', t.next_attempt_at, 'lastError', t.last_error),
    jsonb_build_object('nextAttemptAt', now(), 'queuedBy', actor), btrim(p_reason));
  return jsonb_build_object('ok', true, 'transferId', t.id, 'status', 'failed', 'nextAttemptAt', now());
end $$;
revoke all on function public.staff_payout_retry(uuid, text, text) from public, anon;
grant execute on function public.staff_payout_retry(uuid, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Refund queueing. Limits are decided by staff_authorize_refund; over-limit requests become
-- approval requests and move no money. The returned stripeKey is the app's idempotency key.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_queue_refund(
  p_booking uuid, p_amount integer, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'refund_queued', 'Refunds');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  pay public.booking_payments;
  room integer;
  allowed jsonb;
  queued integer;
  r public.payment_refunds;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking;
  select * into pay from public.booking_payments where booking_id = p_booking;
  if b.id is null or pay.payment_intent_id is null or pay.status <> 'paid'
     or coalesce(p_amount, 0) <= 0
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'refund_queued', 'Refunds', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  select pay.amount_cents - coalesce(sum(x.amount_cents), 0) into room
    from public.payment_refunds x
   where x.booking_id = b.id and x.payment_intent_id = pay.payment_intent_id;
  if p_amount > room then
    perform public.write_admin_audit(actor, 'refund_queued', 'Refunds', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'no_room');
  end if;

  allowed := public.staff_authorize_refund(p_amount, 'booking', p_booking::text, btrim(p_reason));
  if not (allowed ->> 'ok')::boolean then
    perform public.write_admin_audit(actor, 'refund_queued', 'Refunds', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'refused');
    return allowed;
  end if;

  queued := public.booking_queue_refund(b, p_amount, 'support', false, 0,
    jsonb_build_object('reason', btrim(p_reason), 'codeVerified', true, 'requestedBy', actor));
  if queued <= 0 then
    perform public.write_admin_audit(actor, 'refund_queued', 'Refunds', 'booking', p_booking::text,
      p_reason => p_reason, p_result => 'failed');
    return jsonb_build_object('ok', false, 'code', 'already_queued');
  end if;
  select * into r from public.payment_refunds x
   where x.booking_id = b.id and x.reason = 'support' order by x.created_at desc limit 1;
  perform public.write_admin_audit(actor, 'refund_queued', 'Refunds', 'refund', r.id::text,
    null, jsonb_build_object('refundId', r.id, 'amountCents', queued, 'status', 'pending'), btrim(p_reason));
  return jsonb_build_object('ok', true, 'refundId', r.id, 'publicCode', r.public_code,
    'amountCents', queued, 'status', 'pending', 'paymentIntentId', pay.payment_intent_id,
    'idempotencyKey', r.idempotency_key, 'stripeKey', r.stripe_key);
end $$;
revoke all on function public.staff_queue_refund(uuid, integer, text, text) from public, anon;
grant execute on function public.staff_queue_refund(uuid, integer, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Approvals. A super admin decides once; an approved money request only queues the refund.
-- ---------------------------------------------------------------------------------------------
create or replace function public.staff_decide_money_approval(
  p_request uuid, p_approve boolean, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'money_approval_decided', 'Approvals');
  actor uuid := (authz ->> 'staff')::uuid;
  r public.approval_requests;
  target_booking uuid;
  pay public.booking_payments;
  room integer;
  refund_reason text;
  decided jsonb;
  queued integer;
  refund public.payment_refunds;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000
     or btrim(coalesce(p_code, '')) = '' then
    perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
      p_request::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;
  select * into r from public.approval_requests where id = p_request for update;
  if r.id is null or r.status <> 'pending' then
    perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
      p_request::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_pending');
  end if;

  refund_reason := case r.kind when 'dispute_payout' then 'support_dispute'
                               when 'refund' then 'support_approved' else null end;
  if r.kind in ('refund', 'dispute_payout') then
    if r.kind = 'refund' then
      begin target_booking := r.entity_id::uuid; exception when others then target_booking := null; end;
    else
      begin
        select d.booking_id into target_booking from public.disputes d
         where d.id = r.entity_id::uuid;
      exception when others then target_booking := null; end;
    end if;
    select * into pay from public.booking_payments p where p.booking_id = target_booking;
    select pay.amount_cents - coalesce(sum(x.amount_cents), 0) into room
      from public.payment_refunds x
     where x.booking_id = target_booking and x.payment_intent_id = pay.payment_intent_id;
    if target_booking is null or pay.payment_intent_id is null or pay.status <> 'paid'
       or coalesce(r.requested_cents, 0) <= 0 or r.requested_cents > room then
      perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
        p_request::text, p_reason => p_reason, p_result => 'refused');
      return jsonb_build_object('ok', false, 'code', 'invalid_money_request');
    end if;
  end if;

  decided := public.staff_decide_approval(p_request, p_approve, btrim(p_reason));
  if not (decided ->> 'ok')::boolean then
    perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
      p_request::text, p_reason => p_reason, p_result => 'refused');
    return decided;
  end if;
  if p_approve and refund_reason is not null then
    queued := public.booking_queue_refund(
      (select x from public.bookings x where x.id = target_booking), r.requested_cents, refund_reason, false, 0,
      jsonb_build_object('approvalRequestId', r.id, 'reason', btrim(p_reason), 'approvedBy', actor));
    if queued <= 0 then
      perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
        p_request::text, p_reason => p_reason, p_result => 'failed');
      return jsonb_build_object('ok', false, 'code', 'queue_failed', 'status', 'approved');
    end if;
    select * into refund from public.payment_refunds x
     where x.booking_id = target_booking and x.reason = refund_reason order by x.created_at desc limit 1;
  end if;
  perform public.write_admin_audit(actor, 'money_approval_decided', 'Approvals', 'approval_request',
    p_request::text, jsonb_build_object('status', 'pending'),
    jsonb_build_object('status', decided ->> 'status', 'refundId', refund.id), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', decided ->> 'status', 'refundId', refund.id,
                            'publicCode', refund.public_code, 'amountCents', coalesce(queued, 0));
end $$;
revoke all on function public.staff_decide_money_approval(uuid, boolean, text, text) from public, anon;
grant execute on function public.staff_decide_money_approval(uuid, boolean, text, text) to authenticated, service_role;

-- Owners who cannot pay out yet get a setup reminder; nothing is sent from the database.
create or replace function public.staff_payout_reminder(p_owner uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'payout_reminder_queued', 'Notifications');
  actor uuid := (authz ->> 'staff')::uuid;
  eid uuid;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not exists (select 1 from public.profiles where id = p_owner)
     or public.owner_payouts_on(p_owner)
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'payout_reminder_queued', 'Notifications', 'owner', p_owner::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_request');
  end if;
  insert into public.notification_emails (recipient_id, recipient_role, kind, payload)
  values (p_owner, 'owner', 'payout_setup',
          jsonb_build_object('reason', btrim(p_reason), 'queuedBy', actor))
  returning id into eid;
  perform public.write_admin_audit(actor, 'payout_reminder_queued', 'Notifications', 'notification_email',
    eid::text, null, jsonb_build_object('ownerId', p_owner, 'kind', 'payout_setup'), btrim(p_reason));
  return jsonb_build_object('ok', true, 'id', eid, 'kind', 'payout_setup');
end $$;
revoke all on function public.staff_payout_reminder(uuid, text) from public, anon;
grant execute on function public.staff_payout_reminder(uuid, text) to authenticated, service_role;

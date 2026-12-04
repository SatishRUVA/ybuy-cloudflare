-- =============================================================================================
-- Money module staff contracts for the Admin portal.
-- Every RPC starts with staff_assert(), is SECURITY DEFINER, returns camelCase JSON and refuses
-- with {ok:false,code:...} after an audit row. Lists mask provider identifiers and never expose
-- raw contact details. Money comes from ledger/payment rows and config; the only client-supplied
-- amount is a validated refund request. No Stripe success is simulated here.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Transactions: append-only ledger rows with a stable derived reference and masked provider id.
-- ---------------------------------------------------------------------------------------------
create function public.staff_transactions(p_query text, p_limit integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'transactions_viewed', 'Transactions');
  actor uuid := (authz ->> 'staff')::uuid;
  lim integer := public.admin_page_size(p_limit);
  pattern text := '%' || lower(coalesce(btrim(p_query), '')) || '%';
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'transactions_viewed', 'Transactions',
    p_new => jsonb_build_object('query', p_query, 'limit', p_limit));

  with base as (
    select m.id,
           'TX-' || upper(substr(md5(m.id::text), 1, 6)) as public_code,
           b.public_code as booking_code,
           m.kind,
           m.party,
           m.amount_cents,
           case
             when m.kind = 'charge' then (
               select p.status from public.booking_payments p
                where 'charge:' || p.payment_intent_id = m.idempotency_key)
             when m.kind = 'refund' then (
               select r.status from public.payment_refunds r
                where 'refund:' || r.id = m.idempotency_key)
             when m.kind = 'transfer' then (
               select t.status from public.owner_transfers t
                where 'transfer:' || t.id = m.idempotency_key)
             else 'recorded'
           end as status,
           public.staff_mask_id(m.stripe_object_id) as stripe_masked,
           m.created_at
      from public.money_ledger m
      left join public.bookings b on b.id = m.booking_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', q.id, 'publicCode', q.public_code, 'kind', q.kind,
           'bookingCode', q.booking_code, 'amountCents', q.amount_cents,
           'status', q.status, 'stripeIdMasked', q.stripe_masked,
           'createdAt', q.created_at, 'party', q.party)
           order by q.created_at desc, q.id desc), '[]'::jsonb)
    into items
    from (
      select * from base
       where coalesce(btrim(p_query), '') = ''
          or lower(public_code) like pattern
          or lower(coalesce(booking_code, '')) like pattern
          or lower(party) like pattern
          or lower(coalesce(stripe_masked, '')) like pattern
       order by created_at desc, id desc
       limit lim
    ) q;
  return jsonb_build_object('items', items);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Payouts: failed/held/scheduled owner transfers. A retry only schedules another claim.
-- ---------------------------------------------------------------------------------------------
create function public.staff_payouts_portal(p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'payouts_viewed', 'Payouts');
  actor uuid := (authz ->> 'staff')::uuid;
  all_statuses boolean := p_status is null or btrim(p_status) in ('', 'all');
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'payouts_viewed', 'Payouts',
    p_new => jsonb_build_object('status', p_status));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', t.id, 'publicCode', t.public_code,
           'ownerName', public.dashboard_person_name(t.owner_id),
           'amountCents', t.amount_cents, 'status', t.status,
           'failureReason', t.last_error, 'eligibleAt', t.eligible_at,
           'stripeTransferIdMasked', public.staff_mask_id(t.stripe_transfer_id))
           order by t.eligible_at desc, t.id desc), '[]'::jsonb)
    into items
    from public.owner_transfers t
   where all_statuses or t.status = p_status;
  return jsonb_build_object('items', items);
end $$;

create function public.staff_payout_retry(p_transfer uuid, p_reason text, p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'payout_retried', 'Payouts');
  actor uuid := (authz ->> 'staff')::uuid;
  t public.owner_transfers;
  max_attempts integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not public.staff_reason_code_ok(actor, 'payout_retried', 'Payouts', p_reason, p_code,
                                     p_transfer::text) then
    return jsonb_build_object('ok', false, 'code', 'reason_or_code_required');
  end if;

  select * into t from public.owner_transfers where id = p_transfer for update;
  if t.id is null or t.status <> 'failed' then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'transfer',
      p_transfer::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_failed');
  end if;
  if not public.owner_payouts_on(t.owner_id) then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'transfer',
      p_transfer::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'payouts_disabled');
  end if;
  select c.payout_max_attempts into max_attempts from public.platform_config c limit 1;
  if t.attempts >= max_attempts then
    perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'transfer',
      p_transfer::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'retry_limit');
  end if;

  -- Failed stays failed until the payments service claims it again; no transfer id or paid
  -- status is written here.
  update public.owner_transfers
     set next_attempt_at = now(), updated_at = now()
   where id = t.id;
  perform public.write_admin_audit(actor, 'payout_retried', 'Payouts', 'transfer', t.id::text,
    jsonb_build_object('nextAttemptAt', t.next_attempt_at),
    jsonb_build_object('nextAttemptAt', now(), 'code', btrim(p_code)), btrim(p_reason));
  return jsonb_build_object('ok', true, 'status', 'scheduled');
end $$;

-- ---------------------------------------------------------------------------------------------
-- Refunds: the limit decision is delegated to staff_authorize_refund; queueing reuses the
-- existing business function. Approval requests are linked through the refund's parts payload.
-- ---------------------------------------------------------------------------------------------
create function public.staff_refunds_portal(p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'refunds_viewed', 'Refunds');
  actor uuid := (authz ->> 'staff')::uuid;
  all_statuses boolean := p_status is null or btrim(p_status) in ('', 'all');
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'refunds_viewed', 'Refunds',
    p_new => jsonb_build_object('status', p_status));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', r.id, 'publicCode', r.public_code,
           'bookingCode', b.public_code, 'amountCents', r.amount_cents,
           'status', r.status, 'cardLast4', pay.card_last4,
           'reason', r.reason, 'createdAt', r.created_at,
           'approvalRequestId', nullif(r.parts ->> 'approvalRequestId', '')::uuid)
           order by r.created_at desc, r.id desc), '[]'::jsonb)
    into items
    from public.payment_refunds r
    left join public.bookings b on b.id = r.booking_id
    left join public.booking_payments pay on pay.booking_id = r.booking_id
   where all_statuses or r.status = p_status;
  return jsonb_build_object('items', items);
end $$;

create function public.staff_refund_request(p_booking uuid, p_cents integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'refund_requested', 'Refunds');
  actor uuid := (authz ->> 'staff')::uuid;
  b public.bookings;
  pay public.booking_payments;
  room integer;
  allowed jsonb;
  queued integer;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  select * into b from public.bookings where id = p_booking;
  select * into pay from public.booking_payments where booking_id = p_booking;
  if b.id is null or pay.payment_intent_id is null or pay.status <> 'paid'
     or p_cents is null or p_cents <= 0
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'refund_requested', 'Refunds', 'booking',
      p_booking::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_refund_request');
  end if;

  select pay.amount_cents - coalesce(sum(x.amount_cents), 0) into room
    from public.payment_refunds x
   where x.booking_id = b.id and x.payment_intent_id = pay.payment_intent_id;
  if p_cents > room then
    perform public.write_admin_audit(actor, 'refund_requested', 'Refunds', 'booking',
      p_booking::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'no_refund_room');
  end if;

  allowed := public.staff_authorize_refund(p_cents, 'booking', p_booking::text, btrim(p_reason));
  if not (allowed ->> 'ok')::boolean then
    if allowed ->> 'code' = 'needs_approval' then
      return jsonb_build_object('ok', true, 'allowed', false,
                                'needsApproval', true, 'requestId', allowed -> 'requestId');
    end if;
    return allowed;
  end if;

  queued := public.booking_queue_refund(b, p_cents, 'support', false, 0,
    jsonb_build_object('reason', btrim(p_reason), 'requestedBy', actor));
  if queued <= 0 then
    perform public.write_admin_audit(actor, 'refund_requested', 'Refunds', 'booking',
      p_booking::text, p_reason => p_reason, p_result => 'failed');
    return jsonb_build_object('ok', false, 'code', 'already_queued');
  end if;
  perform public.write_admin_audit(actor, 'refund_requested', 'Refunds', 'booking',
    p_booking::text, null, jsonb_build_object('cents', queued, 'allowed', true), btrim(p_reason));
  return jsonb_build_object('ok', true, 'allowed', true);
end $$;

-- A provider result is only recorded after the caller supplies the real Stripe refund id.
create function public.staff_refund_mark(p_refund uuid, p_state text, p_provider_id text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(true, 'refund_marked', 'Refunds');
  actor uuid := (authz ->> 'staff')::uuid;
  r public.payment_refunds;
  state_ok boolean := p_state in ('created', 'succeeded', 'failed');
  provider_ok boolean := coalesce(p_provider_id, '') ~ '^re_[A-Za-z0-9_]+$';
  succeeded boolean := p_state in ('created', 'succeeded');
  old_claims text;
  result jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  if not state_ok or not provider_ok
     or char_length(btrim(coalesce(p_reason, ''))) not between 3 and 1000 then
    perform public.write_admin_audit(actor, 'refund_marked', 'Refunds', 'refund',
      p_refund::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_refund_result');
  end if;

  select * into r from public.payment_refunds where id = p_refund for update;
  if r.id is null then
    perform public.write_admin_audit(actor, 'refund_marked', 'Refunds', 'refund',
      p_refund::text, p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'not_found');
  end if;
  if r.status <> 'pending' then
    perform public.write_admin_audit(actor, 'refund_marked', 'Refunds', 'refund', r.id::text,
      p_reason => p_reason, p_result => 'refused');
    return jsonb_build_object('ok', false, 'code', 'invalid_transition');
  end if;

  old_claims := coalesce(current_setting('request.jwt.claims', true), '');
  perform set_config('request.jwt.claims', '{"role":"service_role"}', false);
  begin
    result := public.record_refund_result_by_id(r.id, btrim(p_provider_id), succeeded,
                                                case when succeeded then null else btrim(p_reason) end);
  exception when others then
    perform set_config('request.jwt.claims', old_claims, false);
    raise;
  end;
  perform set_config('request.jwt.claims', old_claims, false);

  perform public.write_admin_audit(actor, 'refund_marked', 'Refunds', 'refund', r.id::text,
    jsonb_build_object('status', r.status),
    jsonb_build_object('state', p_state, 'providerIdMasked', public.staff_mask_id(p_provider_id)),
    btrim(p_reason), case when result ->> 'outcome' = 'created' then 'ok' else 'failed' end);
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Delivery notifications: recipient is masked; no provider key or raw address is returned.
-- ---------------------------------------------------------------------------------------------
create function public.staff_notifications(p_status text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  authz jsonb := public.staff_assert(false, 'notifications_viewed', 'Notifications');
  actor uuid := (authz ->> 'staff')::uuid;
  all_statuses boolean := p_status is null or btrim(p_status) in ('', 'all');
  items jsonb;
begin
  if not (authz ->> 'ok')::boolean then return authz; end if;
  perform public.write_admin_audit(actor, 'notifications_viewed', 'Notifications',
    p_new => jsonb_build_object('status', p_status));

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'kind', e.kind,
           'recipient', coalesce(public.staff_mask_email(u.email), e.recipient_role),
           'status', e.status, 'attempts', e.attempts,
           'lastError', e.last_error, 'createdAt', e.created_at)
           order by e.created_at desc, e.id desc), '[]'::jsonb)
    into items
    from public.notification_emails e
    left join public.profiles p on p.id = coalesce(e.recipient_id,
      case when e.recipient_role = 'renter'
           then (select b.renter_id from public.bookings b where b.id = e.booking_id)
           else (select b.owner_id from public.bookings b where b.id = e.booking_id) end)
    left join auth.users u on u.id = p.id
   where all_statuses or e.status = p_status;
  return jsonb_build_object('items', items);
end $$;

revoke all on function public.staff_transactions(text, integer) from public, anon, authenticated;
revoke all on function public.staff_payouts_portal(text) from public, anon, authenticated;
revoke all on function public.staff_payout_retry(uuid, text, text) from public, anon, authenticated;
revoke all on function public.staff_refunds_portal(text) from public, anon, authenticated;
revoke all on function public.staff_refund_request(uuid, integer, text) from public, anon, authenticated;
revoke all on function public.staff_refund_mark(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.staff_notifications(text) from public, anon, authenticated;

grant execute on function public.staff_transactions(text, integer) to authenticated, service_role;
grant execute on function public.staff_payouts_portal(text) to authenticated, service_role;
grant execute on function public.staff_payout_retry(uuid, text, text) to authenticated, service_role;
grant execute on function public.staff_refunds_portal(text) to authenticated, service_role;
grant execute on function public.staff_refund_request(uuid, integer, text) to authenticated, service_role;
grant execute on function public.staff_refund_mark(uuid, text, text, text) to authenticated, service_role;
grant execute on function public.staff_notifications(text) to authenticated, service_role;

comment on function public.staff_transactions(text, integer) is
  'Read-only money ledger view; provider ids are masked and no ledger row can be edited here.';
comment on function public.staff_payout_retry(uuid, text, text) is
  'Schedules another claim for a failed transfer; never marks a transfer paid.';
comment on function public.staff_refund_request(uuid, integer, text) is
  'Delegates the refund limit to staff_authorize_refund and queues through booking_queue_refund.';
comment on function public.staff_refund_mark(uuid, text, text, text) is
  'Records a real Stripe refund result through the existing result function; provider id required.';

-- =============================================================================================
-- Phase 9a: money ledger, multiple refunds per payment, Stripe fee capture, owner transfers,
-- owner deductions, payout accrual and reconciliation inputs.
--
-- Amounts are integer cents. money_ledger records every movement of the platform's Stripe
-- balance per booking (+ in, - out); owner_deduction rows are memos (no cash) and are excluded
-- from the cash sums. booking_money_check(b) compares the ledger with the payment state:
--   charged - refunded - stripe_fees = owner_transferred + owner_pending + platform_retained.
-- Only the service role calls these functions; owners read their own transfers and deductions.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- Config
-- ---------------------------------------------------------------------------------------------
alter table public.platform_config
  add column payout_delay_hours integer not null default 0 check (payout_delay_hours between 0 and 168),
  add column payout_max_attempts integer not null default 5 check (payout_max_attempts between 1 and 20),
  add column payout_retry_minutes integer not null default 30 check (payout_retry_minutes between 1 and 1440),
  add column payout_reconcile_after_minutes integer not null default 10
    check (payout_reconcile_after_minutes between 1 and 1440),
  add column ops_alert_email text check (ops_alert_email is null or ops_alert_email ~ '^[^@\s]+@[^@\s]+$');

comment on column public.platform_config.payout_delay_hours is
  'Extra buffer after review_ends_at before a rental share is due.';
comment on column public.platform_config.ops_alert_email is
  'Payout failures, unknown refunds, money check failures. Null = in-app ops_alerts only.';

-- ---------------------------------------------------------------------------------------------
-- Ledger (append-only)
-- ---------------------------------------------------------------------------------------------
create table public.money_ledger (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid references public.bookings (id) on delete restrict,
  user_id uuid references public.profiles (id) on delete restrict,
  kind text not null check (kind in ('charge', 'refund', 'stripe_fee', 'hold_capture', 'fee_charge',
    'balance_payment', 'transfer', 'transfer_reversal', 'owner_deduction', 'waiver_payout',
    'dispute_withdrawn', 'dispute_reinstated')),
  party text not null check (party in ('renter', 'owner', 'platform')),
  amount_cents integer not null,
  parts jsonb not null default '{}'::jsonb,
  stripe_object_id text,
  idempotency_key text not null unique,
  actor text not null check (actor in ('webhook', 'cron', 'support', 'system') or actor ~ '^user:[0-9a-f-]{36}$'),
  created_at timestamptz not null default now()
);
create index money_ledger_booking_idx on public.money_ledger (booking_id);

create function public.money_ledger_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'money_ledger is append-only' using errcode = 'check_violation';
end;
$$;
create trigger money_ledger_no_update before update or delete on public.money_ledger
  for each row execute function public.money_ledger_immutable();
create trigger money_ledger_no_truncate before truncate on public.money_ledger
  for each statement execute function public.money_ledger_immutable();

-- One row per movement; a repeated key is a no-op. Returns true when the row was written.
create function public.ledger_write(
  p_booking uuid, p_user uuid, p_kind text, p_party text, p_amount integer, p_key text,
  p_actor text, p_stripe_object text default null, p_parts jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  insert into public.money_ledger (booking_id, user_id, kind, party, amount_cents, parts, stripe_object_id,
                                   idempotency_key, actor)
  values (p_booking, p_user, p_kind, p_party, p_amount, coalesce(p_parts, '{}'::jsonb), p_stripe_object,
          p_key, coalesce(p_actor, 'system'))
  on conflict (idempotency_key) do nothing;
  return found;
end;
$$;

-- In-app ops log (emailed in 9d when ops_alert_email is set).
create table public.ops_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('payout_failed', 'unknown_refund', 'refund_mismatch', 'refund_failed',
                                     'money_check_failed', 'transfer_unmatched')),
  ref text not null,
  booking_id uuid references public.bookings (id) on delete set null,
  detail jsonb not null default '{}'::jsonb,
  emailed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (kind, ref)
);

create function public.ops_alert(p_kind text, p_ref text, p_booking uuid, p_detail jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.ops_alerts (kind, ref, booking_id, detail) values (p_kind, p_ref, p_booking, p_detail)
  on conflict (kind, ref) do nothing;
$$;

-- ---------------------------------------------------------------------------------------------
-- booking_payments: charge, Stripe fee, refunded total
-- ---------------------------------------------------------------------------------------------
alter table public.booking_payments
  add column charge_id text unique check (charge_id is null or charge_id ~ '^(ch|py)_'),
  add column stripe_fee_cents integer check (stripe_fee_cents >= 0),
  add column refunded_cents integer not null default 0 check (refunded_cents >= 0),
  add constraint booking_payments_refund_cap check (refunded_cents <= amount_cents);

-- The checkout charge enters the ledger when the payment is recorded.
create function public.booking_payments_ledger()
returns trigger language plpgsql security definer set search_path = '' as $$
declare renter uuid;
begin
  if new.payment_intent_id is not null and new.status <> 'unpaid'
     and (tg_op = 'INSERT' or old.status = 'unpaid' or old.payment_intent_id is null) then
    select b.renter_id into renter from public.bookings b where b.id = new.booking_id;
    perform public.ledger_write(new.booking_id, renter, 'charge', 'renter', new.amount_cents,
                                'charge:' || new.payment_intent_id, 'webhook', new.payment_intent_id);
  end if;
  return new;
end;
$$;
create trigger booking_payments_ledger after insert or update of status, payment_intent_id
  on public.booking_payments for each row execute function public.booking_payments_ledger();

-- ---------------------------------------------------------------------------------------------
-- payment_refunds: many per payment, one per reason
-- ---------------------------------------------------------------------------------------------
alter table public.payment_refunds drop constraint payment_refunds_pkey;
alter table public.payment_refunds
  add column id uuid not null default gen_random_uuid() primary key,
  add column idempotency_key text,
  add column parts jsonb not null default '{}'::jsonb,
  add column owner_cents integer not null default 0 check (owner_cents >= 0),
  add column actor text not null default 'system',
  -- Stripe idempotency key. Rows from before this migration keep the key they were (maybe) already
  -- sent with, refund:<payment intent>; new rows use refund:<row id>.
  add column stripe_key text;
alter table public.payment_refunds drop constraint if exists payment_refunds_status_check;
alter table public.payment_refunds add constraint payment_refunds_status_check
  check (status in ('pending', 'created', 'failed'));
create index payment_refunds_pi_idx on public.payment_refunds (payment_intent_id);

-- Late payments (several payment intents on one booking) keep one row per payment intent.
create function public.payment_refund_key(p_booking uuid, p_reason text, p_pi text)
returns text language sql immutable set search_path = '' as $$
  select 'refund:' || p_booking || ':' || p_reason
         || case when p_reason in ('amount_mismatch', 'duplicate_payment', 'booking_not_pending')
                 then ':' || p_pi else '' end;
$$;

update public.payment_refunds r
   set idempotency_key = public.payment_refund_key(r.booking_id, r.reason, r.payment_intent_id),
       stripe_key = 'refund:' || r.payment_intent_id,
       owner_cents = coalesce((
         select least(p.owner_share_cents, case
                  when r.reason in ('owner_no_show', 'amount_mismatch', 'duplicate_payment', 'booking_not_pending')
                    then p.owner_share_cents
                  when r.reason = 'renter_no_show'
                    then b.installation_cents + coalesce(public.booking_return_leg_fee_cents(b), 0)
                  when r.reason = 'owner_missed_return'
                    then coalesce(public.booking_return_leg_fee_cents(b), 0)
                  else 0 end)
           from public.booking_payments p join public.bookings b on b.id = p.booking_id
          where p.booking_id = r.booking_id), 0);

create function public.payment_refunds_defaults()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.idempotency_key := coalesce(new.idempotency_key,
                                  public.payment_refund_key(new.booking_id, new.reason, new.payment_intent_id));
  new.stripe_key := coalesce(new.stripe_key, 'refund:' || new.id);
  return new;
end;
$$;
create trigger payment_refunds_defaults before insert on public.payment_refunds
  for each row execute function public.payment_refunds_defaults();

alter table public.payment_refunds alter column idempotency_key set not null;
alter table public.payment_refunds add constraint payment_refunds_idempotency_key_key unique (idempotency_key);
alter table public.payment_refunds alter column stripe_key set not null;
alter table public.payment_refunds add constraint payment_refunds_stripe_key_key unique (stripe_key);

update public.booking_payments p
   set refunded_cents = least(p.amount_cents, coalesce((select sum(r.amount_cents) from public.payment_refunds r
                                                        where r.booking_id = p.booking_id and r.status = 'created'
                                                          and r.payment_intent_id = p.payment_intent_id), 0));

-- Original owner share minus the owner parts of every queued or sent refund.
create function public.booking_owner_net_cents(b public.bookings)
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, p.owner_share_cents - coalesce((select sum(r.owner_cents) from public.payment_refunds r
                                                     where r.booking_id = b.id), 0))::integer
    from public.booking_payments p where p.booking_id = b.id;
$$;

-- Queues a refund once per reason. Total refunds never exceed the charge; the owner part never
-- exceeds the owner's remaining share. p_owner_cents null = derived from the reason.
drop function public.booking_queue_refund(public.bookings, integer, text, boolean);
create function public.booking_queue_refund(b public.bookings, p_amount integer, p_reason text, p_full boolean,
                                            p_owner_cents integer default null, p_parts jsonb default '{}'::jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  pay public.booking_payments;
  queued integer;
  room integer;
  owner_part integer;
begin
  select * into pay from public.booking_payments p where p.booking_id = b.id for update;
  if pay.payment_intent_id is null or pay.status <> 'paid' or coalesce(p_amount, 0) <= 0 then
    return 0;
  end if;
  select pay.amount_cents - coalesce(sum(r.amount_cents), 0) into room
    from public.payment_refunds r where r.booking_id = b.id and r.payment_intent_id = pay.payment_intent_id;
  queued := least(p_amount, room);
  if queued <= 0 then return 0; end if;
  owner_part := least(coalesce(p_owner_cents, case
                  when p_full then pay.owner_share_cents
                  when p_reason = 'renter_no_show'
                    then b.installation_cents + coalesce(public.booking_return_leg_fee_cents(b), 0)
                  when p_reason = 'owner_missed_return' then coalesce(public.booking_return_leg_fee_cents(b), 0)
                  else 0 end), public.booking_owner_net_cents(b), queued);
  insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason, owner_cents, parts)
  values (pay.payment_intent_id, b.id, queued, p_reason, greatest(owner_part, 0), coalesce(p_parts, '{}'::jsonb))
  on conflict (idempotency_key) do nothing;
  if not found then return 0; end if;
  if p_full then
    update public.booking_payments
       set status = 'refund_pending', transfer_status = 'not_due', updated_at = now()
     where booking_id = b.id;
  end if;
  insert into public.notification_emails (booking_id, kind, recipient_role)
  values (b.id, 'payment_refunded', 'renter') on conflict do nothing;
  return queued;
end;
$$;

-- Applies a Stripe refund result to one row. A success is counted once (ledger + refunded_cents).
create function public.payment_refund_succeeded(r public.payment_refunds, p_refund_id text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare renter uuid;
begin
  update public.payment_refunds
     set status = 'created', stripe_refund_id = coalesce(p_refund_id, stripe_refund_id), last_error = null,
         updated_at = now()
   where id = r.id and status <> 'created';
  if not found then return; end if;
  select b.renter_id into renter from public.bookings b where b.id = r.booking_id;
  perform public.ledger_write(r.booking_id, renter, 'refund', 'renter', -r.amount_cents,
                              'refund:' || r.id, p_actor, coalesce(p_refund_id, r.stripe_refund_id),
                              r.parts || jsonb_build_object('reason', r.reason, 'ownerCents', r.owner_cents));
  update public.booking_payments
     set refunded_cents = least(amount_cents, refunded_cents + r.amount_cents),
         status = case when status = 'refund_pending' then 'refunded' else status end,
         updated_at = now()
   where booking_id = r.booking_id and payment_intent_id = r.payment_intent_id;
end;
$$;

create function public.record_refund_result_by_id(
  p_refund uuid, p_refund_id text, p_ok boolean, p_error text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare r public.payment_refunds;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into r from public.payment_refunds x where x.id = p_refund for update;
  if r.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if r.status = 'created' then return jsonb_build_object('outcome', 'already_applied'); end if;
  update public.payment_refunds set attempts = attempts + 1, updated_at = now() where id = r.id;
  if p_ok then
    perform public.payment_refund_succeeded(r, p_refund_id, 'cron');
    return jsonb_build_object('outcome', 'created');
  end if;
  update public.payment_refunds
     set status = 'failed', stripe_refund_id = coalesce(p_refund_id, stripe_refund_id), last_error = left(p_error, 500)
   where id = r.id;
  return jsonb_build_object('outcome', 'failed');
end;
$$;

-- Phase 4b signature, kept for callers keyed by payment intent: the oldest open row.
create or replace function public.record_refund_result(
  p_payment_intent text, p_refund_id text, p_ok boolean, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare target uuid;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select r.id into target from public.payment_refunds r
   where r.payment_intent_id = p_payment_intent and r.status <> 'created' order by r.created_at limit 1;
  if target is not null then
    perform public.record_refund_result_by_id(target, p_refund_id, p_ok, p_error);
  end if;
end;
$$;

do $$
declare
  src text;
  fixed text;
begin
  -- Reconciliation sends each refund row with its own key.
  src := pg_get_functiondef('public.payment_reconcile_candidates(integer)'::regprocedure);
  fixed := replace(src, 'jsonb_build_object(''paymentIntentId'', x.payment_intent_id,',
                        'jsonb_build_object(''refundId'', x.id, ''idempotencyKey'', x.idempotency_key, ''stripeKey'', x.stripe_key, ''paymentIntentId'', x.payment_intent_id,');
  if fixed = src then raise exception 'payment_reconcile_candidates: patch not applied'; end if;
  execute fixed;

  -- Late payment: return the refund row id.
  src := pg_get_functiondef('public.payment_session_completed(text,uuid,text,integer)'::regprocedure);
  fixed := replace(src, '''paymentIntentId'', p_payment_intent, ''amountCents'', p_amount_cents);',
                        '''paymentIntentId'', p_payment_intent, ''amountCents'', p_amount_cents, '
                        || '''refundId'', (select r.id from public.payment_refunds r where r.payment_intent_id = p_payment_intent '
                        || 'and r.booking_id = b.id order by r.created_at limit 1), '
                        || '''refundStripeKey'', (select r.stripe_key from public.payment_refunds r where r.payment_intent_id = p_payment_intent '
                        || 'and r.booking_id = b.id order by r.created_at limit 1));');
  if fixed = src then raise exception 'payment_session_completed: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Owner transfers and deductions
-- ---------------------------------------------------------------------------------------------
create table public.owner_transfers (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings (id) on delete restrict,
  owner_id uuid not null references public.profiles (id) on delete restrict,
  kind text not null check (kind in ('rental_share', 'late_fee', 'damage', 'waiver', 'balance_paid')),
  -- null = paid from the platform balance (no source_transaction)
  source_charge_id text,
  gross_cents integer not null check (gross_cents >= 0),
  stripe_fee_cents integer not null default 0 check (stripe_fee_cents >= 0),
  deducted_cents integer not null default 0 check (deducted_cents >= 0),
  amount_cents integer not null check (amount_cents >= 0),
  status text not null check (status in ('accruing', 'scheduled', 'pending', 'transferred', 'failed', 'paused', 'cancelled')),
  eligible_at timestamptz not null,
  paused_reason text check (paused_reason in ('dispute', 'support', 'manual_review')),
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  last_error text,
  stripe_transfer_id text unique,
  reversed_cents integer not null default 0 check (reversed_cents >= 0),
  claimed_at timestamptz,
  transferred_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (booking_id, kind),
  check (amount_cents = gross_cents - stripe_fee_cents - deducted_cents),
  check ((status = 'paused') = (paused_reason is not null)),
  check (reversed_cents <= amount_cents)
);
create index owner_transfers_due_idx on public.owner_transfers (eligible_at) where status in ('scheduled', 'failed');
create index owner_transfers_owner_idx on public.owner_transfers (owner_id, status);

create table public.owner_deductions (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles (id) on delete restrict,
  booking_id uuid references public.bookings (id) on delete restrict,
  kind text not null check (kind in ('cancellation_fee', 'chargeback_recovery', 'renter_balance_offset')),
  amount_cents integer not null check (amount_cents > 0),
  remaining_cents integer not null check (remaining_cents >= 0),
  status text not null default 'open' check (status in ('open', 'settled', 'waived')),
  note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (remaining_cents <= amount_cents),
  check ((status = 'settled') = (remaining_cents = 0) or status = 'waived')
);
create index owner_deductions_open_idx on public.owner_deductions (owner_id, created_at) where status = 'open';

create table public.owner_deduction_applications (
  deduction_id uuid not null references public.owner_deductions (id) on delete restrict,
  owner_transfer_id uuid not null references public.owner_transfers (id) on delete restrict,
  amount_cents integer not null check (amount_cents > 0),
  created_at timestamptz not null default now(),
  primary key (deduction_id, owner_transfer_id)
);

alter table public.money_ledger enable row level security;
alter table public.ops_alerts enable row level security;
alter table public.owner_transfers enable row level security;
alter table public.owner_deductions enable row level security;
alter table public.owner_deduction_applications enable row level security;
revoke all on public.money_ledger, public.ops_alerts, public.owner_transfers, public.owner_deductions,
  public.owner_deduction_applications from anon, authenticated;

create policy "owner_transfers: owner read" on public.owner_transfers
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "owner_deductions: owner read" on public.owner_deductions
  for select to authenticated using (owner_id = (select auth.uid()));
grant select on public.owner_transfers, public.owner_deductions to authenticated;

create function public.owner_payouts_on(p_owner uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select a.payouts_enabled from public.owner_payout_accounts a where a.owner_id = p_owner), false);
$$;

-- Summary column on booking_payments for the rental share.
create function public.owner_transfers_summary()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.kind = 'rental_share' then
    update public.booking_payments
       set transfer_status = case when new.status = 'transferred' then 'transferred'
                                  when new.status = 'cancelled' then 'not_due'
                                  else 'awaiting_connect' end,
           transfer_id = coalesce(new.stripe_transfer_id, transfer_id), updated_at = now()
     where booking_id = new.booking_id;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
create trigger owner_transfers_summary before insert or update on public.owner_transfers
  for each row execute function public.owner_transfers_summary();

-- ---------------------------------------------------------------------------------------------
-- Scheduling the rental share
-- ---------------------------------------------------------------------------------------------
create function public.payout_schedule_booking(b public.bookings)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  pay public.booking_payments;
  gross integer;
  t public.owner_transfers;
  eligible timestamptz;
begin
  select * into cfg from public.platform_config limit 1;
  select * into pay from public.booking_payments p where p.booking_id = b.id;
  if pay.booking_id is null or pay.status <> 'paid' then
    return jsonb_build_object('outcome', 'not_paid');
  end if;
  if not (b.status = 'completed'
          or (b.status = 'owner_review' and b.damage_reported_at is not null and b.review_ends_at <= now())) then
    return jsonb_build_object('outcome', 'not_due');
  end if;
  gross := public.booking_owner_net_cents(b);
  if gross <= 0 then
    update public.booking_payments set transfer_status = 'not_due', updated_at = now() where booking_id = b.id;
    return jsonb_build_object('outcome', 'nothing_owed');
  end if;
  eligible := coalesce(b.review_ends_at, b.completed_at, now()) + make_interval(hours => cfg.payout_delay_hours);
  insert into public.owner_transfers (booking_id, owner_id, kind, source_charge_id, gross_cents, amount_cents,
                                      status, eligible_at)
  values (b.id, b.owner_id, 'rental_share', pay.charge_id, gross, gross,
          case when public.owner_payouts_on(b.owner_id) then 'scheduled' else 'accruing' end, eligible)
  on conflict (booking_id, kind) do update
    set gross_cents = excluded.gross_cents, amount_cents = excluded.gross_cents - public.owner_transfers.stripe_fee_cents,
        source_charge_id = coalesce(public.owner_transfers.source_charge_id, excluded.source_charge_id)
    where public.owner_transfers.status in ('accruing', 'scheduled') and public.owner_transfers.deducted_cents = 0
  returning * into t;
  return jsonb_build_object('outcome', 'scheduled', 'ownerTransferId', t.id, 'status', t.status);
end;
$$;

create function public.payout_schedule(target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare b public.bookings;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into b from public.bookings x where x.id = target;
  if b.id is null then return jsonb_build_object('outcome', 'not_found'); end if;
  return public.payout_schedule_booking(b);
end;
$$;

create function public.bookings_payout_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.payout_schedule_booking(new);
  return null;
end;
$$;
create trigger bookings_payout_schedule after update of status on public.bookings
  for each row when (new.status = 'completed' and old.status is distinct from new.status)
  execute function public.bookings_payout_schedule();

-- ---------------------------------------------------------------------------------------------
-- Claiming and recording transfers
-- ---------------------------------------------------------------------------------------------
create function public.owner_transfer_release_deductions(p_item uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  for a in delete from public.owner_deduction_applications x where x.owner_transfer_id = p_item returning * loop
    update public.owner_deductions
       set remaining_cents = remaining_cents + a.amount_cents, status = 'open', updated_at = now()
     where id = a.deduction_id;
  end loop;
  update public.owner_transfers
     set deducted_cents = 0, amount_cents = gross_cents - stripe_fee_cents
   where id = p_item;
end;
$$;

-- Item settled (Stripe transfer or reduced to 0): ledger rows for the transfer and the deductions.
create function public.owner_transfer_settled(t public.owner_transfers, p_transfer_id text, p_actor text)
returns void language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  update public.owner_transfers
     set status = 'transferred', stripe_transfer_id = coalesce(p_transfer_id, stripe_transfer_id),
         transferred_at = coalesce(transferred_at, now()), next_attempt_at = null, last_error = null
   where id = t.id;
  if t.amount_cents > 0 then
    perform public.ledger_write(t.booking_id, t.owner_id, 'transfer', 'owner', -t.amount_cents,
                                'transfer:' || t.id, p_actor, p_transfer_id, jsonb_build_object('kind', t.kind));
  end if;
  for a in select * from public.owner_deduction_applications x where x.owner_transfer_id = t.id loop
    perform public.ledger_write(t.booking_id, t.owner_id, 'owner_deduction', 'owner', -a.amount_cents,
                                'deduction:' || a.deduction_id || ':' || t.id, p_actor, null,
                                jsonb_build_object('deductionId', a.deduction_id));
  end loop;
end;
$$;

create function public.claim_due_transfers(p_limit integer default 25)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  t public.owner_transfers;
  b public.bookings;
  d record;
  pay public.booking_payments;
  gross integer;
  take integer;
  amount integer;
  claimed jsonb := '[]'::jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config limit 1;

  -- Rental share no longer waits once the review window ends with a damage claim open.
  for b in select x.* from public.bookings x
            where x.status = 'owner_review' and x.damage_reported_at is not null and x.review_ends_at <= now()
              and not exists (select 1 from public.owner_transfers o where o.booking_id = x.id and o.kind = 'rental_share')
            limit p_limit loop
    perform public.payout_schedule_booking(b);
  end loop;

  -- Owners who lost payouts accrue.
  update public.owner_transfers o set status = 'accruing', next_attempt_at = null
   where o.status in ('scheduled', 'failed') and (o.status = 'scheduled' or o.next_attempt_at is not null)
     and not public.owner_payouts_on(o.owner_id);

  for t in select o.* from public.owner_transfers o
            where ((o.status = 'scheduled' and o.eligible_at <= now())
                or (o.status = 'failed' and o.next_attempt_at is not null and o.next_attempt_at <= now()))
              and public.owner_payouts_on(o.owner_id)
            order by o.eligible_at
            limit p_limit
            for update of o skip locked loop
    select * into pay from public.booking_payments p where p.booking_id = t.booking_id;
    if t.kind = 'rental_share' then
      select * into b from public.bookings x where x.id = t.booking_id;
      gross := coalesce(public.booking_owner_net_cents(b), 0);
      if pay.status <> 'paid' or gross <= 0 then
        update public.owner_transfers set status = 'cancelled', next_attempt_at = null where id = t.id;
        continue;
      end if;
      if coalesce(t.source_charge_id, pay.charge_id) is null then
        continue; -- waits for the charge id (webhook or reconciliation backfill)
      end if;
      update public.owner_transfers
         set gross_cents = gross, amount_cents = gross - stripe_fee_cents,
             source_charge_id = coalesce(source_charge_id, pay.charge_id)
       where id = t.id returning * into t;
    end if;

    -- Open deductions, oldest first, never below 0.
    amount := t.amount_cents;
    for d in select x.* from public.owner_deductions x
              where x.owner_id = t.owner_id and x.status = 'open' and x.remaining_cents > 0
              order by x.created_at, x.id for update loop
      exit when amount <= 0;
      take := least(d.remaining_cents, amount);
      insert into public.owner_deduction_applications (deduction_id, owner_transfer_id, amount_cents)
      values (d.id, t.id, take);
      update public.owner_deductions
         set remaining_cents = remaining_cents - take,
             status = case when remaining_cents - take = 0 then 'settled' else 'open' end, updated_at = now()
       where id = d.id;
      amount := amount - take;
    end loop;
    update public.owner_transfers
       set deducted_cents = t.amount_cents - amount + deducted_cents, amount_cents = amount
     where id = t.id returning * into t;

    if t.amount_cents = 0 then
      perform public.owner_transfer_settled(t, null, 'cron');
      continue;
    end if;
    update public.owner_transfers
       set status = 'pending', attempts = attempts + 1, claimed_at = now(), next_attempt_at = null
     where id = t.id returning * into t;
    claimed := claimed || jsonb_build_array(jsonb_build_object(
      'id', t.id, 'bookingId', t.booking_id, 'ownerId', t.owner_id, 'kind', t.kind,
      'destination', (select a.stripe_account_id from public.owner_payout_accounts a where a.owner_id = t.owner_id),
      'amountCents', t.amount_cents, 'sourceChargeId', t.source_charge_id,
      'transferGroup', 'booking_' || t.booking_id, 'attempt', t.attempts));
  end loop;
  return claimed;
end;
$$;

create function public.record_transfer_result(
  p_id uuid, p_transfer_id text, p_ok boolean, p_error text default null, p_retryable boolean default true)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  t public.owner_transfers;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config limit 1;
  select * into t from public.owner_transfers o where o.id = p_id for update;
  if t.id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  if t.status <> 'pending' then return jsonb_build_object('outcome', 'already_applied', 'status', t.status); end if;
  if p_ok then
    perform public.owner_transfer_settled(t, p_transfer_id, 'cron');
    return jsonb_build_object('outcome', 'transferred');
  end if;
  perform public.owner_transfer_release_deductions(t.id);
  if p_retryable and t.attempts < cfg.payout_max_attempts then
    update public.owner_transfers
       set status = 'failed', last_error = left(p_error, 500),
           next_attempt_at = now() + make_interval(mins => cfg.payout_retry_minutes * t.attempts)
     where id = t.id;
    return jsonb_build_object('outcome', 'retry');
  end if;
  update public.owner_transfers set status = 'failed', last_error = left(p_error, 500), next_attempt_at = null
   where id = t.id;
  perform public.ops_alert('payout_failed', t.id::text, t.booking_id,
                           jsonb_build_object('attempts', t.attempts, 'error', left(p_error, 500)));
  return jsonb_build_object('outcome', 'failed', 'alert', true);
end;
$$;

-- Payouts enabled: accruing items become due; disabled: scheduled items accrue.
do $$
declare
  src text := pg_get_functiondef('public.owner_payouts_changed(uuid,boolean)'::regprocedure);
  fixed text;
begin
  -- (The source file has CRLF line endings, so the patch avoids matching newlines.)
  fixed := replace(src, 'if p_enabled then',
    'if p_enabled then update public.owner_transfers set status = ''scheduled'' where owner_id = p_owner and status = ''accruing'';');
  fixed := replace(fixed, 'update public.listings set status = ''paused'', paused_reason = ''payouts_disabled''',
    'update public.owner_transfers set status = ''accruing'' where owner_id = p_owner and status = ''scheduled''; '
    || 'update public.listings set status = ''paused'', paused_reason = ''payouts_disabled''');
  if length(fixed) - length(src) < 200 then raise exception 'owner_payouts_changed: patch not applied'; end if;
  execute fixed;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Stripe money events: transfer.*, charge.*, refund.* (deduped in stripe_events)
-- p_object: the trimmed Stripe object (id, amount, amount_reversed, amount_refunded, metadata,
-- payment_intent, status, charge) plus fee_cents for charges (read by the app).
-- ---------------------------------------------------------------------------------------------
create function public.record_charge_fee(p_payment_intent text, p_charge_id text, p_fee_cents integer,
                                         p_actor text default 'webhook')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare pay public.booking_payments;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into pay from public.booking_payments p where p.payment_intent_id = p_payment_intent for update;
  if pay.booking_id is null then return jsonb_build_object('outcome', 'ignored'); end if;
  update public.booking_payments
     set charge_id = coalesce(charge_id, p_charge_id),
         stripe_fee_cents = coalesce(stripe_fee_cents, p_fee_cents), updated_at = now()
   where booking_id = pay.booking_id;
  update public.owner_transfers set source_charge_id = p_charge_id
   where booking_id = pay.booking_id and kind = 'rental_share' and source_charge_id is null;
  if p_fee_cents is not null and pay.stripe_fee_cents is null then
    perform public.ledger_write(pay.booking_id, null, 'stripe_fee', 'platform', -p_fee_cents,
                                'stripe_fee:' || p_charge_id, p_actor, p_charge_id);
  end if;
  return jsonb_build_object('outcome', 'recorded', 'bookingId', pay.booking_id);
end;
$$;

create function public.apply_transfer_event(p_type text, o jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.owner_transfers;
  reversed integer := coalesce((o ->> 'amount_reversed')::integer, 0);
  ref uuid;
begin
  select * into t from public.owner_transfers x where x.stripe_transfer_id = o ->> 'id' for update;
  if t.id is null then
    begin
      ref := (o -> 'metadata' ->> 'owner_transfer_id')::uuid;
    exception when others then ref := null;
    end;
    select * into t from public.owner_transfers x where x.id = ref for update;
  end if;
  if t.id is null then
    perform public.ops_alert('transfer_unmatched', o ->> 'id', null, jsonb_build_object('type', p_type));
    return jsonb_build_object('outcome', 'ignored');
  end if;
  -- States only move forward: pending/failed -> transferred.
  if t.status in ('pending', 'failed') then
    perform public.owner_transfer_settled(t, o ->> 'id', 'webhook');
  end if;
  if reversed > t.reversed_cents then
    update public.owner_transfers set reversed_cents = least(amount_cents, reversed) where id = t.id;
    perform public.ledger_write(t.booking_id, t.owner_id, 'transfer_reversal', 'owner', reversed - t.reversed_cents,
                                'transfer_reversal:' || (o ->> 'id') || ':' || reversed, 'webhook', o ->> 'id');
  end if;
  return jsonb_build_object('outcome', 'applied', 'bookingId', t.booking_id);
end;
$$;

create function public.apply_refund_event(p_type text, o jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.payment_refunds;
  pay public.booking_payments;
  st text := o ->> 'status';
  renter uuid;
begin
  select * into r from public.payment_refunds x where x.stripe_refund_id = o ->> 'id' for update;
  if r.id is null and o -> 'metadata' ? 'payment_refund_id' then
    begin
      select * into r from public.payment_refunds x where x.id = (o -> 'metadata' ->> 'payment_refund_id')::uuid for update;
    exception when others then r := null;
    end;
  end if;
  if r.id is null then
    -- Dashboard refund: recorded, flagged; the owner share is not changed automatically.
    select * into pay from public.booking_payments p where p.payment_intent_id = o ->> 'payment_intent';
    if pay.booking_id is null or st in ('failed', 'canceled') then
      return jsonb_build_object('outcome', 'ignored');
    end if;
    insert into public.payment_refunds (payment_intent_id, booking_id, amount_cents, reason, status,
                                        stripe_refund_id, idempotency_key, actor)
    values (pay.payment_intent_id, pay.booking_id, (o ->> 'amount')::integer, 'dashboard', 'pending',
            o ->> 'id', 'refund:' || pay.booking_id || ':dashboard:' || (o ->> 'id'), 'support')
    on conflict (idempotency_key) do nothing
    returning * into r;
    if r.id is null then return jsonb_build_object('outcome', 'duplicate'); end if;
    perform public.payment_refund_succeeded(r, o ->> 'id', 'support');
    perform public.ops_alert('unknown_refund', o ->> 'id', pay.booking_id,
                             jsonb_build_object('amountCents', (o ->> 'amount')::integer));
    return jsonb_build_object('outcome', 'recorded_unknown', 'bookingId', pay.booking_id);
  end if;
  if st in ('succeeded', 'pending') then
    perform public.payment_refund_succeeded(r, o ->> 'id', 'webhook');
    return jsonb_build_object('outcome', 'applied', 'bookingId', r.booking_id);
  end if;
  if st in ('failed', 'canceled') then
    if r.status = 'created' then
      select b.renter_id into renter from public.bookings b where b.id = r.booking_id;
      perform public.ledger_write(r.booking_id, renter, 'refund', 'renter', r.amount_cents,
                                  'refund_failed:' || r.id, 'webhook', o ->> 'id');
      update public.booking_payments set refunded_cents = greatest(0, refunded_cents - r.amount_cents), updated_at = now()
       where booking_id = r.booking_id and payment_intent_id = r.payment_intent_id;
    end if;
    -- Not retried automatically (Stripe returns the same failed refund for the same key).
    update public.payment_refunds
       set status = 'failed', attempts = greatest(attempts, 5), last_error = 'refund ' || st, updated_at = now()
     where id = r.id;
    perform public.ops_alert('refund_failed', r.id::text, r.booking_id, jsonb_build_object('status', st));
    return jsonb_build_object('outcome', 'failed', 'bookingId', r.booking_id);
  end if;
  return jsonb_build_object('outcome', 'ignored');
end;
$$;

create function public.apply_stripe_money_event(p_event_id text, p_type text, p_created timestamptz, p_object jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  pay public.booking_payments;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  insert into public.stripe_events (id, type, stripe_created_at) values (p_event_id, p_type, p_created)
  on conflict (id) do nothing;
  if not found then return jsonb_build_object('outcome', 'duplicate'); end if;

  if p_type in ('transfer.created', 'transfer.updated', 'transfer.reversed') then
    result := public.apply_transfer_event(p_type, p_object);
  elsif p_type in ('refund.created', 'refund.updated', 'refund.failed') then
    result := public.apply_refund_event(p_type, p_object);
  elsif p_type in ('charge.succeeded', 'charge.updated') then
    result := public.record_charge_fee(p_object ->> 'payment_intent', p_object ->> 'id',
                                       (p_object ->> 'fee_cents')::integer, 'webhook');
  elsif p_type = 'charge.refunded' then
    select * into pay from public.booking_payments p where p.payment_intent_id = p_object ->> 'payment_intent';
    if pay.booking_id is not null
       and (p_object ->> 'amount_refunded')::integer > (select coalesce(sum(r.amount_cents), 0)
                                                         from public.payment_refunds r
                                                        where r.payment_intent_id = pay.payment_intent_id
                                                          and r.status <> 'failed') then
      perform public.ops_alert('refund_mismatch', p_event_id, pay.booking_id,
                               jsonb_build_object('amountRefunded', (p_object ->> 'amount_refunded')::integer));
      result := jsonb_build_object('outcome', 'flagged', 'bookingId', pay.booking_id);
    else
      result := jsonb_build_object('outcome', 'ignored');
    end if;
  else
    result := jsonb_build_object('outcome', 'ignored');
  end if;
  update public.stripe_events set outcome = result ->> 'outcome', booking_id = (result ->> 'bookingId')::uuid
   where id = p_event_id;
  return result;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Invariant and reconciliation
-- ---------------------------------------------------------------------------------------------
create function public.booking_money_check(target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  pay public.booking_payments;
  share public.owner_transfers;
  cash integer;
  refunded integer;
  fees integer;
  transferred integer;
  pending integer;
  retained integer;
  owner_refunded integer;
  deducted integer;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into pay from public.booking_payments p where p.booking_id = target;
  -- Ledger side: cash in minus refunds, disputes and Stripe fees (before owner transfers).
  select coalesce(sum(amount_cents) filter (where kind not in ('transfer', 'transfer_reversal', 'waiver_payout',
                                                                'owner_deduction')), 0),
         coalesce(-sum(amount_cents) filter (where kind = 'refund'), 0),
         coalesce(-sum(amount_cents) filter (where kind = 'stripe_fee'), 0),
         coalesce(-sum(amount_cents) filter (where kind in ('transfer', 'transfer_reversal', 'waiver_payout')), 0)
    into cash, refunded, fees, transferred
    from public.money_ledger where booking_id = target;
  -- State side.
  select coalesce(sum(r.owner_cents), 0) into owner_refunded
    from public.payment_refunds r where r.booking_id = target and r.status = 'created';
  select coalesce(sum(a.amount_cents), 0) into deducted
    from public.owner_deduction_applications a join public.owner_transfers o on o.id = a.owner_transfer_id
   where o.booking_id = target and o.status = 'transferred';
  select * into share from public.owner_transfers o where o.booking_id = target and o.kind = 'rental_share';
  pending := coalesce((select sum(o.amount_cents + o.deducted_cents) from public.owner_transfers o
                        where o.booking_id = target and o.status not in ('transferred', 'cancelled')), 0);
  if pay.booking_id is null or pay.payment_intent_id is null then
    retained := 0;
  elsif share.status = 'cancelled' or (share.id is null and pay.status <> 'paid') then
    -- Nothing goes to the owner: the platform keeps what was not refunded.
    retained := pay.amount_cents - refunded - fees;
  else
    if share.id is null then
      pending := pending + greatest(0, pay.owner_share_cents - owner_refunded);
    end if;
    retained := pay.platform_share_cents - (refunded - owner_refunded) - fees + deducted;
  end if;
  return jsonb_build_object(
    'ok', cash = transferred + pending + retained,
    'net', cash, 'refunded', refunded, 'stripeFees', fees, 'ownerTransferred', transferred,
    'ownerPending', pending, 'platformRetained', retained);
end;
$$;

create function public.payout_reconcile_candidates(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  cfg public.platform_config;
  failures jsonb := '[]'::jsonb;
  x record;
  chk jsonb;
begin
  if not public.is_privileged_caller() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into cfg from public.platform_config limit 1;
  for x in select p.booking_id from public.booking_payments p
            where p.status in ('paid', 'refunded') and p.updated_at > now() - interval '7 days'
            order by p.updated_at desc limit p_limit loop
    chk := public.booking_money_check(x.booking_id);
    if not (chk ->> 'ok')::boolean then
      failures := failures || jsonb_build_array(x.booking_id);
      perform public.ops_alert('money_check_failed', x.booking_id::text, x.booking_id, chk);
    end if;
  end loop;
  return jsonb_build_object(
    'pendingTransfers', coalesce((select jsonb_agg(jsonb_build_object(
        'id', o.id, 'bookingId', o.booking_id, 'kind', o.kind, 'amountCents', o.amount_cents,
        'sourceChargeId', o.source_charge_id, 'transferGroup', 'booking_' || o.booking_id,
        'destination', (select a.stripe_account_id from public.owner_payout_accounts a where a.owner_id = o.owner_id),
        'claimedAt', o.claimed_at, 'attempt', o.attempts))
      from (select * from public.owner_transfers o
             where o.status = 'pending'
               and o.claimed_at < now() - make_interval(mins => cfg.payout_reconcile_after_minutes)
             order by o.claimed_at limit p_limit) o), '[]'::jsonb),
    'missingFees', coalesce((select jsonb_agg(jsonb_build_object('bookingId', p.booking_id,
        'paymentIntentId', p.payment_intent_id, 'chargeId', p.charge_id))
      from (select * from public.booking_payments p
             where p.status <> 'unpaid' and p.payment_intent_id is not null
               and (p.charge_id is null or p.stripe_fee_cents is null)
             order by p.paid_at nulls last limit p_limit) p), '[]'::jsonb),
    'moneyCheckFailures', failures);
end;
$$;

-- Bookings completed before this migration get their rental share.
do $$
declare b public.bookings;
begin
  for b in select x.* from public.bookings x where x.status = 'completed' loop
    perform public.payout_schedule_booking(b);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
revoke execute on function
  public.ledger_write(uuid, uuid, text, text, integer, text, text, text, jsonb),
  public.ops_alert(text, text, uuid, jsonb),
  public.payment_refund_key(uuid, text, text),
  public.booking_owner_net_cents(public.bookings),
  public.booking_queue_refund(public.bookings, integer, text, boolean, integer, jsonb),
  public.payment_refund_succeeded(public.payment_refunds, text, text),
  public.record_refund_result_by_id(uuid, text, boolean, text),
  public.owner_payouts_on(uuid),
  public.payout_schedule_booking(public.bookings),
  public.payout_schedule(uuid),
  public.owner_transfer_release_deductions(uuid),
  public.owner_transfer_settled(public.owner_transfers, text, text),
  public.claim_due_transfers(integer),
  public.record_transfer_result(uuid, text, boolean, text, boolean),
  public.record_charge_fee(text, text, integer, text),
  public.apply_transfer_event(text, jsonb),
  public.apply_refund_event(text, jsonb),
  public.apply_stripe_money_event(text, text, timestamptz, jsonb),
  public.booking_money_check(uuid),
  public.payout_reconcile_candidates(integer)
from public, anon, authenticated;

grant execute on function
  public.record_refund_result_by_id(uuid, text, boolean, text),
  public.payout_schedule(uuid),
  public.claim_due_transfers(integer),
  public.record_transfer_result(uuid, text, boolean, text, boolean),
  public.record_charge_fee(text, text, integer, text),
  public.apply_stripe_money_event(text, text, timestamptz, jsonb),
  public.booking_money_check(uuid),
  public.payout_reconcile_candidates(integer)
to service_role;

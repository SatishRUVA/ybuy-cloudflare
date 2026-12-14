-- Phase 14f payout fixes (audit, Dec 12, 2026).
-- 1) The rental share is reduced by every refund that is not an extension refund (pre-Phase-14 rule).
-- 2) A refund of an extension after its payout was sent claws back from that extension's transfer only.
-- 3) A transfer that fails while a clawback is queued: claim_due_transfers already recomputes the payout
--    from refunds on retry, so the queued clawback is cancelled (otherwise the refund is recovered twice).

-- 1. Rental share and reconciliation: exclude only extension refunds -------------------------------

create or replace function public.booking_owner_net_cents(b public.bookings)
returns integer language sql stable security definer set search_path = '' as $$
  select greatest(0, p.owner_share_cents - coalesce((select sum(r.owner_cents)
    from public.payment_refunds r where r.booking_id = b.id and r.extension_id is null), 0))::integer
    from public.booking_payments p where p.booking_id = b.id;
$$;

do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.booking_money_check(uuid)'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, 'r.status = ''created'' and r.payment_intent_id = pay.payment_intent_id;',
                        'r.status = ''created'' and r.extension_id is null;');
  if fixed = src then raise exception 'booking_money_check: refund filter anchor missing'; end if;
  execute fixed;
end $$;

-- 2. Clawback from a sent extension transfer --------------------------------------------------------

alter table public.transfer_reversals drop constraint transfer_reversals_status_check;
alter table public.transfer_reversals add constraint transfer_reversals_status_check
  check (status in ('pending', 'sending', 'reversed', 'failed', 'cancelled'));

-- Cancelled clawbacks never count toward what is left to reverse.
do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.queue_transfer_reversal(public.bookings,integer,text)'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, 'where r.owner_transfer_id = t.id and r.status <> ''failed'';',
                        'where r.owner_transfer_id = t.id and r.status not in (''failed'', ''cancelled'');');
  if fixed = src then raise exception 'queue_transfer_reversal: room anchor missing'; end if;
  execute fixed;
end $$;

-- Queues a clawback from one transfer that is in flight or sent (same rules as the rental share:
-- capped at what is left on the transfer, the rest becomes an owner deduction; a repeated reason is a no-op).
create function public.queue_owner_transfer_reversal(p_transfer uuid, p_amount integer, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t public.owner_transfers;
  room integer;
  take integer;
  rest integer;
begin
  if coalesce(p_amount, 0) <= 0 then return jsonb_build_object('outcome', 'nothing'); end if;
  select * into t from public.owner_transfers o where o.id = p_transfer for update;
  if t.id is null or t.status not in ('pending', 'transferred') then
    return jsonb_build_object('outcome', 'not_sent');
  end if;
  select t.amount_cents - greatest(t.reversed_cents, coalesce(sum(r.amount_cents), 0))::integer into room
    from public.transfer_reversals r
   where r.owner_transfer_id = t.id and r.status not in ('failed', 'cancelled');
  take := least(p_amount, greatest(room, 0));
  rest := p_amount - take;
  if take > 0 then
    insert into public.transfer_reversals (owner_transfer_id, amount_cents, reason)
    values (t.id, take, p_reason) on conflict (owner_transfer_id, reason) do nothing;
    if not found then return jsonb_build_object('outcome', 'duplicate'); end if;
  elsif exists (select 1 from public.owner_deductions d
                 where d.booking_id = t.booking_id and d.kind = 'refund_recovery' and d.note = p_reason) then
    return jsonb_build_object('outcome', 'duplicate');
  end if;
  if rest > 0 then
    insert into public.owner_deductions (owner_id, booking_id, kind, amount_cents, remaining_cents, note)
    values (t.owner_id, t.booking_id, 'refund_recovery', rest, rest, p_reason);
  end if;
  return jsonb_build_object('outcome', 'reversal_queued', 'reversalCents', take, 'deductedCents', rest);
end $$;
revoke all on function public.queue_owner_transfer_reversal(uuid, integer, text)
  from public, anon, authenticated, service_role;

-- Before a transfer is sent, claim_due_transfers sizes it from the extension's refunds; after it is
-- sent (or while in flight), the refund's owner share is clawed back from that transfer.
create function public.extension_refund_clawback()
returns trigger language plpgsql security definer set search_path = '' as $$
declare t public.owner_transfers;
begin
  if new.extension_id is null or coalesce(new.owner_cents, 0) <= 0 then return new; end if;
  select * into t from public.owner_transfers o
   where o.booking_id = new.booking_id and o.kind = 'extension' and o.source_part = 'extension:' || new.extension_id;
  if t.id is not null and t.status in ('pending', 'transferred') then
    perform public.queue_owner_transfer_reversal(t.id, new.owner_cents, 'extension_refund:' || new.id);
  end if;
  return new;
end $$;
revoke all on function public.extension_refund_clawback() from public, anon, authenticated, service_role;
create trigger payment_refunds_extension_clawback after insert on public.payment_refunds
  for each row execute function public.extension_refund_clawback();

-- 3. A failed transfer cancels its unsent clawbacks ---------------------------------------------------

create function public.owner_transfer_cancel_unsent_reversals(p_transfer uuid)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  t public.owner_transfers;
  x record;
  n integer := 0;
begin
  select * into t from public.owner_transfers where id = p_transfer;
  for x in select r.* from public.transfer_reversals r
            where r.owner_transfer_id = p_transfer and r.status = 'pending' for update loop
    update public.transfer_reversals set status = 'cancelled', last_error = 'transfer failed before it was sent',
           updated_at = now() where id = x.id;
    -- The overflow deduction of the same refund is also recovered by the recomputed payout.
    update public.owner_deductions set status = 'waived', remaining_cents = 0, updated_at = now()
     where booking_id = t.booking_id and kind = 'refund_recovery' and note = x.reason
       and status = 'open' and remaining_cents = amount_cents;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.owner_transfer_cancel_unsent_reversals(uuid)
  from public, anon, authenticated, service_role;

do $$
declare src text; fixed text;
begin
  src := replace(pg_get_functiondef('public.record_transfer_result(uuid,text,boolean,text,boolean)'::regprocedure), E'\r\n', E'\n');
  fixed := replace(src, E'  perform public.owner_transfer_release_deductions(t.id);\n',
    E'  perform public.owner_transfer_cancel_unsent_reversals(t.id);\n  perform public.owner_transfer_release_deductions(t.id);\n');
  if fixed = src then raise exception 'record_transfer_result: failure anchor missing'; end if;
  execute fixed;
end $$;

import { OWNER, book, confirm, type Db } from "./handoff-db";

/** Phase 9a helpers: a paid booking moved straight to completed (status trigger bypassed for setup). */
export async function completedBooking(
  t: Db,
  opts: { pi?: string; charge?: string | null; fee?: number | null; reviewEndsAgo?: string; complete?: boolean } = {},
) {
  const id = await book(t);
  const pi = opts.pi ?? `pi_pay_${id.slice(0, 8)}`;
  await confirm(t, id, pi);
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query(
    `update public.bookings set status = 'owner_review', review_ends_at = now() - $2::interval where id = $1`,
    [id, opts.reviewEndsAgo ?? "1 hour"],
  );
  await t.db.exec("set session_replication_role = origin");
  if (opts.charge !== null) {
    await t.as("service_role");
    await t.db.query("select public.record_charge_fee($1, $2, $3)", [
      pi,
      opts.charge ?? `ch_${id.slice(0, 8)}`,
      opts.fee === undefined ? 67 : opts.fee,
    ]);
  }
  if (opts.complete !== false) {
    await t.as("superuser");
    await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
  }
  await t.as("superuser");
  return { id, pi };
}

export async function payoutsOn(t: Db, owner = OWNER, enabled = true) {
  await t.as("superuser");
  await t.db.query(
    `insert into public.owner_payout_accounts (owner_id, stripe_account_id, details_submitted, payouts_enabled)
     values ($1::uuid, 'acct_' || substr(md5($1::uuid::text), 1, 12), true, $2)
     on conflict (owner_id) do update set payouts_enabled = excluded.payouts_enabled`,
    [owner, enabled],
  );
  await t.as("service_role");
  await t.db.query("select public.owner_payouts_changed($1, $2)", [owner, enabled]);
  await t.as("superuser");
}

export async function item(t: Db, bookingId: string) {
  await t.as("superuser");
  const { rows } = await t.db.query<{ r: Record<string, unknown> }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind = 'rental_share'",
    [bookingId],
  );
  return rows[0]?.r ?? null;
}

export async function claim(t: Db, limit = 25) {
  await t.as("service_role");
  const r = await t.one<Array<{ id: string; amountCents: number; destination: string; sourceChargeId: string }>>(
    "select public.claim_due_transfers($1) as r",
    [limit],
  );
  await t.as("superuser");
  return r;
}

export async function moneyCheck(t: Db, bookingId: string) {
  await t.as("service_role");
  const r = await t.one<{ ok: boolean } & Record<string, number>>("select public.booking_money_check($1) as r", [
    bookingId,
  ]);
  await t.as("superuser");
  return r;
}

export async function deduction(t: Db, cents: number, ageMinutes = 0, owner = OWNER) {
  await t.as("superuser");
  return t.one<string>(
    `insert into public.owner_deductions (owner_id, kind, amount_cents, remaining_cents, created_at)
     values ($1, 'cancellation_fee', $2, $2, now() - make_interval(mins => $3)) returning id as r`,
    [owner, cents, ageMinutes],
  );
}

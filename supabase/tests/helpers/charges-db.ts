import { authorizeHold, book, confirm, type AMOUNTS, type Db } from "./handoff-db";

/**
 * Phase 9c helpers: a paid booking whose item came back `lateMinutes` after the return window
 * ended, moved into owner_review through the real trigger (late fee computed there). Earlier
 * states are set directly (status trigger bypassed for setup only).
 */
export async function returnedBooking(
  t: Db,
  opts: {
    lateMinutes?: number;
    hold?: boolean;
    amounts?: Partial<typeof AMOUNTS>;
    ownerMissed?: boolean;
    /** Start day offset; several bookings in one test need different days (pickup capacity 1). */
    start?: number;
  } = {},
) {
  const start = opts.start ?? 3;
  const id = await book(t, { amounts: opts.amounts, start, end: start + 2 });
  await confirm(t, id);
  if (opts.hold !== false) await authorizeHold(t, id);
  await t.as("superuser");
  await t.db.exec("set session_replication_role = replica");
  await t.db.query("update public.bookings set status = 'return_due' where id = $1", [id]);
  await t.db.query(
    `update public.booking_legs
        set window_end = now() - make_interval(mins => $2), window_start = now() - make_interval(mins => $2 + 60),
            status = 'completed', completed_at = now(), completed_via = 'pin',
            owner_missed_at = case when $3 then now() end
      where booking_id = $1 and leg = 'return'`,
    [id, opts.lateMinutes ?? 0, opts.ownerMissed ?? false],
  );
  await t.db.exec("set session_replication_role = origin");
  await t.db.query(
    "update public.bookings set status = 'owner_review', review_ends_at = now() + interval '1 day' where id = $1",
    [id],
  );
  return id;
}

export async function complete(t: Db, id: string) {
  await t.as("superuser");
  await t.db.query("update public.bookings set status = 'completed' where id = $1", [id]);
}

export async function charges(t: Db, id: string) {
  await t.as("superuser");
  const { rows } = await t.db.query<{ r: Record<string, unknown> }>(
    "select to_jsonb(c) as r from public.booking_charges c where booking_id = $1 order by kind",
    [id],
  );
  return rows.map((x) => x.r);
}

export async function hold(t: Db, id: string) {
  await t.as("superuser");
  return t.one<Record<string, unknown>>(
    "select to_jsonb(h) as r from public.booking_holds h where booking_id = $1 order by seq desc limit 1",
    [id],
  );
}

export async function items(t: Db, id: string) {
  await t.as("superuser");
  const { rows } = await t.db.query<{ r: Record<string, unknown> }>(
    "select to_jsonb(o) as r from public.owner_transfers o where booking_id = $1 and kind <> 'rental_share' order by kind, source_part",
    [id],
  );
  return rows.map((x) => x.r);
}

export async function service<T = unknown>(t: Db, sql: string, params: unknown[] = []) {
  await t.as("service_role");
  const r = await t.one<T>(sql, params);
  await t.as("superuser");
  return r;
}

/** Captures the booking's hold the way the charges cron does. */
export async function captureHold(t: Db, id: string, fee: number | null = 30, ok = true) {
  const claims = await service<Array<{ holdId: string; bookingId: string; amountCents: number; idempotencyKey: string }>>(
    t,
    "select public.claim_hold_captures(50) as r",
  );
  const mine = claims.find((c) => c.bookingId === id);
  if (!mine) return null;
  const res = await service(t, "select public.record_hold_capture_result($1, $2, $3, $4, null, $5) as r", [
    mine.holdId,
    ok,
    ok ? `ch_cap_${id.slice(0, 8)}` : null,
    fee,
    ok ? null : "card_declined",
  ]);
  return { claim: mine, res };
}

/** Owner files a damage claim with one uploaded photo; returns the handoff state. */
export async function fileClaim(
  t: Db,
  id: string,
  amount: number,
  opts: { lossKind?: "repair" | "replacement"; as?: string; owner?: string } = {},
) {
  await t.as("superuser");
  const path = `${id}/claim-${Math.random().toString(36).slice(2)}.webp`;
  await t.db.query("insert into storage.objects (bucket_id, name, owner) values ('handoff-photos', $1, $2)", [
    path,
    opts.owner ?? "00000000-0000-4000-8000-00000000000a",
  ]);
  await t.as("authenticated", opts.as ?? "00000000-0000-4000-8000-00000000000a");
  try {
    return await t.one<Record<string, unknown>>("select public.file_damage_claim($1, $2, 'Torn canvas', $3, $4) as r", [
      id,
      amount,
      [path],
      opts.lossKind ?? null,
    ]);
  } finally {
    await t.as("superuser");
  }
}

export async function claimRow(t: Db, id: string) {
  await t.as("superuser");
  return t.one<Record<string, unknown>>("select to_jsonb(c) as r from public.damage_claims c where booking_id = $1", [id]);
}

export async function asParty<T = unknown>(t: Db, who: string, sql: string, params: unknown[] = []) {
  await t.as("authenticated", who);
  try {
    return await t.one<T>(sql, params);
  } finally {
    await t.as("superuser");
  }
}

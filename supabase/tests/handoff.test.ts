// @vitest-environment node
import {
  OWNER,
  RENTER,
  authorizeHold,
  book,
  buildSnapshot,
  confirm,
  legId,
  openDb,
  openWindow,
  status,
  type Db,
} from "./helpers/handoff-db";

/** Phase 8a handoff: legs, roles, PIN issue/verify (attempts, expiry, replay), fallback, states. */
let snapshot: File | Blob;
let t: Db;

beforeAll(async () => {
  snapshot = await buildSnapshot();
});
beforeEach(async () => {
  t = await openDb(snapshot);
});
afterEach(async () => {
  await t.db.close();
});

async function readyBooking() {
  const id = await book(t);
  await confirm(t, id);
  await authorizeHold(t, id);
  await openWindow(t, id, "pickup");
  return id;
}

async function issue(leg: string, who = RENTER) {
  await t.as("authenticated", who);
  return t.one<{ pin: string; expiresAt: string }>("select public.issue_handoff_pin($1) as r", [leg]);
}

async function verify(leg: string, pin: string, who = OWNER) {
  await t.as("authenticated", who);
  return t.one<{ ok: boolean; error?: string; attemptsLeft?: number }>(
    "select public.verify_handoff_pin($1, $2) as r",
    [leg, pin],
  );
}

it("creates pickup and return legs with roles on confirmation", async () => {
  const id = await book(t);
  await confirm(t, id);
  await t.as("authenticated", RENTER);
  const s = await t.one<{ status: string; role: string; legs: Array<Record<string, unknown>> }>(
    "select public.get_handoff_state($1) as r",
    [id],
  );
  expect(s.status).toBe("confirmed");
  expect(s.role).toBe("renter");
  const [pickup, ret] = s.legs;
  expect(pickup).toMatchObject({ leg: "pickup", mode: "self", youReceive: true, youTravel: true, youGive: false });
  expect(ret).toMatchObject({ leg: "return", youGive: true, youReceive: false });
  expect(pickup!.windowStart).toBeTruthy();
});

it("goes ready when the hold is authorized; no hold, no PIN", async () => {
  const id = await book(t);
  await confirm(t, id);
  await openWindow(t, id, "pickup");
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", RENTER);
  await t.fails(`select public.issue_handoff_pin('${leg}')`, /hold_required/);
  await authorizeHold(t, id);
  expect(await status(t, id)).toBe("ready");
});

it("only the receiver gets a PIN and only the giver verifies it", async () => {
  const id = await readyBooking();
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", OWNER);
  await t.fails(`select public.issue_handoff_pin('${leg}')`, /not_receiver/);
  const { pin } = await issue(leg);
  expect(pin).toMatch(/^\d{6}$/);
  await t.as("authenticated", RENTER);
  await t.fails(`select public.verify_handoff_pin('${leg}', '${pin}')`, /not_giver/);
  const ok = await verify(leg, pin);
  expect(ok.ok).toBe(true);
  expect(await status(t, id)).toBe("in_progress");
});

it("counts wrong attempts, locks at the limit, and a new PIN voids the old", async () => {
  const id = await readyBooking();
  const leg = await legId(t, id, "pickup");
  const { pin } = await issue(leg);
  const wrong = pin === "000000" ? "111111" : "000000";
  for (let i = 1; i <= 4; i += 1) {
    const r = await verify(leg, wrong);
    expect(r).toMatchObject({ ok: false, error: "wrong_pin", attemptsLeft: 5 - i });
  }
  expect(await verify(leg, wrong)).toMatchObject({ ok: false, error: "pin_locked", attemptsLeft: 0 });
  await t.as("authenticated", OWNER);
  await t.fails(`select public.verify_handoff_pin('${leg}', '${pin}')`, /pin_locked/);
  const second = await issue(leg);
  if (second.pin !== pin) {
    await t.as("authenticated", OWNER);
    const stale = await verify(leg, pin);
    expect(stale.ok).toBe(false);
  }
  expect((await verify(leg, second.pin)).ok).toBe(true);
});

it("rejects an expired PIN and a replayed one", async () => {
  const id = await readyBooking();
  const leg = await legId(t, id, "pickup");
  const { pin } = await issue(leg);
  await t.as("superuser");
  await t.db.query("update public.handoff_pins set expires_at = now() - interval '1 minute' where leg_id = $1", [leg]);
  await t.as("authenticated", OWNER);
  await t.fails(`select public.verify_handoff_pin('${leg}', '${pin}')`, /pin_expired/);
  const fresh = await issue(leg);
  expect((await verify(leg, fresh.pin)).ok).toBe(true);
  await t.as("authenticated", OWNER);
  await t.fails(`select public.verify_handoff_pin('${leg}', '${fresh.pin}')`, /pin_used/);
});

it("stores only an HMAC of the PIN", async () => {
  const id = await readyBooking();
  const leg = await legId(t, id, "pickup");
  const { pin } = await issue(leg);
  await t.as("superuser");
  const hash = await t.one<string>("select encode(pin_hash, 'hex') as r from public.handoff_pins where leg_id = $1", [leg]);
  expect(hash).toHaveLength(64);
  expect(hash).not.toContain(pin);
  await t.as("authenticated", RENTER);
  await t.fails("select * from public.handoff_pins", /permission denied/);
});

it("fallback completes only when both parties confirm, once each", async () => {
  const id = await readyBooking();
  const leg = await legId(t, id, "pickup");
  await t.as("authenticated", OWNER);
  await t.db.query("select public.confirm_handoff_fallback($1)", [leg]);
  await t.fails(`select public.confirm_handoff_fallback('${leg}')`, /already_confirmed/);
  expect(await status(t, id)).toBe("ready");
  await t.as("authenticated", RENTER);
  await t.db.query("select public.confirm_handoff_fallback($1)", [leg]);
  expect(await status(t, id)).toBe("in_progress");
});

it("runs return, owner review and completion; release is queued", async () => {
  const id = await readyBooking();
  const pickup = await legId(t, id, "pickup");
  expect((await verify(pickup, (await issue(pickup)).pin)).ok).toBe(true);
  await openWindow(t, id, "return");
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  expect(await status(t, id)).toBe("return_due");
  const ret = await legId(t, id, "return");
  const { pin } = await issue(ret, OWNER);
  expect((await verify(ret, pin, RENTER)).ok).toBe(true);
  expect(await status(t, id)).toBe("owner_review");
  await t.as("authenticated", OWNER);
  await t.db.query("select public.complete_owner_review($1)", [id]);
  expect(await status(t, id)).toBe("completed");
  await t.as("service_role");
  const rel = await t.one<unknown[]>("select public.hold_release_candidates() as r");
  expect(rel).toHaveLength(1);
});

it("damage keeps the booking in review past the window", async () => {
  const id = await readyBooking();
  const pickup = await legId(t, id, "pickup");
  await verify(pickup, (await issue(pickup)).pin);
  await openWindow(t, id, "return");
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  const ret = await legId(t, id, "return");
  await verify(ret, (await issue(ret, OWNER)).pin, RENTER);
  await t.as("superuser");
  await t.db.query(
    "insert into storage.objects (bucket_id, name, owner) values ('handoff-photos', $1, $2)",
    [`${id}/dent.webp`, OWNER],
  );
  await t.as("authenticated", OWNER);
  await t.db.query("select public.file_damage_claim($1, 2000, 'Dent on the frame', $2)", [id, [`${id}/dent.webp`]]);
  await t.as("superuser");
  await t.db.query("update public.bookings set review_ends_at = now() - interval '1 minute' where id = $1", [id]);
  await t.as("service_role");
  await t.db.query("select public.advance_booking_states()");
  expect(await status(t, id)).toBe("owner_review");
});

it("blocks other users from handoff state and actions", async () => {
  const id = await readyBooking();
  await t.as("authenticated", "00000000-0000-4000-8000-00000000000c");
  await t.fails(`select public.get_handoff_state('${id}')`, /booking_not_found/);
});

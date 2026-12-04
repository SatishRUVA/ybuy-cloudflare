// @vitest-environment node
import { LISTING, OTHER, OWNER, RENTER, buildSnapshot, openDb, type Db } from "./helpers/handoff-db";
import { asParty, charges, claimRow, fileClaim, returnedBooking, service } from "./helpers/charges-db";

/**
 * Phase 9c damage claims. Item value 20000, hold 5000, auto max 15000, deductible 5000, coverage
 * 15000. `unprotected` books without protection.
 */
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

const unprotected = { protectionCents: 0, totalCents: 1177 };
const status = (id: string) => t.one<string>("select status::text as r from public.bookings where id = $1", [id]);
const respond = (id: string, response: string, who = RENTER) =>
  asParty(t, who, "select public.respond_damage_claim($1, $2, 'note') as r", [id, response]);
const damage = async (id: string) => (await charges(t, id)).find((c) => c.kind === "damage") ?? null;

describe("caps", () => {
  it("unprotected: up to the declared item value, above the hold allowed, above the value refused", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await expect(fileClaim(t, id, 20001, { lossKind: "repair" })).rejects.toThrow(/claim_above_max/);
    await fileClaim(t, id, 6000);
    expect(await claimRow(t, id)).toMatchObject({ max_cents: 20000, protected: false, renter_cents: 6000, waiver_cents: 0 });
  });

  it("protected: min(item value, deductible + coverage) from the booking's terms", async () => {
    await t.db.query("update public.listings set item_value_cents = 30000 where id = $1", [LISTING]);
    const id = await returnedBooking(t);
    await t.db.query("update public.platform_config set protection_coverage_cents = 1, damage_waiver_deductible_cents = 1");
    await expect(fileClaim(t, id, 20001, { lossKind: "repair" })).rejects.toThrow(/claim_above_max/);
    await fileClaim(t, id, 20000, { lossKind: "repair" });
    expect(await claimRow(t, id)).toMatchObject({ max_cents: 20000, deductible_cents: 5000, coverage_cents: 15000 });
  });

  it("below damage_claim_min_cents refused; large claims need a loss kind", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await expect(fileClaim(t, id, 99)).rejects.toThrow(/claim_too_small/);
    await expect(fileClaim(t, id, 15001)).rejects.toThrow(/loss_kind_required/);
  });
});

describe("who and when", () => {
  it("owner only, during the review window; one claim per booking", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await expect(fileClaim(t, id, 1000, { as: RENTER, owner: RENTER })).rejects.toThrow(/not_allowed/);
    await fileClaim(t, id, 1000);
    await expect(fileClaim(t, id, 1000)).rejects.toThrow(/claim_exists/);

    const late = await returnedBooking(t, { amounts: unprotected, start: 7 });
    await t.db.query("update public.bookings set review_ends_at = now() - interval '1 minute' where id = $1", [late]);
    await expect(fileClaim(t, late, 1000)).rejects.toThrow(/not_allowed/);
  });

  it("renter only responds, before respond_by", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 1000);
    await expect(respond(id, "accept", OWNER)).rejects.toThrow(/not_allowed/);
    await t.db.query("update public.damage_claims set respond_by = now() - interval '1 second' where booking_id = $1", [id]);
    await expect(respond(id, "accept")).rejects.toThrow(/response_window_closed/);
  });

  it("evidence and claims are readable by the two parties only", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 16000, { lossKind: "replacement" });
    await asParty(t, OWNER, "select public.add_damage_claim_evidence($1, 'comparable_listing', null, 'https://example.com/tent', 17000) as r", [id]);
    const count = (who: string, table: string) => asParty<number>(t, who, `select count(*)::int as r from public.${table}`);
    expect(await count(RENTER, "damage_claim_evidence")).toBe(1);
    expect(await count(OWNER, "damage_claims")).toBe(1);
    expect(await count(OTHER, "damage_claim_evidence")).toBe(0);
    expect(await count(OTHER, "damage_claims")).toBe(0);
    await expect(
      asParty(t, RENTER, "select public.add_damage_claim_evidence($1, 'comparable_listing', null, 'https://example.com/x') as r", [id]),
    ).rejects.toThrow(/not_allowed/);
  });
});

describe("outcomes", () => {
  it("accepted small claim settles: above the hold -> hold captured + off-session remainder; booking completes", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 6000);
    await respond(id, "accept");
    expect(await claimRow(t, id)).toMatchObject({ status: "accepted", payable_cents: 6000 });
    expect(await damage(id)).toMatchObject({ amount_cents: 6000, from_hold_cents: 5000, off_session_cents: 1000 });
    expect(await status(id)).toBe("completed");
  });

  it("expiry counts as accepted", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 2000);
    await t.db.query("update public.damage_claims set respond_by = now() - interval '1 second' where booking_id = $1", [id]);
    expect(await service(t, "select public.expire_damage_claims() as r")).toBe(1);
    expect(await claimRow(t, id)).toMatchObject({ status: "expired", payable_cents: 2000 });
    expect(await status(id)).toBe("completed");
  });

  it("above damage_auto_max_cents -> manual review even when accepted or expired; dispute too", async () => {
    const a = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, a, 15001, { lossKind: "repair" });
    await respond(a, "accept");
    expect(await claimRow(t, a)).toMatchObject({ status: "manual_review", settled_at: null });

    const b = await returnedBooking(t, { amounts: unprotected, start: 7 });
    await fileClaim(t, b, 15001, { lossKind: "repair" });
    await t.db.query("update public.damage_claims set respond_by = now() - interval '1 second' where booking_id = $1", [b]);
    await service(t, "select public.expire_damage_claims() as r");
    expect(await claimRow(t, b)).toMatchObject({ status: "manual_review" });

    const c = await returnedBooking(t, { amounts: unprotected, start: 11 });
    await fileClaim(t, c, 1000);
    await respond(c, "dispute");
    expect(await claimRow(t, c)).toMatchObject({ status: "manual_review", renter_response: "dispute" });
    expect(await status(c)).toBe("owner_review");
    expect(await t.one<number>("select count(*)::int as r from public.ops_alerts where kind = 'damage_manual_review'")).toBe(3);
  });

  it("resolve: evidence required for large claims; payable = min(documented, declared, claimed)", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 18000, { lossKind: "repair" });
    await respond(id, "dispute");
    const claimId = (await claimRow(t, id)).id as string;
    await t.as("superuser");
    await t.fails(`select public.resolve_damage_claim('${claimId}', 10000, 'quote')`, /evidence_required/);
    await asParty(t, OWNER, "select public.add_damage_claim_evidence($1, 'comparable_listing', null, 'https://example.com/a', 19000) as r", [id]);
    const payable = (loss: number) =>
      t.one<number>(
        "select least($1::int, item_value_cents, amount_cents) as r from public.damage_claims where id = $2",
        [loss, claimId],
      );
    expect([await payable(10000), await payable(19000), await payable(25000)]).toEqual([10000, 18000, 18000]);
    await t.db.query(`select public.resolve_damage_claim('${claimId}', 10000, 'repair invoice 10000')`);
    expect(await claimRow(t, id)).toMatchObject({ status: "resolved", payable_cents: 10000, documented_loss_cents: 10000 });
    expect(await damage(id)).toMatchObject({ amount_cents: 10000 });
  });

  it("resolve applies the protected split to the payable amount", async () => {
    await t.db.query("update public.listings set item_value_cents = 30000 where id = $1", [LISTING]);
    const id = await returnedBooking(t);
    await fileClaim(t, id, 18000, { lossKind: "replacement" });
    await respond(id, "dispute");
    await asParty(t, OWNER, "select public.add_damage_claim_evidence($1, 'comparable_listing', null, 'https://example.com/b') as r", [id]);
    await t.db.query("select public.resolve_damage_claim(id, 12000, 'receipt') from public.damage_claims where booking_id = $1", [id]);
    expect(await claimRow(t, id)).toMatchObject({ payable_cents: 12000, renter_cents: 5000, waiver_cents: 7000 });
  });

  it("resolve_damage_claim is unavailable to anon/authenticated and service-role access is granted", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 1000);
    const claimId = (await claimRow(t, id)).id as string;
    for (const role of ["anon", "authenticated"] as const) {
      await t.as(role, role === "authenticated" ? OWNER : undefined);
      await t.fails(`select public.resolve_damage_claim('${claimId}', 1000, 'x')`, /permission denied|forbidden/);
    }
    await t.as("service_role");
    await t.fails(`select public.resolve_damage_claim('${claimId}', 1000, 'x')`, /claim_closed/);
  });

  it("withdraw: owner only, while open; the booking completes", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    await fileClaim(t, id, 1000);
    await expect(asParty(t, RENTER, "select public.withdraw_damage_claim($1) as r", [id])).rejects.toThrow(/not_allowed/);
    await asParty(t, OWNER, "select public.withdraw_damage_claim($1) as r", [id]);
    expect(await claimRow(t, id)).toMatchObject({ status: "withdrawn" });
    expect(await status(id)).toBe("completed");
    expect(await damage(id)).toBeNull();
  });

  it("the handoff state shows the claim and the renter's actions", async () => {
    const id = await returnedBooking(t, { amounts: unprotected });
    const owner = await asParty<{ claimLimits: Record<string, number> }>(t, OWNER, "select public.get_handoff_state($1) as r", [id]);
    expect(owner.claimLimits).toMatchObject({ minCents: 100, maxCents: 20000, autoMaxCents: 15000, protected: false });
    await fileClaim(t, id, 1000);
    const renter = await asParty<{ damageClaim: Record<string, unknown> }>(t, RENTER, "select public.get_handoff_state($1) as r", [id]);
    expect(renter.damageClaim).toMatchObject({ amountCents: 1000, renterCents: 1000, status: "open", actions: ["respond"] });
  });
});

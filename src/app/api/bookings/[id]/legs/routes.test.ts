// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }),
}));

import { POST as legAction } from "./[leg]/[action]/route";
import { POST as bookingAction } from "../handoff/[action]/route";
import { GET as handoffState } from "../handoff/route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const LEG = "80000000-0000-4000-8000-000000000001";

const post = (body?: unknown) =>
  new Request("http://x.test", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const leg = (action: string, body?: unknown, legId = LEG) =>
  legAction(post(body), { params: Promise.resolve({ id: BOOKING, leg: legId, action }) });
const booking = (action: string, body?: unknown) =>
  bookingAction(post(body), { params: Promise.resolve({ id: BOOKING, action }) });

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  rpc.mockResolvedValue({ data: { ok: true }, error: null });
});
afterEach(() => vi.clearAllMocks());

describe("leg actions", () => {
  it("401 without a session", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await leg("arrived")).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("404 for an unknown action or a bad id", async () => {
    expect((await leg("teleport")).status).toBe(404);
    expect((await leg("arrived", undefined, "not-a-uuid")).status).toBe(404);
  });

  it("maps each action to its RPC with the leg id", async () => {
    await leg("on-my-way");
    await leg("pin");
    await leg("verify", { pin: "123456" });
    await leg("reschedule", { slotStart: "2099-01-01T09:00:00Z" });
    expect(rpc.mock.calls).toEqual([
      ["mark_on_my_way", { p_leg: LEG }],
      ["issue_handoff_pin", { p_leg: LEG }],
      ["verify_handoff_pin", { p_leg: LEG, p_pin: "123456" }],
      ["propose_reschedule", { p_leg: LEG, p_slot_start: "2099-01-01T09:00:00Z", p_delivery_slot: null }],
    ]);
  });

  it("rejects a malformed PIN before the database", async () => {
    const res = await leg("verify", { pin: "12ab" });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "invalid_request" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("a wrong PIN is 200 ok:false so the attempt is kept", async () => {
    rpc.mockResolvedValueOnce({ data: { ok: false, error: "wrong_pin", attemptsLeft: 3 }, error: null });
    const res = await leg("verify", { pin: "000000" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, error: "wrong_pin", attemptsLeft: 3 });
  });

  it("maps database codes to statuses", async () => {
    for (const [code, status] of [
      ["not_giver", 403],
      ["pin_used", 409],
      ["pin_locked", 422],
      ["booking_not_found", 404],
    ] as const) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: code } });
      const res = await leg("verify", { pin: "123456" });
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ error: code });
    }
  });

  it("502 on an unexpected database error", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "connection reset by peer" } });
    expect((await leg("arrived")).status).toBe(502);
  });
});

describe("booking actions", () => {
  it("windows, review and reschedule answers reach their RPCs", async () => {
    await booking("windows", { pickupSlot: "2099-01-01T09:00:00Z" });
    await booking("complete-review");
    await booking("respond-reschedule", { proposalId: LEG, accept: true });
    expect(rpc.mock.calls).toEqual([
      ["choose_booking_windows", { target: BOOKING, p_pickup: "2099-01-01T09:00:00Z", p_return: null }],
      ["complete_owner_review", { target: BOOKING }],
      ["respond_reschedule", { p_proposal: LEG, p_accept: true }],
    ]);
  });

  it("rejects an empty windows request and a damage report without photos", async () => {
    expect((await booking("windows", {})).status).toBe(422);
    expect((await booking("damage", { note: "Scratch" })).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("GET state uses get_handoff_state", async () => {
    rpc.mockResolvedValueOnce({ data: { status: "ready" }, error: null });
    const res = await handoffState(new Request("http://x.test"), { params: Promise.resolve({ id: BOOKING }) });
    expect(await res.json()).toMatchObject({
      status: "ready",
      photoLimits: { min: 1, max: 6 },
      clock: { serverNow: expect.any(String) },
    });
    expect(rpc).toHaveBeenCalledWith("get_handoff_state", { target: BOOKING });
  });
});

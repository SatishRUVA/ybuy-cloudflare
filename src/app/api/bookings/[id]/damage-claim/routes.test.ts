// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }),
}));

import { POST as file } from "./route";
import { POST as claimAction } from "./[action]/route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const post = (body?: unknown) =>
  new Request("http://x.test", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });
const fileClaim = (body: unknown, id = BOOKING) => file(post(body), { params: Promise.resolve({ id }) });
const act = (action: string, body?: unknown) =>
  claimAction(post(body), { params: Promise.resolve({ id: BOOKING, action }) });

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  rpc.mockResolvedValue({ data: { status: "owner_review" }, error: null });
});
afterEach(() => vi.clearAllMocks());

describe("POST /damage-claim", () => {
  it("401 without a session; 404 for a bad id", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    expect((await fileClaim({})).status).toBe(401);
    expect((await fileClaim({}, "nope")).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes integer cents and the loss kind to file_damage_claim", async () => {
    const res = await fileClaim({ amountCents: 16000, description: " Torn ", photos: ["b/1.webp"], lossKind: "repair" });
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("file_damage_claim", {
      target: BOOKING,
      p_amount: 16000,
      p_description: "Torn",
      p_photos: ["b/1.webp"],
      p_loss_kind: "repair",
    });
  });

  it("rejects fractional or missing amounts before the database", async () => {
    for (const body of [{ amountCents: 10.5, description: "x", photos: [] }, { description: "x", photos: [] }]) {
      expect((await fileClaim(body)).status).toBe(422);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("maps database codes", async () => {
    for (const [code, status] of [
      ["claim_above_max", 422],
      ["claim_exists", 409],
      ["not_allowed", 422],
      ["booking_not_found", 404],
    ] as const) {
      rpc.mockResolvedValueOnce({ data: null, error: { message: code, details: JSON.stringify({ maxCents: 20000 }) } });
      const res = await fileClaim({ amountCents: 30000, description: "x", photos: ["b/1.webp"] });
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ error: code });
    }
  });
});

describe("POST /damage-claim/:action", () => {
  it("respond, withdraw, evidence and note map to their functions", async () => {
    await act("respond", { response: "dispute", note: "It was like that" });
    await act("withdraw", {});
    await act("evidence", { kind: "comparable_listing", url: "https://example.com/tent", amountCents: 9000 });
    await act("note", { note: "Photos attached" });
    expect(rpc.mock.calls).toEqual([
      ["respond_damage_claim", { target: BOOKING, p_response: "dispute", p_note: "It was like that" }],
      ["withdraw_damage_claim", { target: BOOKING }],
      [
        "add_damage_claim_evidence",
        {
          target: BOOKING,
          p_kind: "comparable_listing",
          p_path: null,
          p_url: "https://example.com/tent",
          p_amount: 9000,
          p_note: null,
        },
      ],
      ["damage_claim_renter_note", { target: BOOKING, p_note: "Photos attached" }],
    ]);
  });

  it("unknown action 404; a comparable listing needs an https link", async () => {
    expect((await act("resolve", {})).status).toBe(404);
    expect((await act("file", {})).status).toBe(404);
    expect((await act("evidence", { kind: "comparable_listing", path: "b/x.webp" })).status).toBe(422);
    expect((await act("evidence", { kind: "receipt", url: "http://example.com" })).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("late response is 409", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "response_window_closed" } });
    expect((await act("respond", { response: "accept" })).status).toBe(409);
  });
});

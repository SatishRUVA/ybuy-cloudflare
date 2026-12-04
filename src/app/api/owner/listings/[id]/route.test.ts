// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const remove = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({
    auth: { getUser },
    rpc,
    storage: { from: () => ({ remove }) },
  }),
}));

import { POST as archive } from "./archive/route";
import { POST as pause } from "./pause/route";
import { DELETE as del } from "./route";

const ctx = { params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }) };
const post = (body?: unknown) =>
  new Request("http://x/api", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  remove.mockResolvedValue({ error: null });
});

describe("DELETE /api/owner/listings/[id]", () => {
  it("removes the draft's photos from Storage", async () => {
    rpc.mockResolvedValue({ data: { deleted: true, objects: ["o/l/a/w320.webp", "o/l/a/w640.webp"] }, error: null });
    const res = await del(new Request("http://x", { method: "DELETE" }), ctx);
    expect(res.status).toBe(200);
    expect(remove).toHaveBeenCalledWith(["o/l/a/w320.webp", "o/l/a/w640.webp"]);
  });

  it("still succeeds when photo cleanup fails", async () => {
    rpc.mockResolvedValue({ data: { deleted: true, objects: ["x"] }, error: null });
    remove.mockResolvedValue({ error: { message: "boom" } });
    const res = await del(new Request("http://x", { method: "DELETE" }), ctx);
    expect(res.status).toBe(200);
  });

  it("refuses a live listing", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "not_draft" } });
    const res = await del(new Request("http://x", { method: "DELETE" }), ctx);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("not_draft");
    expect(remove).not.toHaveBeenCalled();
  });

  it("needs a signed-in owner", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    const res = await del(new Request("http://x", { method: "DELETE" }), ctx);
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("POST archive", () => {
  it("archives", async () => {
    rpc.mockResolvedValue({ data: { status: "archived" }, error: null });
    const res = await archive(post(), ctx);
    expect(await res.json()).toEqual({ status: "archived" });
  });

  it.each(["has_upcoming_bookings", "auction_open"])("refuses with %s and a reason", async (code) => {
    rpc.mockResolvedValue({ data: null, error: { message: code } });
    const res = await archive(post(), ctx);
    const body = await res.json();
    expect(res.status).toBe(422);
    expect(body.error).toBe(code);
    expect(body.message).toMatch(/archive/);
  });
});

describe("POST pause", () => {
  it("rejects a bad body", async () => {
    expect((await pause(post({ paused: "yes" }), ctx)).status).toBe(400);
  });

  it("resume without payouts is a 422 input refusal", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "connect_required" } });
    const res = await pause(post({ paused: false }), ctx);
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "connect_required" });
    expect(rpc).toHaveBeenCalledWith("listing_set_paused", { target: "11111111-1111-4111-8111-111111111111", p_paused: false });
  });
});

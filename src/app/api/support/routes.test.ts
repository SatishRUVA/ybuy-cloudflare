// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const signOut = vi.fn();
const updateUserById = vi.fn();
const anonRpc = vi.fn();
vi.mock("@/lib/supabase/anon", () => ({ getSupabaseAnonClient: () => ({ rpc: anonRpc }) }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ rpc, auth: { getUser, signOut } }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  getSupabaseAdminClient: () => ({ auth: { admin: { updateUserById } } }),
}));

import { POST as del } from "../me/delete/route";
import { POST } from "./route";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const post = (body?: unknown) =>
  new Request("http://x.test", { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

beforeEach(() => {
  getUser.mockResolvedValue({ data: { user: { id: "user-1" } } });
  rpc.mockResolvedValue({ data: { id: "x" }, error: null });
  updateUserById.mockResolvedValue({ error: null });
  anonRpc.mockResolvedValue({ data: { id: "x" }, error: null });
});
afterEach(() => vi.clearAllMocks());

describe("POST /api/support", () => {
  it("signed out: needs a reply email and only allows contact; rate limit maps to 429", async () => {
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(post({ kind: "contact", topic: "a", message: "b" }))).status).toBe(422);
    expect((await POST(post({ kind: "problem", topic: "a", message: "b", email: "a@b.co" }))).status).toBe(422);
    expect(anonRpc).not.toHaveBeenCalled();
    expect((await POST(post({ kind: "contact", topic: "a", message: "b", email: "a@b.co" }))).status).toBe(200);
    expect(anonRpc).toHaveBeenCalledWith("submit_public_support_request", expect.objectContaining({ p_email: "a@b.co" }));
    anonRpc.mockResolvedValueOnce({ data: null, error: { message: "rate_limited" } });
    expect((await POST(post({ kind: "contact", topic: "a", message: "b", email: "a@b.co" }))).status).toBe(429);
  });

  it("requires a valid body when signed in", async () => {
    for (const body of [{}, { kind: "x", topic: "a", message: "b" }, { kind: "contact", topic: "a", message: "" }]) {
      expect((await POST(post(body))).status).toBe(422);
    }
    expect(rpc).not.toHaveBeenCalled();
  });

  it("passes the booking and maps the rate limit", async () => {
    expect((await POST(post({ kind: "problem", topic: " Dirty ", message: "Bad", bookingId: BOOKING }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("submit_support_request", {
      p_kind: "problem",
      p_topic: "Dirty",
      p_message: "Bad",
      p_booking: BOOKING,
    });
    rpc.mockResolvedValueOnce({ data: null, error: { message: "rate_limited" } });
    expect((await POST(post({ kind: "contact", topic: "a", message: "b" }))).status).toBe(429);
  });
});

describe("POST /api/me/delete", () => {
  it("needs the DELETE confirmation", async () => {
    expect((await del(post({ confirm: "yes" }))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("does not touch the auth user when the database blocks deletion", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "deletion_blocked", details: '{"rentals":1}' } });
    const res = await del(post({ confirm: "DELETE" }));
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ error: "deletion_blocked", detail: { rentals: 1 } });
    expect(updateUserById).not.toHaveBeenCalled();
  });

  it("anonymizes in the database without banning or calling the auth admin API", async () => {
    expect((await del(post({ confirm: "DELETE" }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("delete_my_account", {});
    expect(updateUserById).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalled();
  });
});

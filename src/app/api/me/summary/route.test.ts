// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ getSupabaseServerClient: async () => ({ rpc, auth: { getUser } }) }));

import { GET } from "./route";

beforeEach(() => {
  rpc.mockReset();
  getUser.mockReset();
});

it("401 when signed out", async () => {
  getUser.mockResolvedValue({ data: { user: null } });
  expect((await GET()).status).toBe(401);
  expect(rpc).not.toHaveBeenCalled();
});

it("returns unread counts and the unpaid balance from the database", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  rpc.mockImplementation(async (fn: string) =>
    fn === "get_viewer_unread"
      ? { data: { messages: 2, notifications: 5 }, error: null }
      : { data: fn === "my_unpaid_balance_cents" ? 5000 : null, error: null },
  );
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ unread: { messages: 2, notifications: 5 }, unpaidBalanceCents: 5000 });
  expect(rpc).toHaveBeenCalledWith("get_viewer_unread", {});
  expect(rpc).toHaveBeenCalledWith("my_unpaid_balance_cents", {});
});

it("502 when the database call fails", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  rpc.mockResolvedValue({ data: null, error: { message: "Boom failure" } });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect((await GET()).status).toBe(502);
});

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

it("returns unread counts from get_viewer_unread", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  rpc.mockResolvedValue({ data: { messages: 2, notifications: 5 }, error: null });
  const res = await GET();
  expect(res.status).toBe(200);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toEqual({ unread: { messages: 2, notifications: 5 } });
  expect(rpc).toHaveBeenCalledWith("get_viewer_unread", {});
});

it("502 when the database call fails", async () => {
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  rpc.mockResolvedValue({ data: null, error: { message: "Boom failure" } });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  expect((await GET()).status).toBe(502);
});

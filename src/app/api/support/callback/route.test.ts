// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({ auth: { getUser: mocks.getUser }, rpc: mocks.rpc }),
}));

import { GET, POST } from "./route";

beforeEach(() => {
  mocks.rpc.mockReset();
  mocks.getUser.mockResolvedValue({ data: { user: { id: "00000000-0000-4000-8000-000000000001" } } });
});

it("returns the masked callback state", async () => {
  mocks.rpc.mockResolvedValue({ data: { phoneMasked: "(•••) •••-4821", current: null, windows: [] }, error: null });
  const response = await GET();
  expect(response.status).toBe(200);
  expect(JSON.stringify(await response.json())).not.toContain("4025554821");
});

it("rejects a client-supplied phone and sends only the callback fields to the RPC", async () => {
  const body = { start: "2026-12-08T20:00:00Z", topic: "Booking" };
  const request = (data: unknown) => new Request("http://localhost/api/support/callback", {
    method: "POST", body: JSON.stringify(data),
  });
  const invalid = await POST(request({ ...body, phone: "+14025559876" }));
  expect(invalid.status).toBe(422);
  expect(mocks.rpc).not.toHaveBeenCalled();
  mocks.rpc.mockResolvedValue({ data: { id: "ok" }, error: null });
  expect((await POST(request(body))).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("request_callback", {
    p_start: body.start, p_topic: "Booking", p_booking: null, p_note: null, p_ticket: null,
  });
});

it("requires a signed-in user", async () => {
  mocks.getUser.mockResolvedValue({ data: { user: null } });
  expect((await GET()).status).toBe(401);
});

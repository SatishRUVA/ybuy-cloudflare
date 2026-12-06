// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const rpc = vi.fn();
const getUser = vi.fn();
const download = vi.fn();
vi.mock("@/lib/supabase/server", () => ({
  getSupabaseServerClient: async () => ({
    auth: { getUser },
    rpc,
    storage: { from: () => ({ download }) },
    from: () => ({
      select: () => ({
        eq: async () => ({
          data: [
            { id: "c-tools", name: "Tools" },
            { id: "c-camp", name: "Camping" },
          ],
        }),
      }),
    }),
  }),
}));

import { POST } from "./route";

const LISTING = "11111111-1111-4111-8111-111111111111";
const ctx = { params: Promise.resolve({ id: LISTING }) };
const PATH = `u1/${LISTING}/photo-a`;
const post = (body: unknown) => new Request("http://x.test", { method: "POST", body: JSON.stringify(body) });
const reply = (content: unknown) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const good = { title: "Cordless drill with two batteries", description: "A yellow cordless drill with a carry case.", category: "tools" };

const fetchMock = vi.fn();
const finishCalls = () => rpc.mock.calls.filter(([n]) => n === "ai_draft_finish").map(([, a]) => a);

beforeEach(() => {
  process.env.OPENROUTER_API_KEY = "or-test-key";
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  download.mockResolvedValue({ data: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }), error: null });
  rpc.mockImplementation(async (name: string) =>
    name === "ai_draft_reserve"
      ? { data: { usageId: "use-1", model: "vision/model", timeoutSeconds: 20 }, error: null }
      : { data: null, error: null },
  );
  fetchMock.mockResolvedValue(reply(JSON.stringify(good)));
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete process.env.OPENROUTER_API_KEY;
});

describe("POST /api/owner/listings/[id]/ai-draft", () => {
  it.each(["image/webp", "image/jpeg"])("returns a validated draft using the downloaded %s MIME type", async (type) => {
    download.mockResolvedValue({ data: new Blob([new Uint8Array([1, 2, 3])], { type }), error: null });
    const res = await POST(post({ paths: [PATH] }), ctx);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ title: good.title, description: good.description, categoryId: "c-tools" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer or-test-key");
    const sent = JSON.parse(init.body as string);
    expect(sent.model).toBe("vision/model");
    expect(JSON.stringify(sent.messages)).toContain(`data:${type};base64,AQID`);
    expect(download).toHaveBeenCalledWith(`${PATH}/w640.webp`);
    expect(finishCalls()).toEqual([expect.objectContaining({ p_usage: "use-1", p_status: "ok" })]);
  });

  it("an unknown category comes back as null", async () => {
    fetchMock.mockResolvedValue(reply(JSON.stringify({ ...good, category: "Spaceships" })));
    expect((await (await POST(post({ paths: [PATH] }), ctx)).json()).categoryId).toBeNull();
  });

  it.each([
    ["not JSON", "here is your listing!"],
    ["extra keys", JSON.stringify({ ...good, price: 10 })],
    ["a title over 100 characters", JSON.stringify({ ...good, title: "x".repeat(101) })],
    ["a description over 600 characters", JSON.stringify({ ...good, description: "x".repeat(601) })],
    ["a price in the text", JSON.stringify({ ...good, description: "Rent it for $25 a day." })],
    ["contact details", JSON.stringify({ ...good, description: "Email me at a@b.co" })],
  ])("rejects %s and falls back to manual entry", async (_name, content) => {
    fetchMock.mockResolvedValue(reply(content));
    const res = await POST(post({ paths: [PATH] }), ctx);
    expect(res.status).toBe(502);
    const body = await res.json();
    expect(body.error).toBe("ai_failed");
    expect(body.message).toMatch(/type the title and description yourself/);
    expect(finishCalls()[0]).toMatchObject({ p_status: "invalid" });
  });

  it("a provider error or timeout is a friendly failure", async () => {
    fetchMock.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    expect((await POST(post({ paths: [PATH] }), ctx)).status).toBe(502);
    expect(console.warn).toHaveBeenCalledWith("[ai-draft] provider returned non-2xx", { status: 500 });
    fetchMock.mockRejectedValueOnce(Object.assign(new Error("t"), { name: "TimeoutError" }));
    const res = await POST(post({ paths: [PATH] }), ctx);
    expect(res.status).toBe(502);
    expect((await res.json()).message).toMatch(/yourself/);
    expect(finishCalls().map((a) => (a as { p_status: string }).p_status)).toEqual(["failed", "failed"]);
  });

  it.each(["ai_daily_limit", "ai_listing_limit"])("%s maps to 429 and never calls the model", async (code) => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: code } });
    const res = await POST(post({ paths: [PATH] }), ctx);
    expect(res.status).toBe(429);
    expect((await res.json()).error).toBe(code);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is unavailable without a key, and doesn't use up a draft", async () => {
    delete process.env.OPENROUTER_API_KEY;
    const res = await POST(post({ paths: [PATH] }), ctx);
    expect(res.status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses other people's photos, empty lists and signed-out callers", async () => {
    expect((await POST(post({ paths: [`u2/${LISTING}/x`] }), ctx)).status).toBe(422);
    expect((await POST(post({ paths: [`u1/${LISTING}/../x`] }), ctx)).status).toBe(422);
    expect((await POST(post({ paths: [] }), ctx)).status).toBe(422);
    getUser.mockResolvedValue({ data: { user: null } });
    expect((await POST(post({ paths: [PATH] }), ctx)).status).toBe(401);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a missing photo in storage fails softly", async () => {
    download.mockResolvedValue({ data: null, error: { message: "not found" } });
    expect((await POST(post({ paths: [PATH] }), ctx)).status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { deliverOpsAlerts, renderEmail } from "./email";

const ALERT = "90000000-0000-4000-8000-000000000001";

describe("ops alert emails (Phase 9d)", () => {
  it("sends each claimed alert once (stable key) and releases a failed send", async () => {
    const rpc = vi.fn(async (fn: string) => ({
      data:
        fn === "claim_ops_alert_emails"
          ? [
              { id: ALERT, kind: "dispute_opened", ref: "dp_1", bookingId: null, detail: { amountCents: 1500 }, createdAt: "2026-11-27T00:00:00Z", to: "ops@example.com" },
              { id: ALERT.replace("1", "2"), kind: "payout_failed", ref: "x", bookingId: null, detail: {}, createdAt: "2026-11-27T00:00:00Z", to: "ops@example.com" },
            ]
          : null,
      error: null,
    }));
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: "em_1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: "rate limited" }), { status: 429 }));
    const out = await deliverOpsAlerts({ rpc } as never, "re_key", "YBuy <ops@ybuy.test>", { fetchFn });
    expect(out).toEqual({ sent: 1, failed: 1 });
    const [, init] = fetchFn.mock.calls[0]!;
    expect((init as RequestInit).headers).toMatchObject({ "idempotency-key": `ops-${ALERT}` });
    expect(JSON.parse((init as RequestInit).body as string)).toMatchObject({ to: ["ops@example.com"], subject: "[YBuy ops] dispute_opened dp_1" });
    expect(rpc).toHaveBeenCalledWith("mark_ops_alert_email", { p_id: ALERT, p_sent: true });
    expect(rpc).toHaveBeenCalledWith("mark_ops_alert_email", { p_id: ALERT.replace("1", "2"), p_sent: false });
  });

  it("nothing claimed (ops_alert_email unset) sends nothing", async () => {
    const rpc = vi.fn(async () => ({ data: [], error: null }));
    const fetchFn = vi.fn();
    expect(await deliverOpsAlerts({ rpc } as never, "re_key", "from", { fetchFn })).toEqual({ sent: 0, failed: 0 });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

it("a notification without a booking links to the notifications page", () => {
  const r = renderEmail(
    {
      id: ALERT,
      kind: "notification",
      recipientRole: "owner",
      to: "o@example.com",
      firstName: "Olivia",
      bookingId: null,
      listingTitle: null,
      startDate: null,
      endDate: null,
      title: "Listings paused for review",
      body: "Support will review and contact you.",
      notificationType: "listings_paused",
    },
    "https://ybuy.test/",
  );
  expect(r.subject).toBe("Listings paused for review");
  expect(r.text).toContain("Listings paused for review.");
  expect(r.text).toContain("https://ybuy.test/notifications");
});

it("links a missed callback notification to the callback step", () => {
  const email = renderEmail({
    id: ALERT, kind: "notification", recipientRole: "renter", to: "r@example.com",
    firstName: null, bookingId: null, listingTitle: null, startDate: null, endDate: null,
    title: "We missed you", body: "Choose another window.", notificationType: "callback_no_answer",
  }, "https://ybuy.test");
  expect(email.text).toContain("https://ybuy.test/help?help=callback");
});

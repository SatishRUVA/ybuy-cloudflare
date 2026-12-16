// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { deliverOpsAlerts, renderEmail, renderOpsAlert } from "./email";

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

it("links a support reply to the requests on Help", () => {
  const email = renderEmail({
    id: ALERT, kind: "notification", recipientRole: "renter", to: "r@example.com",
    firstName: "Rae", bookingId: null, listingTitle: null, startDate: null, endDate: null,
    title: "Support replied to SP-ABC123", body: "Open the booking and choose Change time.", notificationType: "support_reply",
  }, "https://ybuy.test");
  expect(email.text).toContain("Open the booking and choose Change time.");
  expect(email.text).toContain("https://ybuy.test/help#requests-h");
});

describe("times in emails (Times rule)", () => {
  const refund = {
    id: ALERT, kind: "payment_refunded" as const, recipientRole: "renter" as const, to: "r@example.com",
    firstName: "Rae", bookingId: ALERT, listingTitle: "Kayak", startDate: "2027-07-02", endDate: "2027-07-04",
    quantity: 1, handoff: "pickup" as const, totalCents: 5000, ownerShareCents: 4500, refundCents: 5000,
    holdExpiresAt: "2027-07-01T19:30:00Z",
  };

  it("prints the hold end in the recipient's profile zone with its abbreviation", () => {
    const r = renderEmail({ ...refund, timeZone: "America/Los_Angeles", listingTimeZone: "America/Chicago" }, "https://ybuy.test");
    expect(r.text).toContain("hold on these dates ended (Jul 1, 12:30pm PT)");
  });

  it("falls back to the listing zone, then Central", () => {
    expect(renderEmail({ ...refund, timeZone: null, listingTimeZone: "America/New_York" }, "x").text).toContain("(Jul 1, 3:30pm ET)");
    expect(renderEmail({ ...refund, timeZone: "Bogus/Zone" }, "x").text).toContain("(Jul 1, 2:30pm CT)");
  });

  it("staff emails show the desk zone and exact UTC", () => {
    const r = renderOpsAlert({ id: ALERT, kind: "payout_failed", ref: "x", bookingId: null, detail: {}, createdAt: "2027-01-05T03:04:05Z", to: "ops@example.com" });
    expect(r.text).toContain("Raised: Jan 4, 2027, 9:04pm CT (2027-01-05 03:04:05 UTC)");
  });
});

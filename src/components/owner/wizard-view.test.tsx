// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WizardConfig, WizardData } from "@/lib/api/schemas/owner-listing";
import { WizardView } from "./wizard-view";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});
vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

const config = {
  ownerId: "o",
  photos: { min: 1, max: 4, maxBytes: 3_145_728, minEdgePx: 400, acceptedTypes: ["image/jpeg"] },
  pricing: { maxRentalDays: 30, weeklyMinDays: 7, monthlyMinDays: 30, maxDiscountBps: 9900, suggestedRateBps: 600, suggestedRateMinCents: 500 },
  window: { maxAdvanceDays: 180, maxOpenDays: 30, noticeOptions: [0, 1, 2], sameDayMinLeadMinutes: 120, closeReminderDays: 3, maxBlockedRanges: 50 },
  handoff: { presets: [{ id: "am", label: "Mornings", open: "08:00", close: "12:00" }], pickupSlotMinutes: 60, deliverySlotMinutes: 180, defaultSlotCapacity: 1, maxSlotCapacity: 10, maxTurnaroundDays: 3, maxDeliveryFeeCents: 10_000, defaultRadiusMiles: 10, maxRadiusMiles: 25, maxInstallationFeeCents: 10_000 },
  bidding: {},
  categories: [{ id: "c1", name: "Tools" }],
  payouts: { detailsSubmitted: false, payoutsEnabled: false },
} as unknown as WizardConfig;

const data: WizardData = {
  id: "11111111-1111-1111-1111-111111111111",
  status: "draft",
  wizardStep: 3,
  updatedAt: "t0",
  reviewNote: null,
  title: "Cordless drill with batteries",
  description: "Works well, two batteries included.",
  categoryId: "c1",
  itemValueCents: 14_000,
  photos: [{ path: "o/1/a", url: null }],
  pricing: { dailyRateCents: 900, quantity: 1, weeklyDiscountBps: 1000, monthlyDiscountBps: 2500 },
  window: null,
  blocked: [],
  timezone: "America/Chicago",
  pickupHours: [],
  turnaroundDays: 0,
  handoff: null,
  locks: { upcomingBookings: 0, minQuantity: 1, quantityLocked: false, itemValueLocked: false, deliveryLocked: false, installationLocked: false, auctionLocked: false, lockedRanges: [] },
};

describe("WizardView (3 screens)", () => {
  beforeEach(() => push.mockReset());

  it("saves both steps on the Price screen in order, chaining updatedAt, then opens Pickup", async () => {
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ updatedAt: `t${calls.length}` }), { status: 200 });
    }));
    render(<WizardView data={data} config={config} initialStep="pricing" connectResult={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith(`/owner/listings/${data.id}/edit?step=handoff`));
    expect(calls.map((c) => c.url.split("/").pop())).toEqual(["pricing", "availability"]);
    expect(calls[0]?.body.expectedUpdatedAt).toBe("t0");
    expect(calls[1]?.body.expectedUpdatedAt).toBe("t1");
    expect(calls[0]?.body.weeklyDiscountBps).toBe(1000);
  });

  it("does not save when a form on the screen is incomplete", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<WizardView data={{ ...data, pricing: null }} config={config} initialStep="pricing" connectResult={null} />);
    await userEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
    expect(await screen.findByText(/daily price of at least \$1/)).toBeInTheDocument();
  });
});

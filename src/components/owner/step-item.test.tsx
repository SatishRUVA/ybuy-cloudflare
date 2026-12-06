// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { IMAGE_VARIANT_WIDTHS } from "@/lib/images/variants";
import type * as CompressModule from "@/lib/images/compress";
import type * as WizardClientModule from "./wizard-client";
import { StepItem } from "./step-item";
import { StepPhotos } from "./step-photos";
import type { StepProps } from "./step-shell";

const upload = vi.fn();
const prepare = vi.fn();
const draft = vi.fn();
vi.mock("@/lib/supabase/lazy", () => ({
  loadSupabaseBrowserClient: async () => ({ storage: { from: () => ({ upload }) } }),
}));
vi.mock("@/lib/images/compress", async (original) => ({
  ...await original<typeof CompressModule>(),
  prepareListingPhoto: (...args: unknown[]) => prepare(...args),
}));
vi.mock("./wizard-client", async (original) => ({
  ...await original<typeof WizardClientModule>(),
  requestAiDraft: (...args: unknown[]) => draft(...args),
}));

const props: StepProps = {
  data: {
    id: "listing", status: "draft", wizardStep: 1, updatedAt: "t0", reviewNote: null,
    title: "", description: "", categoryId: null, itemValueCents: 0, photos: [],
    pricing: null, window: null, blocked: [], timezone: null, pickupHours: [],
    turnaroundDays: 0, handoff: null,
    locks: {
      upcomingBookings: 0, minQuantity: 1, quantityLocked: false, itemValueLocked: false,
      deliveryLocked: false, installationLocked: false, auctionLocked: false, lockedRanges: [],
    },
  },
  config: {
    ownerId: "owner",
    photos: { min: 1, max: 4, maxBytes: 3_145_728, minEdgePx: 400, acceptedTypes: ["image/jpeg"] },
    categories: [{ id: "tools", name: "Tools" }],
    pricing: {
      maxRentalDays: 30, weeklyMinDays: 7, monthlyMinDays: 30, maxDiscountBps: 9900,
      suggestedRateBps: 600, suggestedRateMinCents: 500,
    },
    window: {
      maxAdvanceDays: 180, maxOpenDays: 30, noticeOptions: [0, 1, 2],
      sameDayMinLeadMinutes: 120, closeReminderDays: 3, maxBlockedRanges: 50,
    },
    handoff: {
      presets: [], pickupSlotMinutes: 60, deliverySlotMinutes: 180, defaultSlotCapacity: 1,
      maxSlotCapacity: 10, maxTurnaroundDays: 3, maxDeliveryFeeCents: 10_000,
      defaultRadiusMiles: 10, maxRadiusMiles: 25, maxInstallationFeeCents: 10_000,
    },
    bidding: {
      minStartDays: 1, floorBps: 1000, capBps: 10_000, incrementCents: 100,
      closeBeforePickupHours: 24, antiSnipeWindowSeconds: 60, antiSnipeExtensionSeconds: 60,
      antiSnipeMaxSeconds: 300, paymentMinutes: 30,
    },
    payouts: { detailsSubmitted: false, payoutsEnabled: false },
  },
  error: null, saving: false, save: vi.fn().mockResolvedValue(true), back: vi.fn(), preview: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:jpeg-preview");
  prepare.mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
  upload.mockResolvedValue({ error: null });
  draft.mockResolvedValue({
    ok: true, value: { title: "Cordless drill", description: "A drill with batteries.", categoryId: "tools" },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const choose = () => fireEvent.change(screen.getByLabelText("Choose photos", { selector: "input" }), {
  target: { files: [new File(["original"], "iphone.jpg", { type: "image/jpeg" })] },
});

describe.each([["StepItem", StepItem], ["StepPhotos", StepPhotos]] as const)("%s photo uploads", (_name, Step) => {
  it.each([
    { code: "InvalidMimeType", status: 415, message: "Rejected" },
    { code: "EntityTooLarge", status: 400, message: "Rejected" },
    { statusCode: "415", message: "mime type image/jpeg is not supported" },
    { statusCode: "413", message: "Rejected" },
    { statusCode: "400", message: "The object exceeded the maximum allowed size" },
  ])("gives a photo recovery message for a MIME/size rejection: %j", async (error) => {
    upload.mockResolvedValue({ error });
    render(<Step {...props} />);
    choose();
    expect(await screen.findByText("This photo type isn't supported. Try another photo.")).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).not.toBeInTheDocument();
    expect(draft).not.toHaveBeenCalled();
  });

  it.each([
    new TypeError("Failed to fetch"),
    { name: "StorageUnknownError", message: "Load failed" },
  ])("keeps connection guidance for network errors: %j", async (error) => {
    upload.mockRejectedValue(error);
    render(<Step {...props} />);
    choose();
    expect(await screen.findByText("The upload didn't finish. Check your connection and try again.")).toBeInTheDocument();
  });

  it("does not blame the connection for other storage failures", async () => {
    upload.mockResolvedValue({ error: { status: 403, message: "new row violates row-level security policy" } });
    render(<Step {...props} />);
    choose();
    expect(await screen.findByText("We couldn't upload this photo. Try again.")).toBeInTheDocument();
    expect(screen.queryByText(/Check your connection/)).not.toBeInTheDocument();
  });

  it("uploads JPEG variants under .webp names, previews them and starts an AI draft", async () => {
    render(<Step {...props} />);
    choose();
    await waitFor(() => expect(draft).toHaveBeenCalledTimes(1));
    const key = draft.mock.calls[0]?.[1]?.[0];
    expect(key).toMatch(/^owner\/listing\//);
    expect(upload).toHaveBeenCalledTimes(IMAGE_VARIANT_WIDTHS.length);
    for (const width of IMAGE_VARIANT_WIDTHS) {
      expect(upload).toHaveBeenCalledWith(
        `${key}/w${width}.webp`,
        expect.objectContaining({ type: "image/jpeg" }),
        expect.objectContaining({ contentType: "image/jpeg", upsert: false }),
      );
    }
    expect(screen.getByAltText(/Photo 1/)).toHaveAttribute("src", "blob:jpeg-preview");
  });
});

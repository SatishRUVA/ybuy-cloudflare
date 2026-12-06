import { afterEach, expect, it, vi } from "vitest";

const config = {
  environment: "development",
  auth: { providers: [], emailResendSeconds: 60 },
  rewards: { enabled: true, signupPoints: 500, valueOf100PointsCents: 100 },
  legal: { termsVersion: "1", termsUrl: "/terms", privacyUrl: "/privacy" },
  features: { bidMaxCap: false, bidStartFloor: false, aiListingDraft: false },
  featureFlags: {},
  security: { staffMfaRequired: true },
  avatar: { maxInputBytes: 1, minEdgePx: 1, outputPx: 1, acceptedTypes: [] },
  places: { minChars: 1, debounceMs: 1, countries: ["us"] },
  support: { phone: null, timezone: "Bad/Zone", hours: {}, holidays: [], callbackEnabled: false, slotsPerWindow: 4, windowMinutes: 120, businessDays: 2 },
  listing: {
    photos: { min: 1, max: 1, maxBytes: 1, minEdgePx: 1, acceptedTypes: [] },
    pricing: { maxRentalDays: 1, weeklyDiscountMinDays: 1, monthlyDiscountMinDays: 1, maxDiscountBps: 0, suggestedRateBps: 1, suggestedRateMinCents: 0, ownerFeeBps: 800 },
    window: { maxAdvanceDays: 0, maxOpenDays: 1, noticeOptions: [0], sameDayMinLeadMinutes: 0, closeReminderDays: 0, maxBlockedRanges: 1 },
    handoff: { presets: [], pickupSlotMinutes: 1, deliverySlotMinutes: 1, defaultSlotCapacity: 1, maxSlotCapacity: 1, maxTurnaroundDays: 0, maxDeliveryFeeCents: 0, defaultDeliveryRadiusMiles: 1, maxDeliveryRadiusMiles: 1, maxInstallationFeeCents: 0 },
    bidding: { minStartDays: 0, floorBps: 1, capBps: 1, incrementCents: 1, closeBeforePickupHours: 0, antiSnipeWindowSeconds: 0, antiSnipeExtensionSeconds: 0, antiSnipeMaxSeconds: 0, paymentMinutes: 1 },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
});

it("preserves existing public configuration fields", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(config))));
  const { getAppConfig } = await import("./config");
  const parsed = await getAppConfig();
  expect(parsed.security).toEqual({ staffMfaRequired: true });
  expect(parsed.listing.pricing.ownerFeeBps).toBe(800);
});

it("logs an invalid support schedule only once and fails closed", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(config))));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { getAppConfig } = await import("./config");
  const parsed = await getAppConfig();
  await getAppConfig();
  expect(parsed.support.schedule).toBeNull();
  expect(log).toHaveBeenCalledTimes(1);
});

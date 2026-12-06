import { z } from "zod";

export const AuthProviderIdSchema = z.enum(["google", "facebook", "email", "apple"]);
export type AuthProviderId = z.infer<typeof AuthProviderIdSchema>;

/**
 * Platform configuration served by the backend (GET /config, docs/api-gaps.md#config).
 * Components read business limits from here; nothing in this shape is hard-coded in UI code.
 */
export const AppConfigSchema = z.looseObject({
  environment: z.enum(["development", "staging", "production"]),
  auth: z.looseObject({
    /** Launch: Google and email enabled. Facebook and Apple kept as disabled options (docs/auth-setup.md §5, §7). */
    providers: z.array(z.looseObject({ id: AuthProviderIdSchema, enabled: z.boolean() })),
    /** Seconds before "Resend" is allowed (matches the Supabase OTP rate limit). */
    emailResendSeconds: z.number().int().positive(),
  }),
  legal: z.looseObject({
    termsVersion: z.string().min(1),
    termsUrl: z.string().min(1),
    privacyUrl: z.string().min(1),
  }),
  features: z.looseObject({
    /** Decision 12: 130% max-bid cap and 30% starting floor exist as config, default OFF. */
    bidMaxCap: z.boolean(),
    bidStartFloor: z.boolean(),
    aiListingDraft: z.boolean(),
  }),
  featureFlags: z.record(z.string(), z.boolean()),
  rewards: z.object({
    enabled: z.boolean(),
    signupPoints: z.number().int().nonnegative(),
    valueOf100PointsCents: z.number().int().positive(),
  }),
  avatar: z.looseObject({
    maxInputBytes: z.number().int().positive(),
    minEdgePx: z.number().int().positive(),
    outputPx: z.number().int().positive(),
    acceptedTypes: z.array(z.string()),
  }),
  /** Address autocomplete: typing thresholds and the country restriction (platform_config). */
  places: z.looseObject({
    minChars: z.number().int().positive(),
    debounceMs: z.number().int().positive(),
    countries: z.array(z.string()).min(1),
  }),
  support: z.looseObject({
    phone: z.string().nullable(),
    timezone: z.unknown(),
    hours: z.unknown(),
    holidays: z.unknown(),
    callbackEnabled: z.boolean(),
    slotsPerWindow: z.number().int().positive(),
    windowMinutes: z.number().int().positive(),
    businessDays: z.number().int().positive(),
  }),
  listing: z.looseObject({
    bookingRequestHours: z.number().int().positive(),
    photos: z.looseObject({
      min: z.number().int().positive(),
      max: z.number().int().positive(),
      maxBytes: z.number().int().positive(),
      minEdgePx: z.number().int().positive(),
      acceptedTypes: z.array(z.string()),
    }),
    /** Listing rules v2 (docs/listing-rules.md). Bidding keys are read by the bidding screens (12c). */
    pricing: z.looseObject({
      maxRentalDays: z.number().int().positive(),
      weeklyDiscountMinDays: z.number().int().positive(),
      monthlyDiscountMinDays: z.number().int().positive(),
      maxDiscountBps: z.number().int().min(0),
      suggestedRateBps: z.number().int().positive(),
      suggestedRateMinCents: z.number().int().min(0),
    }),
    window: z.looseObject({
      maxAdvanceDays: z.number().int().min(0),
      maxOpenDays: z.number().int().positive(),
      noticeOptions: z.array(z.number().int().min(0)).min(1),
      sameDayMinLeadMinutes: z.number().int().min(0),
      closeReminderDays: z.number().int().min(0),
      maxBlockedRanges: z.number().int().positive(),
    }),
    handoff: z.looseObject({
      presets: z.array(
        z.looseObject({
          id: z.string().min(1),
          label: z.string().min(1),
          open: z.string().regex(/^\d{2}:\d{2}$/),
          close: z.string().regex(/^\d{2}:\d{2}$/),
        }),
      ),
      pickupSlotMinutes: z.number().int().positive(),
      deliverySlotMinutes: z.number().int().positive(),
      defaultSlotCapacity: z.number().int().positive(),
      maxSlotCapacity: z.number().int().positive(),
      maxTurnaroundDays: z.number().int().min(0),
      maxDeliveryFeeCents: z.number().int().min(0),
      defaultDeliveryRadiusMiles: z.coerce.number().positive(),
      maxDeliveryRadiusMiles: z.coerce.number().positive(),
      maxInstallationFeeCents: z.number().int().min(0),
    }),
    bidding: z.looseObject({
      minStartDays: z.number().int().min(0),
      floorBps: z.number().int().positive(),
      capBps: z.number().int().positive(),
      incrementCents: z.number().int().positive(),
      closeBeforePickupHours: z.number().int().min(0),
      antiSnipeWindowSeconds: z.number().int().min(0),
      antiSnipeExtensionSeconds: z.number().int().min(0),
      antiSnipeMaxSeconds: z.number().int().min(0),
      paymentMinutes: z.number().int().positive(),
    }),
  }),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

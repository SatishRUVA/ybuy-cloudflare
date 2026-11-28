import { z } from "zod";

export const AuthProviderIdSchema = z.enum(["google", "facebook", "email", "apple"]);
export type AuthProviderId = z.infer<typeof AuthProviderIdSchema>;

/**
 * Platform configuration served by the backend (GET /config, docs/api-gaps.md#config).
 * Components read business limits from here; nothing in this shape is hard-coded in UI code.
 */
export const AppConfigSchema = z.object({
  auth: z.object({
    /** Launch: Google and email enabled. Facebook and Apple kept as disabled options (docs/auth-setup.md §5, §7). */
    providers: z.array(z.object({ id: AuthProviderIdSchema, enabled: z.boolean() })),
    /** Seconds before "Resend" is allowed (matches the Supabase OTP rate limit). */
    emailResendSeconds: z.number().int().positive(),
  }),
  legal: z.object({
    termsVersion: z.string().min(1),
    termsUrl: z.string().min(1),
    privacyUrl: z.string().min(1),
  }),
  features: z.object({
    /** Decision 12: 130% max-bid cap and 30% starting floor exist as config, default OFF. */
    bidMaxCap: z.boolean(),
    bidStartFloor: z.boolean(),
  }),
  avatar: z.object({
    maxInputBytes: z.number().int().positive(),
    minEdgePx: z.number().int().positive(),
    outputPx: z.number().int().positive(),
    acceptedTypes: z.array(z.string()),
  }),
  /** Address autocomplete: typing thresholds and the country restriction (platform_config). */
  places: z.object({
    minChars: z.number().int().positive(),
    debounceMs: z.number().int().positive(),
    countries: z.array(z.string()).min(1),
  }),
  listing: z.object({
    photos: z.object({
      min: z.number().int().positive(),
      max: z.number().int().positive(),
      maxBytes: z.number().int().positive(),
      minEdgePx: z.number().int().positive(),
      acceptedTypes: z.array(z.string()),
    }),
  }),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;

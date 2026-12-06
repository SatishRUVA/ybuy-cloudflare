import { z } from "zod";

/**
 * Public runtime configuration. Every value is optional during Phases 1–2 so the app renders
 * against fixtures before Supabase is provisioned. NEXT_PUBLIC_* values are inlined at build time.
 */
const PublicEnvSchema = z.object({
  NEXT_PUBLIC_SITE_URL: z.url().optional(),
  NEXT_PUBLIC_SUPABASE_URL: z.url().optional(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1).optional(),
  NEXT_PUBLIC_IMAGE_BASE_URL: z.url().optional(),
  NEXT_PUBLIC_MAP_STYLE_URL: z.url().optional(),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: z.string().min(1).optional(),
});

const emptyToUndefined = (v: string | undefined) => (v === "" ? undefined : v);

export const publicEnv = PublicEnvSchema.parse({
  NEXT_PUBLIC_SITE_URL: emptyToUndefined(process.env.NEXT_PUBLIC_SITE_URL),
  NEXT_PUBLIC_SUPABASE_URL: emptyToUndefined(process.env.NEXT_PUBLIC_SUPABASE_URL),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: emptyToUndefined(process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY),
  NEXT_PUBLIC_IMAGE_BASE_URL: emptyToUndefined(process.env.NEXT_PUBLIC_IMAGE_BASE_URL),
  NEXT_PUBLIC_MAP_STYLE_URL: emptyToUndefined(process.env.NEXT_PUBLIC_MAP_STYLE_URL),
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: emptyToUndefined(process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY),
});

export const isSupabaseConfigured = Boolean(
  publicEnv.NEXT_PUBLIC_SUPABASE_URL && publicEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY,
);

/** /dev/ui is available in development, or in a build made with ENABLE_DEV_UI=1 (CI, review). */
export const isDevUiEnabled =
  process.env.NODE_ENV !== "production" || process.env.ENABLE_DEV_UI === "1";

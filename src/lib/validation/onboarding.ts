import { z } from "zod";
import { IntendedUseSchema } from "@/lib/api/schemas/profile";

const name = (label: string) =>
  z
    .string()
    .trim()
    .min(1, `Enter your ${label}.`)
    .max(50, `${label[0]?.toUpperCase()}${label.slice(1)} must be 50 characters or fewer.`)
    .regex(/^[\p{L}\p{M}' .-]+$/u, `Use letters only in your ${label}.`);

/**
 * Onboarding form (screen 00b). Field limits mirror the database CHECK constraints in
 * supabase/migrations/20261126120000_profiles.sql so both layers agree.
 */
export const OnboardingSchema = z.object({
  firstName: name("first name"),
  lastName: name("last name"),
  city: z
    .string()
    .trim()
    .min(2, "Enter your city.")
    .max(60, "City must be 60 characters or fewer."),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}(-\d{4})?$/, "Enter a 5-digit ZIP code, like 68132."),
  intendedUse: IntendedUseSchema,
  acceptTerms: z.literal(true, {
    error: "Agree to the Terms of Service and Privacy Policy to continue.",
  }),
});
export type OnboardingValues = z.input<typeof OnboardingSchema>;

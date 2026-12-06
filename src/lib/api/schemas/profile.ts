import { z } from "zod";

export const AccountModeSchema = z.enum(["renting", "owning"]);
export type AccountMode = z.infer<typeof AccountModeSchema>;
export const IntendedUseSchema = z.enum(["renting", "owning", "both"]);
export type IntendedUse = z.infer<typeof IntendedUseSchema>;

/** Row of public.profiles as returned by PostgREST. */
export const ProfileRowSchema = z.object({
  id: z.string().uuid(),
  first_name: z.string().nullable(),
  last_name: z.string().nullable(),
  avatar_path: z.string().nullable(),
  city: z.string().nullable(),
  postal_code: z.string().nullable(),
  phone: z.string().nullable(),
  intended_use: IntendedUseSchema.nullable(),
  active_mode: AccountModeSchema,
  owner_enabled_at: z.string().nullable(),
  accepted_terms_version: z.string().nullable(),
  terms_accepted_at: z.string().nullable(),
  onboarding_completed_at: z.string().nullable(),
});

export const ProfileSchema = ProfileRowSchema.transform((r) => ({
  id: r.id,
  firstName: r.first_name,
  lastName: r.last_name,
  avatarPath: r.avatar_path,
  city: r.city,
  postalCode: r.postal_code,
  phone: r.phone,
  intendedUse: r.intended_use,
  activeMode: r.active_mode,
  ownerEnabled: r.owner_enabled_at !== null,
  acceptedTermsVersion: r.accepted_terms_version,
  termsAcceptedAt: r.terms_accepted_at,
  onboardingCompleted: r.onboarding_completed_at !== null,
}));
export type Profile = z.output<typeof ProfileSchema>;

export const PROFILE_COLUMNS =
  "id, first_name, last_name, avatar_path, city, postal_code, phone, intended_use, active_mode, owner_enabled_at, accepted_terms_version, terms_accepted_at, onboarding_completed_at";

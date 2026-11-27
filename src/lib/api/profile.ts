import type { SupabaseClient } from "@supabase/supabase-js";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";
import { publicEnv } from "@/lib/env";
import {
  PROFILE_COLUMNS,
  ProfileSchema,
  type AccountMode,
  type IntendedUse,
  type Profile,
} from "./schemas/profile";

export class NotSignedInError extends Error {
  constructor() {
    super("Not signed in");
    this.name = "NotSignedInError";
  }
}

async function client(): Promise<SupabaseClient> {
  const supabase = await loadSupabaseBrowserClient();
  if (!supabase) throw new NotSignedInError();
  return supabase;
}

async function currentUserId(supabase: SupabaseClient): Promise<string> {
  const { data } = await supabase.auth.getUser();
  if (!data.user) throw new NotSignedInError();
  return data.user.id;
}

/** The signed-in user's profile (RLS: own row only). */
export async function getMyProfile(): Promise<Profile> {
  const supabase = await client();
  const id = await currentUserId(supabase);
  const { data, error } = await supabase
    .from("profiles")
    .select(PROFILE_COLUMNS)
    .eq("id", id)
    .single();
  if (error) throw error;
  return ProfileSchema.parse(data);
}

export type ProfileUpdate = {
  firstName?: string;
  lastName?: string;
  city?: string;
  postalCode?: string;
  intendedUse?: IntendedUse;
  activeMode?: AccountMode;
  avatarPath?: string;
  acceptedTermsVersion?: string;
};

/** Updates writable profile fields. Server stamps terms/onboarding/owner timestamps. */
export async function updateMyProfile(patch: ProfileUpdate): Promise<Profile> {
  const supabase = await client();
  const id = await currentUserId(supabase);
  const row: Record<string, unknown> = {};
  if (patch.firstName !== undefined) row.first_name = patch.firstName;
  if (patch.lastName !== undefined) row.last_name = patch.lastName;
  if (patch.city !== undefined) row.city = patch.city;
  if (patch.postalCode !== undefined) row.postal_code = patch.postalCode;
  if (patch.intendedUse !== undefined) row.intended_use = patch.intendedUse;
  if (patch.activeMode !== undefined) row.active_mode = patch.activeMode;
  if (patch.avatarPath !== undefined) row.avatar_path = patch.avatarPath;
  if (patch.acceptedTermsVersion !== undefined)
    row.accepted_terms_version = patch.acceptedTermsVersion;
  const { data, error } = await supabase
    .from("profiles")
    .update(row)
    .eq("id", id)
    .select(PROFILE_COLUMNS)
    .single();
  if (error) throw error;
  return ProfileSchema.parse(data);
}

/** Renting/Owning switch. The first switch to Owning enables owner capability server-side. */
export function setActiveMode(mode: AccountMode): Promise<Profile> {
  return updateMyProfile({ activeMode: mode });
}

const AVATAR_BUCKET = "avatars";

/** Uploads an already-compressed photo into the user's folder and saves it on the profile. */
export async function uploadAvatar(photo: Blob): Promise<Profile> {
  const supabase = await client();
  const id = await currentUserId(supabase);
  const ext = photo.type === "image/jpeg" ? "jpg" : "webp";
  const path = `${id}/avatar-${Date.now()}.${ext}`;
  const { error } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, photo, { contentType: photo.type, cacheControl: "31536000", upsert: false });
  if (error) throw error;
  return updateMyProfile({ avatarPath: path });
}

/** Public URL for a stored avatar (the bucket is public; paths are unguessable per upload). */
export function avatarUrl(path: string | null): string | null {
  if (!path || !publicEnv.NEXT_PUBLIC_SUPABASE_URL) return null;
  return `${publicEnv.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/${AVATAR_BUCKET}/${path}`;
}

import "server-only";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const NO_STORE = { "cache-control": "no-store" };

type Config = { minChars: number; countries: string[] };
let cached: { at: number; value: Config } | null = null;

/** Limits and country restriction come from platform_config (via get_app_config), cached for a minute. */
export async function getPlacesConfig(): Promise<Config> {
  if (cached && Date.now() - cached.at < 60_000) return cached.value;
  const fallback: Config = { minChars: 3, countries: ["us"] };
  const db = getSupabaseAnonClient();
  if (!db) return fallback;
  const { data } = await db.rpc("get_app_config");
  const p = (data as { places?: { minChars?: number; countries?: string[] } } | null)?.places;
  const value: Config = {
    minChars: p?.minChars ?? fallback.minChars,
    countries: p?.countries?.length ? p.countries : fallback.countries,
  };
  cached = { at: Date.now(), value };
  return value;
}

/** Test hook: forget the cached config. */
export function resetPlacesConfigCache() {
  cached = null;
}

async function sha256(text: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// Fallback when the service-role client is not configured (local dev, e2e): per isolate, best effort.
const memory = new Map<string, { minute: number; hits: number }>();
const MEMORY_LIMIT = 60;

/** Key: the signed-in user, else a hash of the caller IP. */
export async function placesCallerKey(request: Request): Promise<string> {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  const ip =
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown";
  return user ? `user:${user.id}` : `ip:${await sha256(ip)}`;
}

/** Counts one call; false means the caller is over the limit. */
export async function placesRateOk(request: Request, callerKey?: string): Promise<boolean> {
  const key = callerKey ?? await placesCallerKey(request);
  const admin = getSupabaseAdminClient();
  if (admin) {
    const { data, error } = await admin.rpc("places_rate_hit", { p_key: key });
    if (!error) return data === true;
    console.error("[places] rate check failed", error.message);
  }
  const minute = Math.floor(Date.now() / 60_000);
  const entry = memory.get(key);
  const next = entry && entry.minute === minute ? { minute, hits: entry.hits + 1 } : { minute, hits: 1 };
  memory.set(key, next);
  if (memory.size > 5000) memory.clear();
  return next.hits <= MEMORY_LIMIT;
}

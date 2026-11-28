import { NextResponse } from "next/server";
import { AppConfigSchema } from "@/lib/api/schemas/config";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

/**
 * GET /api/config → public platform configuration (sign-in providers, legal version, upload limits,
 * feature flags) read from platform_config. Cacheable for a minute: it changes only by hand.
 * 200 · 502 · 503
 */
export async function GET() {
  const db = getSupabaseAnonClient();
  if (!db) return NextResponse.json({ error: "unavailable" }, { status: 503 });
  const { data, error } = await db.rpc("get_app_config");
  const parsed = AppConfigSchema.safeParse(data);
  if (error || !parsed.success) {
    console.error("[config] get_app_config failed", { error: error?.message, issues: parsed.error?.issues.length });
    return NextResponse.json({ error: "failed" }, { status: 502 });
  }
  return NextResponse.json(parsed.data, { headers: { "cache-control": "public, max-age=30, s-maxage=60, stale-while-revalidate=300" } });
}

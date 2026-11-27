import { NextResponse } from "next/server";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSearchOptions } from "@/lib/search/service";

/** GET /api/search/options: categories, distance/price bounds and page size for the filter UI. */
export async function GET() {
  const client = getSupabaseAnonClient();
  if (!client) return NextResponse.json({ error: "search_unavailable" }, { status: 503 });
  try {
    const body = await getSearchOptions(client);
    return NextResponse.json(body, {
      headers: { "cache-control": "public, max-age=0, s-maxage=300, stale-while-revalidate=600" },
    });
  } catch (err) {
    console.error("[search] options failed", err);
    return NextResponse.json({ error: "search_failed" }, { status: 502 });
  }
}

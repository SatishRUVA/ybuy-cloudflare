import { NextResponse } from "next/server";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";

/** GET /api/search/zip?zip=68132: does this ZIP exist in zip_centroids? (No external geocoder.) */
export async function GET(request: Request) {
  const zip = new URL(request.url).searchParams.get("zip") ?? "";
  if (!/^\d{5}$/.test(zip)) return NextResponse.json({ error: "invalid_zip" }, { status: 400 });
  const client = getSupabaseAnonClient();
  if (!client) return NextResponse.json({ error: "search_unavailable" }, { status: 503 });

  const { data, error } = await client
    .from("zip_centroids")
    .select("zip, lat, lng")
    .eq("zip", zip)
    .limit(1);
  if (error) {
    console.error("[search] zip lookup failed", error.message);
    return NextResponse.json({ error: "search_failed" }, { status: 502 });
  }
  const row = data?.[0];
  if (!row) return NextResponse.json({ error: "unknown_zip" }, { status: 404 });
  return NextResponse.json(row, {
    headers: {
      "cache-control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=604800",
    },
  });
}

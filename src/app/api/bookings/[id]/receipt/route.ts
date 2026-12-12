import { NextResponse } from "next/server";
import { z } from "zod";
import { getReceipt } from "@/lib/receipt/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const headers = { "cache-control": "private, no-store" };

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return NextResponse.json({ error: "not_found" }, { status: 404, headers });
  const db = await getSupabaseServerClient();
  if (!db) return NextResponse.json({ error: "unavailable" }, { status: 503, headers });
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401, headers });
  try {
    const receipt = await getReceipt(db, id);
    if (!receipt) return NextResponse.json({ error: "not_found" }, { status: 404, headers });
    return NextResponse.json(receipt, { headers });
  } catch (error) {
    console.error("[receipt] request failed", { error });
    return NextResponse.json({ error: "failed" }, { status: 502, headers });
  }
}

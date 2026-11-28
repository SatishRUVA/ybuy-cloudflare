import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { HandoffError, callRpc } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { getSupabaseAnonClient } from "@/lib/supabase/anon";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const Body = z.strictObject({
  kind: z.enum(["contact", "problem"]),
  topic: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(10000),
  bookingId: z.uuid().optional(),
  email: z.email().max(254).optional(),
});

/**
 * POST /api/support { kind, topic, message, bookingId?, email? } → { id }. Signed in: rate limit and booking
 * party are checked in the database. Signed out: only kind "contact" with a reply email; the database rate
 * limits per hashed IP and per email (platform_config).
 */
export async function POST(request: Request) {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!user) return publicContact(request);
  return withSession(
    [],
    async (db) => {
      const parsed = Body.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_request");
      const b = parsed.data;
      return callRpc(db, "submit_support_request", {
        p_kind: b.kind,
        p_topic: b.topic,
        p_message: b.message,
        p_booking: b.bookingId ?? null,
      });
    },
    "support request",
  );
}

async function publicContact(request: Request) {
  try {
    const parsed = Body.safeParse(await readBody(request));
    if (!parsed.success || parsed.data.kind !== "contact" || !parsed.data.email || parsed.data.bookingId) {
      throw new HandoffError("invalid_request");
    }
    const anon = getSupabaseAnonClient();
    if (!anon) return NextResponse.json({ error: "unavailable", message: "Try again shortly." }, { status: 503 });
    const ip =
      request.headers.get("cf-connecting-ip") ?? request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    const b = parsed.data;
    const data = await callRpc(anon, "submit_public_support_request", {
      p_topic: b.topic,
      p_message: b.message,
      p_email: b.email,
      p_source: createHash("sha256").update(`support:${ip}`).digest("hex"),
    });
    return NextResponse.json(data);
  } catch (err) {
    if (err instanceof HandoffError) return NextResponse.json(err.toBody(), { status: err.status });
    console.error("[handoff] public support request failed", err);
    return NextResponse.json({ error: "failed", message: "Something went wrong. Try again." }, { status: 502 });
  }
}

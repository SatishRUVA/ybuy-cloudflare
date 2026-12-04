import { NextResponse } from "next/server";
import { z } from "zod";
import { AiDraftError, matchCategory, requestListingDraft } from "@/lib/ai/listing-draft";
import { getAiEnv } from "@/lib/env.server";
import { pickVariantWidth } from "@/lib/images/variants";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

const FALLBACK = "We couldn't draft this automatically. You can type the title and description yourself.";
const MESSAGES: Record<string, string> = {
  unauthorized: "Sign in to continue.",
  listing_not_found: "We couldn't find that listing.",
  invalid_request: "Add at least one photo first.",
  ai_daily_limit: "You've used all your AI drafts for today. You can type the title and description yourself.",
  ai_listing_limit: "That's all the AI drafts for this listing. You can keep editing the text yourself.",
  ai_unavailable: FALLBACK,
  ai_failed: FALLBACK,
};
const STATUS: Record<string, number> = {
  unauthorized: 401,
  listing_not_found: 404,
  invalid_request: 422,
  ai_daily_limit: 429,
  ai_listing_limit: 429,
  ai_unavailable: 503,
  ai_failed: 502,
};
const fail = (code: string) =>
  json({ error: code, message: MESSAGES[code] ?? FALLBACK }, STATUS[code] ?? 502);

const Body = z.strictObject({ paths: z.array(z.string().min(1).max(300)).min(1).max(20) });
// The smaller variant is plenty for the model and keeps the request light.
const VARIANT = pickVariantWidth(640);

/**
 * POST /api/owner/listings/[id]/ai-draft { paths } → { title, description, categoryId }.
 * Server-side only: the owner's uploaded photos (downscaled variants) go to the vision model through
 * OpenRouter. Limits (per listing, per user per day, timeout, model) come from platform_config via
 * ai_draft_reserve. Any failure returns a friendly message so the owner can type the text instead.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: FALLBACK }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return fail("unauthorized");
  if (!z.uuid().safeParse(id).success) return fail("listing_not_found");

  const parsed = Body.safeParse(await request.json().catch(() => null));
  const prefix = `${user.id}/${id}/`;
  if (!parsed.success || parsed.data.paths.some((p) => !p.startsWith(prefix) || p.includes(".."))) {
    return fail("invalid_request");
  }
  const { openrouterApiKey, openrouterApiBase } = getAiEnv();
  if (!openrouterApiKey) return fail("ai_unavailable");

  const { data: reserved, error: reserveError } = await db.rpc("ai_draft_reserve", {
    target: id,
    p_photo_count: parsed.data.paths.length,
  });
  if (reserveError) {
    const code = /^[a-z_]+$/.test(reserveError.message) ? reserveError.message : "ai_failed";
    return fail(code in MESSAGES ? code : "ai_failed");
  }
  const { usageId, model, timeoutSeconds } = reserved as { usageId: string; model: string; timeoutSeconds: number };

  const started = Date.now();
  let status: "ok" | "invalid" | "failed" = "failed";
  let stage: "photo_download" | "provider" = "photo_download";
  try {
    const images: string[] = [];
    for (const path of parsed.data.paths) {
      const { data: blob, error } = await db.storage.from("listing-photos").download(`${path}/w${VARIANT}.webp`);
      if (error || !blob) throw new AiDraftError("failed");
      if (blob.type !== "image/webp" && blob.type !== "image/jpeg") throw new AiDraftError("failed");
      const bytes = Buffer.from(await blob.arrayBuffer()).toString("base64");
      images.push(`data:${blob.type};base64,${bytes}`);
    }
    stage = "provider";
    const { data: cats } = await db.from("categories").select("id, name").eq("is_active", true);
    const categories = (cats ?? []) as { id: string; name: string }[];
    const draft = await requestListingDraft({
      apiKey: openrouterApiKey,
      apiBase: openrouterApiBase,
      model,
      timeoutMs: timeoutSeconds * 1000,
      images,
      categories: categories.map((c) => c.name),
    });
    status = "ok";
    return json({
      title: draft.title,
      description: draft.description,
      categoryId: matchCategory(draft.category, categories),
    });
  } catch (err) {
    if (err instanceof AiDraftError) {
      status = err.kind === "invalid" ? "invalid" : "failed";
      if (status === "failed") console.warn("[ai-draft] request failed", { usageId, stage, kind: err.kind });
    }
    else console.error("[ai-draft] unexpected failure", err);
    return fail("ai_failed");
  } finally {
    const ms = Date.now() - started;
    // Usage only: ids, model, outcome and timing. Photos and generated text are not logged.
    console.info("[ai-draft]", { usageId, model, photos: parsed.data.paths.length, status, ms });
    await db.rpc("ai_draft_finish", { p_usage: usageId, p_status: status, p_duration_ms: ms });
  }
}

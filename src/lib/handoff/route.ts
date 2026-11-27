import "server-only";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { RpcClient } from "@/lib/search/service";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { HandoffError } from "./service";

const NO_STORE = { "cache-control": "no-store" };
export const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

/**
 * Runs `fn` with the caller's RLS-bound client after checking the ids and the session.
 * HandoffError maps to its status; anything else is a 502.
 */
export async function withSession(
  ids: string[],
  fn: (db: RpcClient, userId: string) => Promise<unknown>,
  log: string,
): Promise<NextResponse> {
  if (!ids.every((id) => z.uuid().safeParse(id).success)) {
    return json(new HandoffError("booking_not_found").toBody(), 404);
  }
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "unavailable", message: "Try again shortly." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json(new HandoffError("unauthorized").toBody(), 401);
  try {
    return json(await fn(db, user.id));
  } catch (err) {
    if (err instanceof HandoffError) return json(err.toBody(), err.status);
    console.error(`[handoff] ${log} failed`, { ids, err });
    return json({ error: "failed", message: "Something went wrong. Try again." }, 502);
  }
}

/** JSON body, or {} when empty. A malformed body is invalid_request. */
export async function readBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text) return {};
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new HandoffError("invalid_request");
  }
}

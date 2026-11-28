import { NextResponse } from "next/server";
import { z } from "zod";
import { BALANCE_ERROR_MESSAGE, BalanceError, offsetBalance } from "@/lib/payments/balances";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const NO_STORE = { "cache-control": "no-store" };
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: NO_STORE });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST /api/payments/balances/:id/offset → deducts the balance from the caller's own scheduled or
 * accruing payouts (the database checks they cover it). The block lifts right away.
 * 200 { status: "offset", amountCents } · 401 · 404 balance_not_found · 409 balance_settled |
 * offset_unavailable · 502 · 503
 */
export async function POST(_request: Request, { params }: Ctx) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return json({ error: "balance_not_found", message: BALANCE_ERROR_MESSAGE.balance_not_found }, 404);
  }
  const db = await getSupabaseServerClient();
  if (!db) return json({ error: "payments_unavailable", message: "Payments are temporarily unavailable." }, 503);
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return json({ error: "unauthorized", message: "Sign in first." }, 401);
  try {
    const result = await offsetBalance(db, id);
    console.info("[balances] offset", { balanceId: id, renterId: user.id });
    return json(result);
  } catch (err) {
    if (err instanceof BalanceError) return json(err.toBody(), err.status);
    console.error("[balances] offset failed", { balanceId: id, err });
    return json({ error: "failed", message: "Something went wrong. Try again." }, 502);
  }
}

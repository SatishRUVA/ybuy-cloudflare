import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PaidReceiptPageSchema, ReceiptSchema } from "./schema";

export async function getReceipt(db: SupabaseClient, id: string) {
  const { data, error } = await db.rpc("booking_receipt", { p_booking: id });
  if (error) {
    console.error("[receipt] RPC failed", { message: error.message });
    throw new Error("Could not load receipt");
  }
  if (data === null) return null;
  const parsed = ReceiptSchema.safeParse(data);
  if (!parsed.success) {
    console.error("[receipt] unexpected response", { issues: parsed.error.issues.slice(0, 3) });
    throw new Error("Could not load receipt");
  }
  return parsed.data;
}

export async function getPaidReceiptPage(db: SupabaseClient, page: number) {
  const { data, error } = await db.rpc("my_paid_booking_receipts", { p_page: page });
  if (error) {
    console.error("[receipt] list RPC failed", { message: error.message });
    throw new Error("Could not load paid receipts");
  }
  const parsed = PaidReceiptPageSchema.safeParse(data);
  if (!parsed.success) {
    console.error("[receipt] unexpected list response", { issues: parsed.error.issues.slice(0, 3) });
    throw new Error("Could not load paid receipts");
  }
  return parsed.data;
}

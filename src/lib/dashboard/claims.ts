import { z } from "zod";
import type { getSupabaseServerClient } from "@/lib/supabase/server";

type Db = NonNullable<Awaited<ReturnType<typeof getSupabaseServerClient>>>;

const Row = z.object({
  id: z.uuid(),
  booking_id: z.uuid(),
  owner_id: z.uuid(),
  amount_cents: z.number().int(),
  status: z.enum(["open", "accepted", "disputed", "expired", "manual_review", "withdrawn", "resolved"]),
  respond_by: z.string().nullable(),
  created_at: z.string(),
  bookings: z.object({ public_code: z.string().nullable(), listings: z.object({ title: z.string() }).nullable() }).nullable(),
});

export type DamageClaimItem = {
  id: string;
  bookingId: string;
  bookingCode: string | null;
  title: string;
  amountCents: number;
  status: z.infer<typeof Row>["status"];
  respondBy: string | null;
  createdAt: string;
  filedByMe: boolean;
};

/** Damage claims where the caller is the owner or the renter (row-level security), newest first. */
export async function loadMyDamageClaims(db: Db, userId: string): Promise<DamageClaimItem[] | null> {
  const { data, error } = await db
    .from("damage_claims")
    .select("id, booking_id, owner_id, amount_cents, status, respond_by, created_at, bookings(public_code, listings(title))")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) {
    console.error("[claims] list unavailable", error.message);
    return null;
  }
  const rows = z.array(Row).safeParse(data);
  if (!rows.success) return null;
  return rows.data.map((r) => ({
    id: r.id,
    bookingId: r.booking_id,
    bookingCode: r.bookings?.public_code ?? null,
    title: r.bookings?.listings?.title ?? "Rental",
    amountCents: r.amount_cents,
    status: r.status,
    respondBy: r.respond_by,
    createdAt: r.created_at,
    filedByMe: r.owner_id === userId,
  }));
}

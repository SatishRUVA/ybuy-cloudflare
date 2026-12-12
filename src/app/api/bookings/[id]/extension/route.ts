import { ExtensionRequestSchema, PendingExtensionSchema } from "@/lib/booking/extension-schema";
import { readBody, withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";
import { getSupabaseAdminClient } from "@/lib/supabase/admin";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const raw = await callRpc(db, "pending_booking_extension", { p_booking: id });
    if (raw === null) return null;
    const pending = PendingExtensionSchema.parse(raw);
    const admin = getSupabaseAdminClient();
    if (!admin) throw new HandoffError("failed");
    const { data, error } = await admin.from("booking_extensions")
      .select("approved_at")
      .eq("id", pending.id)
      .eq("booking_id", id)
      .maybeSingle();
    if (error || !data) throw new HandoffError("failed");
    return { ...pending, approved: data.approved_at !== null };
  }, "extension-status");
}

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const body = ExtensionRequestSchema.safeParse(await readBody(request));
    if (!body.success) throw new HandoffError("invalid_request");
    return callRpc(db, "submit_booking_extension", {
      p_booking: id,
      p_new_end: body.data.newEndDate,
      p_pickup_slot: body.data.pickupSlot,
      p_delivery_slot: body.data.deliverySlotId,
      p_expected_total: body.data.expectedTotalCents,
    });
  }, "extension-request");
}

import { ExtensionRequestSchema, PendingExtensionSchema } from "@/lib/booking/extension-schema";
import { readBody, withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";

type Context = { params: Promise<{ id: string }> };

export async function GET(_request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const raw = await callRpc(db, "pending_booking_extension", { p_booking: id });
    return raw === null ? null : PendingExtensionSchema.parse(raw);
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

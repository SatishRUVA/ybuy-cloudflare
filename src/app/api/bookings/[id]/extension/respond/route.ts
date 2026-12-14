import { z } from "zod";
import { readBody, withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";

type Context = { params: Promise<{ id: string }> };
const Body = z.strictObject({ extensionId: z.uuid(), approve: z.boolean() });

export async function POST(request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const body = Body.safeParse(await readBody(request));
    if (!body.success) throw new HandoffError("invalid_request");
    return callRpc(db, "respond_booking_extension", {
      p_booking: id,
      p_extension: body.data.extensionId,
      p_approve: body.data.approve,
    });
  }, "extension-response");
}

import { z } from "zod";
import { withSession } from "@/lib/handoff/route";
import { callRpc, HandoffError } from "@/lib/handoff/service";

type Context = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Context) {
  const { id } = await params;
  return withSession([id], async (db) => {
    const end = z.iso.date().safeParse(new URL(request.url).searchParams.get("end"));
    if (!end.success) throw new HandoffError("invalid_dates");
    return callRpc(db, "quote_booking_extension", { p_booking: id, p_new_end: end.data });
  }, "extension-quote");
}

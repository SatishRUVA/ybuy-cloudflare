import { withSession } from "@/lib/handoff/route";
import { closeRequest } from "@/lib/requests/service";

/** POST /api/requests/:id/close → { ok }. Only the requester. */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withSession([id], (db) => closeRequest(db, id), "request close");
}

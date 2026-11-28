import { HandoffError } from "@/lib/handoff/service";
import { readBody, withSession } from "@/lib/handoff/route";
import { ReviewBodySchema } from "@/lib/reviews/schema";
import { getBookingReview, submitReview } from "@/lib/reviews/service";

/** GET /api/bookings/:id/review → review state for the caller. 200 · 401 · 404 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withSession([id], (db) => getBookingReview(db, id), "review read");
}

/** POST /api/bookings/:id/review { rating 1-5, body? } → review state. 200 · 401 · 404 · 409 · 422 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return withSession(
    [id],
    async (db) => {
      const parsed = ReviewBodySchema.safeParse(await readBody(request));
      if (!parsed.success) throw new HandoffError("invalid_review");
      return submitReview(db, id, parsed.data.rating, parsed.data.body);
    },
    "review write",
  );
}

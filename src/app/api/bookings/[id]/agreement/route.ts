import { z } from "zod";
import { renderAgreementPdf } from "@/lib/documents/agreement-pdf";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

const Row = z.object({
  id: z.uuid(),
  public_code: z.string().nullable(),
  terms_version: z.string().nullable(),
  confirmed_at: z.string().nullable(),
  start_date: z.string(),
  end_date: z.string(),
  quantity: z.number().int(),
  handoff: z.enum(["pickup", "delivery"]),
  total_cents: z.number().int(),
  renter_id: z.uuid(),
  owner_id: z.uuid(),
  listings: z.object({ title: z.string() }).nullable(),
});

/** The confirmed booking's agreement, rendered from stored terms and snapshot amounts. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) return new Response("Not found", { status: 404 });
  const db = await getSupabaseServerClient();
  if (!db) return new Response("Unavailable", { status: 503 });
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) return new Response("Sign in", { status: 401 });

  const { data } = await db
    .from("bookings")
    .select(
      "id, public_code, terms_version, confirmed_at, start_date, end_date, quantity, handoff, total_cents, renter_id, owner_id, listings(title)",
    )
    .eq("id", id)
    .maybeSingle();
  const parsed = Row.safeParse(data);
  if (!parsed.success) return new Response("Not found", { status: 404 });
  const row = parsed.data;
  if (user.id !== row.renter_id && user.id !== row.owner_id) {
    return new Response("Not found", { status: 404 });
  }
  if (!row.confirmed_at) return new Response("Agreement is not available yet", { status: 409 });

  const reference = row.public_code ?? row.id.slice(0, 8);
  const lines = [
    "YBUY RENTAL AGREEMENT",
    `Reference: ${reference}`,
    `Terms version: ${row.terms_version ?? "current"}`,
    `Item: ${row.listings?.title ?? "Rental item"}`,
    `Rental dates: ${row.start_date} to ${row.end_date}`,
    `Quantity: ${row.quantity} · Handoff: ${row.handoff}`,
    `Total paid: ${formatCents(row.total_cents)}`,
    "",
    "The renter agrees to return the item in the condition recorded at handoff.",
    "The owner agrees to provide the item described in the listing for the dates above.",
    "Cancellation, protection, damage and late-return terms are those published for the",
    "terms version shown above. Contact YBuy Support for a copy of the full terms.",
    "",
    "This agreement is generated from the booking record and is not edited by staff.",
  ];
  return new Response(renderAgreementPdf(lines), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="ybuy-agreement-${reference}.pdf"`,
      "cache-control": "private, no-store",
    },
  });
}

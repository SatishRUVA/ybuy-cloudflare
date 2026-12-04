import { redirect } from "next/navigation";
import { createDraft, findEmptyDraft, OwnerListingError } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Opens the wizard on the owner's empty draft, creating one only if none exists. Drafts need no payout setup. */
export default async function NewListingPage() {
  const db = await getSupabaseServerClient();
  if (!db) redirect("/owner/become?connect=error");
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl("/owner/listings/new"));
  let id: string;
  try {
    id = (await findEmptyDraft(db, user.id)) ?? (await createDraft(db)).id;
  } catch (err) {
    if (err instanceof OwnerListingError && err.code === "unauthorized") {
      redirect(signInUrl("/owner/listings/new"));
    }
    throw err;
  }
  redirect(`/owner/listings/${id}/edit?step=photos`);
}

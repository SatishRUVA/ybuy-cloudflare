import { redirect } from "next/navigation";
import { createDraft, OwnerListingError } from "@/lib/api/owner-listings";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Creates an empty draft and opens the wizard on it. Drafts need no payout setup. */
export default async function NewListingPage() {
  const db = await getSupabaseServerClient();
  if (!db) redirect("/owner/become?connect=error");
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl("/owner/listings/new"));
  let id: string;
  try {
    ({ id } = await createDraft(db));
  } catch (err) {
    if (err instanceof OwnerListingError && err.code === "unauthorized") {
      redirect(signInUrl("/owner/listings/new"));
    }
    throw err;
  }
  redirect(`/owner/listings/${id}/edit?step=photos`);
}

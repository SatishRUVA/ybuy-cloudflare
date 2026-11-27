import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { PageContainer } from "@/components/layout/page-container";
import { WizardView } from "@/components/owner/wizard-view";
import { getWizardConfig, loadWizard } from "@/lib/api/owner-listings";
import { WIZARD_STEPS, type WizardStepId } from "@/lib/api/schemas/owner-listing";
import { signInUrl } from "@/lib/auth/redirect";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "List an item", robots: { index: false } };
export const dynamic = "force-dynamic";

/** Screens 07–07d. A listing that isn't the caller's is a 404, not a permission error. */
export default async function EditListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ step?: string; connect?: string }>;
}) {
  const [{ id }, { step, connect }] = await Promise.all([params, searchParams]);
  const db = await getSupabaseServerClient();
  if (!db) notFound();
  const {
    data: { user },
  } = await db.auth.getUser();
  if (!user) redirect(signInUrl(`/owner/listings/${id}/edit`));
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();

  const [data, config] = await Promise.all([loadWizard(db, user.id, id), getWizardConfig(db, user.id)]);
  if (!data || data.status === "archived") notFound();
  const initial: WizardStepId = (WIZARD_STEPS as readonly string[]).includes(step ?? "")
    ? (step as WizardStepId)
    : (WIZARD_STEPS[Math.min(Math.max(data.wizardStep, 1), WIZARD_STEPS.length) - 1] ?? "basics");

  return (
    <PageContainer className="py-6 lg:py-10">
      <WizardView
        data={data}
        config={config}
        initialStep={initial}
        connectResult={connect === "complete" || connect === "pending" ? connect : null}
      />
    </PageContainer>
  );
}

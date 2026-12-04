import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { ListingsView } from "@/components/portal/marketplace-views";

export const dynamic = "force-dynamic";

export default async function AdminListingsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/listings"
      title="Listings"
      description="Review queue and all listings. Prices and value bands come from platform rules; actions need a reason."
    >
      <ListingsView initialStatus={typeof status === "string" ? status : undefined} />
    </GatedPortalPage>
  );
}

import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { AuctionsView } from "@/components/portal/marketplace-views";

export const dynamic = "force-dynamic";

export default async function AdminAuctionsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/auctions"
      title="Auctions & bidding"
      description="Bidding rules, offers and bid timelines. Running auctions keep the rule snapshot they opened with."
    >
      <AuctionsView initialStatus={typeof status === "string" ? status : undefined} />
    </GatedPortalPage>
  );
}

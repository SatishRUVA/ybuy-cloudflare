import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { UsersView } from "@/components/portal/marketplace-views";

export const dynamic = "force-dynamic";

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/users"
      title="Users"
      description="Everyone who rents or owns on YBuy. Contact details stay masked until a logged Reveal."
    >
      <UsersView initialStatus={typeof status === "string" ? status : undefined} />
    </GatedPortalPage>
  );
}

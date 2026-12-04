import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { CustomerProfileView } from "@/components/portal/customer-profile-view";

export const dynamic = "force-dynamic";

export default async function AdminCustomerProfilePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return (
    <GatedPortalPage
      portal="admin"
      path={`/admin/customers/${id}`}
      title="Customer profile"
      description="One account, two roles. Private details stay masked until an audited Reveal with a reason code."
    >
      <CustomerProfileView userId={id} />
    </GatedPortalPage>
  );
}

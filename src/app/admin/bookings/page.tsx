import { GatedPortalPage } from "@/components/portal/gated-portal-page";
import { BookingsView } from "@/components/portal/marketplace-views";

export const dynamic = "force-dynamic";

export default async function AdminBookingsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const { status } = await searchParams;
  return (
    <GatedPortalPage
      portal="admin"
      path="/admin/bookings"
      title="Bookings"
      description="Payment, hold and handoff details for every rental. Cancellations and moves need a logged reason."
    >
      <BookingsView initialStatus={typeof status === "string" ? status : undefined} />
    </GatedPortalPage>
  );
}

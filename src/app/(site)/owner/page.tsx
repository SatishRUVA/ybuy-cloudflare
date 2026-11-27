import type { Metadata } from "next";
import { DashboardPlaceholder } from "@/components/layout/dashboard-placeholder";

export const metadata: Metadata = { title: "Your activity · Owning" };

export default function OwnerDashboardPage() {
  return (
    <DashboardPlaceholder
      title="Owner dashboard arrives in Phase 7"
      description="Your listings, booking requests and payouts will show here."
    />
  );
}

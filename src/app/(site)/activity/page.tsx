import type { Metadata } from "next";
import { DashboardPlaceholder } from "@/components/layout/dashboard-placeholder";

export const metadata: Metadata = { title: "Your activity · Renting" };

export default function RenterActivityPage() {
  return (
    <DashboardPlaceholder
      title="Renting dashboard arrives in Phase 7"
      description="Your bookings, bids and requests will show here."
    />
  );
}

import { LayoutDashboard } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { ModeSwitch } from "./mode-switch";
import { PageContainer } from "./page-container";

/** TODO(phase-7): replaced by the renter (08) and owner (09) dashboards. */
export function DashboardPlaceholder({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
        <h1 className="text-headline-lg text-foreground">Your activity</h1>
        <ModeSwitch className="self-start" />
      </div>
      <EmptyState icon={LayoutDashboard} title={title} description={description} />
    </PageContainer>
  );
}

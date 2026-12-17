import { notFound } from "next/navigation";
import { AdminConsole, type AdminConsoleView, AdminHealth } from "@/components/staff-app/admin/platform";
import { Activity } from "@/components/staff-app/records/activity";
import { Messages } from "@/components/staff-app/records/messages";
import { StaffAppPage } from "@/components/staff-app/staff-app-page";

export const dynamic = "force-dynamic";

const VIEWS: AdminConsoleView[] = [
  "fees", "listing-rules", "accounts", "moderation", "categories", "discounts",
  "who-uses-ybuy", "roles", "switches", "privacy",
];

export default async function Page({ params }: { params: Promise<{ section: string }> }) {
  const { section } = await params;
  const path = `/admin/${section}`;
  if (section === "messages") {
    return <StaffAppPage app="admin" path={path}><Messages /></StaffAppPage>;
  }
  if (section === "activity") {
    return <StaffAppPage app="admin" path={path}><Activity /></StaffAppPage>;
  }
  if (section === "health") {
    return <StaffAppPage app="admin" path={path}><AdminHealth /></StaffAppPage>;
  }
  if (!VIEWS.includes(section as AdminConsoleView)) notFound();
  return <StaffAppPage app="admin" path={path}><AdminConsole view={section as AdminConsoleView} /></StaffAppPage>;
}

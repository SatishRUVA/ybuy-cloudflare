import "server-only";
import { readStaffSession, type StaffSession } from "@/lib/api/staff-auth";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export type PortalPageAccess =
  | { status: "ready"; session: StaffSession }
  | { status: "message"; kind: "mfa" | "no_access" | "error" }
  | { status: "sign_in" };

/** Server-side gate for portal pages. UI never decides who is staff; staff_me does. */
export async function loadPortalPage(_portal: "admin" | "control"): Promise<PortalPageAccess> {
  const supabase = await getSupabaseServerClient();
  if (!supabase) return { status: "message", kind: "error" };

  const result = await readStaffSession(supabase);
  switch (result.kind) {
    case "ready":
      // The older marketplace tools (/admin/users, /admin/bookings, … and /control) are for Admins.
      // Support agents and supervisors work in /support and /supervisor.
      if (result.session.role !== "super_admin") {
        return { status: "message", kind: "no_access" };
      }
      return { status: "ready", session: result.session };
    case "signed_out":
      return { status: "sign_in" };
    case "mfa_required":
      return { status: "message", kind: "mfa" };
    case "no_access":
    case "error":
      return { status: "message", kind: result.kind === "no_access" ? "no_access" : "error" };
  }
}

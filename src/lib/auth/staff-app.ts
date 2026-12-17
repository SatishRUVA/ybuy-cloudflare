import "server-only";
import { readStaffSession, type StaffSession } from "@/lib/api/staff-auth";
import { APP_ROLE, appForRole, type StaffAppId } from "@/lib/staff/apps";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export type StaffAppAccess =
  | { status: "ready"; session: StaffSession }
  | { status: "sign_in" }
  | { status: "message"; kind: "mfa" | "no_access" | "error"; ownApp?: StaffAppId | null; canSwitch?: boolean };

/**
 * Server-side gate for the staff apps (F1). Each role uses exactly one app; any other signed-in
 * staff member is told which app is theirs. The RPCs enforce the same rule on their own.
 */
export async function loadStaffApp(app: StaffAppId): Promise<StaffAppAccess> {
  const supabase = await getSupabaseServerClient();
  if (!supabase) return { status: "message", kind: "error" };
  const result = await readStaffSession(supabase);
  switch (result.kind) {
    case "ready":
      if (result.session.role !== APP_ROLE[app]) {
        return {
          status: "message", kind: "no_access", ownApp: appForRole(result.session.role),
          canSwitch: (result.session.switchRoles ?? []).includes(APP_ROLE[app]),
        };
      }
      return { status: "ready", session: result.session };
    case "signed_out":
      return { status: "sign_in" };
    case "mfa_required":
      return { status: "message", kind: "mfa" };
    case "no_access":
      return { status: "message", kind: "no_access", ownApp: null };
    case "error":
      return { status: "message", kind: "error" };
  }
}

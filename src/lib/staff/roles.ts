import type { StaffRole } from "@/lib/api/staff-auth";

/**
 * Three staff roles. The stored values predate the support roles: 'admin' is the Support
 * supervisor and 'super_admin' is the Admin. Every label shown to people comes from here.
 */
export const ROLE_LABEL: Record<StaffRole, string> = {
  agent: "Support agent",
  admin: "Support supervisor",
  super_admin: "Admin",
};

const RANK: Record<StaffRole, number> = { agent: 1, admin: 2, super_admin: 3 };

export type MinRole = "agent" | "supervisor" | "admin";
const MIN_RANK: Record<MinRole, number> = { agent: 1, supervisor: 2, admin: 3 };

export function roleLabel(role: string | null | undefined): string {
  return role && role in ROLE_LABEL ? ROLE_LABEL[role as StaffRole] : "Staff";
}

/** True when `role` may use something that needs at least `min`. */
export function hasRole(role: string | null | undefined, min: MinRole = "agent"): boolean {
  return Boolean(role && role in RANK && RANK[role as StaffRole] >= MIN_RANK[min]);
}

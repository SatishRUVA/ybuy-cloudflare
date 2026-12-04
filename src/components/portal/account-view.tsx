"use client";

import Link from "next/link";
import { Banner } from "@/components/ui/banner";
import { formatCents } from "@/lib/search/format";
import { useStaffData } from "./use-staff-data";

type StaffMe = {
  userId?: string;
  role?: string;
  status?: string;
  refundLimitCents?: number | null;
  refundDailyLimitCents?: number | null;
};

/** Staff account summary. Role and limits always come from the server session. */
export function AccountView() {
  const { data, loading, error } = useStaffData<StaffMe>("staff_me");
  if (error) return <Banner tone="error" title={error} />;
  if (loading) return <p className="text-body-md text-muted-foreground">Loading your staff account…</p>;

  const rows = [
    ["Role", data?.role ?? "—"],
    ["Status", data?.status ?? "—"],
    ["Refund approval limit", data?.refundLimitCents == null ? "None set" : formatCents(data.refundLimitCents)],
    ["Daily refund limit", data?.refundDailyLimitCents == null ? "None set" : formatCents(data.refundDailyLimitCents)],
  ] as const;

  return (
    <div className="max-w-2xl space-y-4">
      <dl className="divide-y divide-border rounded-lg border border-border bg-card px-4">
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center justify-between gap-4 py-3">
            <dt className="text-body-sm text-muted-foreground">{label}</dt>
            <dd className="text-body-md text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-body-md text-muted-foreground">
        Your access is tied to your signed-in staff account. Sign-in history and role changes are
        recorded in the audit log.
      </p>
      {data?.role === "super_admin" ? (
        <Link href="/control/staff" className="text-label-lg text-primary underline">
          Manage staff access in the Control center
        </Link>
      ) : null}
    </div>
  );
}

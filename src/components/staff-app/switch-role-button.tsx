"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { APP_LABEL, APP_ROLE, type StaffAppId } from "@/lib/staff/apps";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

/** Owner testing: switch this account to the role an app needs, then open it. */
export function SwitchRoleButton({ app, className, label }: { app: StaffAppId; className?: string; label?: string }) {
  const rpc = useStaffRpc();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      disabled={busy}
      aria-busy={busy}
      className={cn("inline-flex min-h-11 items-center rounded-lg bg-primary px-4 text-label-lg text-primary-foreground disabled:opacity-60", className)}
      onClick={async () => {
        setBusy(true);
        const r = await rpc("staff_switch_role", { p_role: APP_ROLE[app] });
        setBusy(false);
        if (!r) return;
        toast.success(`You’re now working as ${APP_LABEL[app]}.`);
        router.push(`/${app}`);
        router.refresh();
      }}
    >
      {label ?? `Switch to ${APP_LABEL[app]}`}
    </button>
  );
}

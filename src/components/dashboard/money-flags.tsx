import { StatusPill } from "@/components/ui/status-pill";
import { MONEY_FLAG } from "@/lib/dashboard/format";
import type { MoneyFlag } from "@/lib/dashboard/schema";

/** Claim, late fee and unpaid-charge labels on a booking card (flags come from the server). */
export function MoneyFlagPills({ flags, role }: { flags: MoneyFlag[]; role: "renter" | "owner" }) {
  return (
    <>
      {flags.map((f) => {
        const m = MONEY_FLAG[f];
        return (
          <StatusPill key={f} tone={m.tone} icon={m.icon}>
            {m[role]}
          </StatusPill>
        );
      })}
    </>
  );
}

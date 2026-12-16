import { CircleCheck, Clock, Scale, ShieldAlert, Undo2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ActivityNav } from "@/components/dashboard/activity-nav";
import { DashHeader } from "@/components/dashboard/dash-ui";
import { PageContainer } from "@/components/layout/page-container";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalTime } from "@/components/ui/local-time";
import { StatusPill } from "@/components/ui/status-pill";
import { signInUrl } from "@/lib/auth/redirect";
import { loadMyDamageClaims, type DamageClaimItem } from "@/lib/dashboard/claims";
import { loadCustomerHelp } from "@/lib/help/requests";
import { formatCents } from "@/lib/search/format";
import { getSupabaseServerClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Claims and disputes", robots: { index: false } };
export const dynamic = "force-dynamic";

type Tone = "warning" | "info" | "success" | "neutral";
const CLAIM: Record<DamageClaimItem["status"], { label: string; tone: Tone; icon: typeof Clock }> = {
  open: { label: "Waiting for response", tone: "warning", icon: Clock },
  disputed: { label: "Disputed", tone: "info", icon: Scale },
  manual_review: { label: "Being reviewed by our team", tone: "info", icon: Scale },
  accepted: { label: "Accepted", tone: "success", icon: CircleCheck },
  expired: { label: "Accepted (no response)", tone: "success", icon: CircleCheck },
  resolved: { label: "Resolved", tone: "success", icon: CircleCheck },
  withdrawn: { label: "Withdrawn", tone: "neutral", icon: Undo2 },
};
const STAGE: Record<string, { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "info" },
  waiting_for_other: { label: "Waiting for the other party", tone: "warning" },
  waiting_for_customer: { label: "Waiting for you", tone: "warning" },
  under_review: { label: "Under review", tone: "info" },
  resolved: { label: "Resolved", tone: "success" },
};

const rowClass = "flex min-h-11 flex-wrap items-center justify-between gap-3 py-3 hover:bg-surface-low";

/** Damage claims and booking disputes the caller is part of. Read only; each opens its booking or Help case. */
export default async function ClaimsPage() {
  const db = await getSupabaseServerClient();
  const user = db ? (await db.auth.getUser()).data.user : null;
  if (!db || !user) redirect(signInUrl("/activity/claims"));
  const [claims, help] = await Promise.all([loadMyDamageClaims(db, user.id), loadCustomerHelp(db)]);
  if (!claims && !help) throw new Error("claims unavailable");
  const disputes = help?.disputes ?? [];
  const empty = (claims?.length ?? 0) === 0 && disputes.length === 0;

  return (
    <PageContainer className="flex flex-col gap-6 py-8">
      <DashHeader title="Claims and disputes" intro="For damage, missing parts, late returns or refunds." showMode={false} />
      <ActivityNav current="overview" />
      {empty ? (
        <EmptyState icon={ShieldAlert} title="No claims or disputes" description="If something goes wrong with a rental, open the booking and choose Report a problem." />
      ) : (
        <section aria-label="Claims and disputes" className="rounded-lg border border-border bg-card px-5">
          <ul className="flex flex-col divide-y divide-border" data-testid="claims-list">
            {(claims ?? []).map((c) => {
              const st = CLAIM[c.status];
              return (
                <li key={c.id}>
                  <Link href={`/bookings/${c.bookingId}`} className={rowClass}>
                    <span className="min-w-0 flex-1">
                      <span className="block text-title-md text-foreground">Damage claim · {c.title}</span>
                      <span className="block text-body-sm text-muted-foreground">
                        {c.bookingCode ? `${c.bookingCode} · ` : ""}
                        <LocalTime iso={c.createdAt} variant="date" prefix="filed " /> · {c.filedByMe ? "you filed" : "filed by the owner"}
                      </span>
                    </span>
                    <StatusPill tone={st.tone} icon={st.icon}>{st.label}</StatusPill>
                    <span className="text-title-md tabular-nums text-foreground">{formatCents(c.amountCents)}</span>
                  </Link>
                </li>
              );
            })}
            {disputes.map((d) => {
              const st = STAGE[d.stage] ?? { label: d.stage, tone: "neutral" as const };
              return (
                <li key={d.id}>
                  <Link href="/help#dispute" className={rowClass}>
                    <span className="min-w-0 flex-1">
                      <span className="block text-title-md text-foreground">{d.subject}</span>
                      <span className="block text-body-sm text-muted-foreground">
                        {d.publicCode}
                        {d.bookingCode ? ` · ${d.bookingCode}` : ""} · <LocalTime iso={d.createdAt} variant="date" prefix="opened " />
                      </span>
                    </span>
                    <StatusPill tone={st.tone} icon={Scale}>{st.label}</StatusPill>
                  </Link>
                </li>
              );
            })}
          </ul>
        </section>
      )}
      <p className="rounded-lg bg-surface-low p-4 text-body-md text-muted-foreground">
        To start a claim, open the booking and choose <strong className="text-foreground">Report a problem</strong>. Owners can also report from the return check.
      </p>
    </PageContainer>
  );
}

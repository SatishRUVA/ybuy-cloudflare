"use client";

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { ReasonField } from "@/components/staff-app/finance/shared";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { Field, Pill, SBtn, SCard, SSelect, STable, Td, useModal } from "@/components/staff-app/ui";
import { fmtDate, type Tone } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";
import { cn } from "@/lib/utils/cn";

type Day = { shift: string; timeOff: boolean };
type Data = {
  weekStart: string; today: number; closedToday: boolean; timeZone: string;
  people: Array<{ userId: string; name: string; title: string; days: Day[] }>;
  coverage: Array<{ hour: number; expected: number; staffed: number }>;
  timeOff: Array<{ id: string; userId: string; name: string; from: string; to: string; reason: string; status: string; mine: boolean }>;
};

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const SHIFTS = [["", "Off"], ["8–4", "8 AM–4 PM"], ["9–5", "9 AM–5 PM"], ["10–6", "10 AM–6 PM"], ["On call", "On call"]] as const;
const STATUS: Record<string, [string, Tone]> = { pending: ["Pending", "amber"], approved: ["Approved", "green"], declined: ["Rejected", "red"] };
// One class per expected case (8px each), so no inline height is needed.
const BAR = ["h-0", "h-2", "h-4", "h-6", "h-8", "h-10", "h-12", "h-14", "h-16", "h-18", "h-20", "h-22", "h-24", "h-26", "h-28", "h-30", "h-32"];
const clock = (h: number) => `${h % 12 || 12} ${h < 12 || h === 24 ? "AM" : "PM"}`;
const dates = (from: string, to: string) => (from === to ? fmtDate(from) : `${fmtDate(from)} – ${fmtDate(to)}`);

/** Schedules (X13, prototype vSchedule): this week's shifts, today's coverage and time-off requests. */
export function Schedules() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [d, setD] = useState<Data | null>(null);
  const load = useCallback(async () => setD(await rpc<Data>("staff_schedule_overview")), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function editShift(p: Data["people"][number], day: number) {
    modal.open({
      title: `${p.name} · ${DAYS[day]}`,
      body: (
        <Field label="Shift">
          <SSelect name="shift" defaultValue={p.days[day]?.shift ?? ""}>{SHIFTS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</SSelect>
        </Field>
      ),
      what: ["They get an alert about the change.", "Coverage updates right away."],
      confirm: "Save",
      onConfirm: async (f) => {
        const r = await rpc("staff_shift_save", { p_user: p.userId, p_day: day, p_shift: String(f.get("shift") ?? "") });
        if (!r) return false;
        toast.success("Shift updated.");
        void load();
      },
    });
  }

  function decide(o: Data["timeOff"][number], approve: boolean) {
    modal.open({
      title: approve ? `Approve time off for ${o.name}` : "Decline time off",
      body: approve ? <p className="text-body-md">{dates(o.from, o.to)} · {o.reason}</p> : <ReasonField placeholder="e.g. Two people already off that week" />,
      what: approve ? ["Their shifts on those days are cleared.", "Check coverage for those days on this page."]
        : [`${o.name} gets an alert with your reason.`, "Their shifts stay as they are."],
      confirm: approve ? "Approve" : "Decline",
      danger: !approve,
      onConfirm: async (f) => {
        const r = await rpc("staff_time_off_decide", { p_request: o.id, p_approve: approve, p_reason: approve ? null : String(f.get("why") ?? "") });
        if (!r) return false;
        toast.success(approve ? "Approved." : "Declined.");
        void load();
      },
    });
  }

  const first = d?.coverage[0]?.hour;
  const last = d?.coverage.at(-1)?.hour;
  const tz = d?.timeZone === "America/Chicago" ? "CT" : (d?.timeZone ?? "");
  return (
    <>
      <StaffPageHeader title="Schedules" sub="This week’s shifts, coverage against expected volume, and time-off requests." />
      <div className="mb-4">
        <STable head={["Person", ...DAYS]} empty={d ? "No one is on the schedule yet." : "Loading…"}>
          {(d?.people ?? []).map((p) => (
            <tr key={p.userId}>
              <Td><b>{p.name}</b><div className="text-label-sm text-muted-foreground">{p.title}</div></Td>
              {p.days.map((v, i) => (
                <Td key={i}>
                  <button
                    type="button"
                    onClick={() => editShift(p, i)}
                    aria-label={`${p.name}, ${DAYS[i]}: ${v.timeOff ? "time off" : v.shift || "off"}`}
                    className={cn(
                      "min-h-8 w-full min-w-16 rounded-staff-control border px-2 text-label-md focus-visible:outline-2 focus-visible:outline-ring",
                      v.timeOff ? "border-transparent bg-warning-container text-warning-foreground"
                        : v.shift === "On call" ? "border-transparent bg-purple-container text-purple-foreground"
                          : v.shift ? "border-transparent bg-selected text-selected-foreground" : "border-border text-muted-foreground hover:bg-surface-low",
                    )}
                  >
                    {v.timeOff ? "Time off" : v.shift || "—"}
                  </button>
                </Td>
              ))}
            </tr>
          ))}
        </STable>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <SCard className="p-4">
          <h2 className="text-title-md">Today’s coverage</h2>
          <p className="mb-3 text-label-sm text-muted-foreground">
            Expected new cases per hour vs people on shift{first != null && last != null ? ` (${clock(first)}–${clock(last + 1)} ${tz})` : ""}.
            {d?.closedToday ? " Support is closed today, so this is a typical day." : ""}
          </p>
          <div className="flex items-end gap-1.5">
            {(d?.coverage ?? []).map((c) => (
              <div key={c.hour} className="flex min-w-0 flex-1 flex-col items-center gap-1">
                <div className={cn("w-full rounded-t-sm bg-primary/70", BAR[Math.min(c.expected, BAR.length - 1)])} title={`${c.expected} cases expected`} />
                <div className={cn("text-label-md tabular-nums", c.staffed * 4 < c.expected ? "text-destructive" : "text-foreground")} title={`${c.staffed} on shift`}>{c.staffed}</div>
                <div className="text-label-sm text-muted-foreground">{c.hour}</div>
              </div>
            ))}
          </div>
          <p className="mt-2 text-label-sm text-muted-foreground">Red numbers: fewer than 1 person per 4 expected cases.</p>
        </SCard>
        <section aria-label="Time-off requests" className="min-w-0">
          <h2 className="mb-2 text-title-md">Time-off requests</h2>
          <STable head={["Person", "Dates", "Reason", "Status", ""]} empty={d ? "No time-off requests." : "Loading…"}>
            {(d?.timeOff ?? []).map((o) => {
              const [label, tone] = STATUS[o.status] ?? [o.status, "neutral" as Tone];
              return (
                <tr key={o.id}>
                  <Td>{o.name}</Td><Td>{dates(o.from, o.to)}</Td><Td>{o.reason}</Td><Td><Pill tone={tone}>{label}</Pill></Td>
                  <Td>
                    {o.status !== "pending" ? null : o.mine ? <span className="text-label-sm text-muted-foreground">Your own request</span> : (
                      <div className="flex gap-1.5">
                        <SBtn size="sm" variant="primary" onClick={() => decide(o, true)}>Approve…</SBtn>
                        <SBtn size="sm" onClick={() => decide(o, false)}>Decline…</SBtn>
                      </div>
                    )}
                  </Td>
                </tr>
              );
            })}
          </STable>
        </section>
      </div>
      {modal.node}
    </>
  );
}

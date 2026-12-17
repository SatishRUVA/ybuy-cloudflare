"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { DAY_NAMES, reasonSpec, reviewSpec, time12 } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, SBtn, SCard, SCardHeader, SInput, useModal } from "@/components/staff-app/ui";
import { fmtDate } from "@/lib/staff/format";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Hours = { days: number[]; open: string; close: string; callbackHours: number };
type Config = { timeZone: string; hours: Hours; holidays: Array<{ date: string; name: string }> };

const ORDER = [1, 2, 3, 4, 5, 6, 0];
const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const dayList = (days: number[]) => ORDER.filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(", ") || "None";
const unit = (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`;

/** Support hours (D3, prototype vHours): weekly hours and holidays. SLA timers only count inside these hours. */
export function SupportHours() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [cfg, setCfg] = useState<Config | null>(null);
  const [form, setForm] = useState<Hours | null>(null);
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const load = useCallback(async () => {
    const c = await rpc<Config>("staff_support_config");
    setCfg(c);
    setForm(c ? { ...c.hours, days: [...c.hours.days] } : null);
  }, [rpc]);
  useEffect(() => { void load(); }, [load]);

  const zone = cfg?.timeZone === "America/Chicago" ? "Central time (Chicago)" : cfg?.timeZone;

  function review(e: FormEvent) {
    e.preventDefault();
    if (!cfg || !form) return;
    const now = cfg.hours;
    if (!form.days.length) return void toast.error("Pick at least one day.");
    if (form.close <= form.open) return void toast.error("Support has to close after it opens.");
    const changes: Partial<Hours> = {};
    const rows = [];
    if (!same(form.days, now.days)) { changes.days = form.days; rows.push({ label: "Days open", from: dayList(now.days), to: dayList(form.days) }); }
    if (form.open !== now.open) { changes.open = form.open; rows.push({ label: "Support opens", from: time12(now.open), to: time12(form.open) }); }
    if (form.close !== now.close) { changes.close = form.close; rows.push({ label: "Support closes", from: time12(now.close), to: time12(form.close) }); }
    if (form.callbackHours !== now.callbackHours) { changes.callbackHours = form.callbackHours; rows.push({ label: "Call back window", from: unit(now.callbackHours), to: unit(form.callbackHours) }); }
    if (!rows.length) return void toast("Nothing changed.");
    modal.open(reviewSpec({
      title: "Review changes",
      rows,
      what: ["SLA timers count only during these hours. Cases that are already open get new due times.", "The help chat and call back messages show the new hours to customers."],
      done: `Saved. ${rows.length} setting(s) changed.`,
      save: async (reason) => {
        const r = await rpc("staff_support_config_save", { p_section: "hours", p_changes: changes, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  function addHoliday(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const date = String(f.get("date") ?? "");
    const name = String(f.get("name") ?? "").trim();
    if (cfg?.holidays.some((h) => h.date === date)) return void toast.error("That date is already a holiday.");
    const target = e.currentTarget;
    modal.open(reasonSpec({
      title: `Add ${name} on ${date}?`,
      what: [`Support is closed all day on ${date}.`, "SLA timers don’t count that day, except Urgent cases.", "The help chat tells customers support is closed."],
      confirm: "Add holiday",
      done: "Holiday added.",
      save: async (reason) => {
        const r = await rpc("staff_holiday_save", { p_date: date, p_name: name, p_remove: false, p_reason: reason });
        if (r) { target.reset(); void load(); }
        return Boolean(r);
      },
    }));
  }

  function removeHoliday(h: { date: string; name: string }) {
    modal.open(reasonSpec({
      title: `Remove ${h.name}?`,
      what: [`Support will be open on ${h.date} if it falls on a working day.`, "SLA timers will count that day."],
      confirm: "Remove holiday",
      danger: true,
      done: "Holiday removed.",
      save: async (reason) => {
        const r = await rpc("staff_holiday_save", { p_date: h.date, p_name: null, p_remove: true, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  const upcoming = (cfg?.holidays ?? []).filter((h) => h.date >= today);

  return (
    <>
      <StaffPageHeader title="Support hours" sub={`When the support team works. SLA timers only count during these hours, except Urgent cases. Times are ${zone ?? "Central time (Chicago)"}.`} />
      {!cfg || !form ? <EmptyNote>Loading…</EmptyNote> : (
        <div className="flex flex-col gap-4">
          <SCard className="p-4">
            <form onSubmit={review} className="flex flex-col gap-3">
              <h2 className="text-title-md">Weekly hours</h2>
              <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
                <legend className="mb-1 text-label-md">Open on</legend>
                {ORDER.map((d) => (
                  <label key={d} className="flex items-center gap-1.5 text-body-md">
                    <input type="checkbox" name="day" value={d} checked={form.days.includes(d)}
                      onChange={(e) => setForm({ ...form, days: (e.target.checked ? [...form.days, d] : form.days.filter((x) => x !== d)).sort((a, b) => a - b) })} />
                    {DAY_NAMES[d]}
                  </label>
                ))}
              </fieldset>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Support opens"><SInput type="time" name="open" value={form.open} required onChange={(e) => setForm({ ...form, open: e.target.value })} /></Field>
                <Field label="Support closes"><SInput type="time" name="close" value={form.close} required onChange={(e) => setForm({ ...form, close: e.target.value })} /></Field>
                <Field label="Call back window (hours)" hint="How long customers are told to expect a call back.">
                  <SInput type="number" name="callbackHours" min={1} max={8} step={1} value={form.callbackHours} required
                    onChange={(e) => setForm({ ...form, callbackHours: Number(e.target.value) })} />
                </Field>
              </div>
              <div><SBtn type="submit" variant="primary">Review changes</SBtn></div>
            </form>
          </SCard>

          <SCard>
            <SCardHeader title="Holidays" />
            <p className="px-4 pt-3 text-body-md text-muted-foreground">Support is closed all day. Urgent cases still page the person on call.</p>
            <ul className="px-4 py-1">
              {upcoming.map((h) => (
                <li key={h.date} className="flex items-center justify-between gap-3 border-b border-border py-2 text-body-md last:border-b-0">
                  <span>{h.name} <span className="text-label-sm text-muted-foreground">{h.date} · {fmtDate(h.date)}</span></span>
                  <SBtn size="sm" variant="danger" onClick={() => removeHoliday(h)} aria-label={`Remove ${h.name}`}>Remove {h.name}</SBtn>
                </li>
              ))}
              {upcoming.length ? null : <li className="py-4 text-body-md text-muted-foreground">No upcoming holidays.</li>}
            </ul>
            <form onSubmit={addHoliday} className="grid items-end gap-3 border-t border-border p-4 sm:grid-cols-3">
              <Field label="Date"><SInput type="date" name="date" min={today} required /></Field>
              <Field label="Name"><SInput name="name" required maxLength={60} placeholder="e.g. Thanksgiving" /></Field>
              <div><SBtn type="submit">Add holiday</SBtn></div>
            </form>
          </SCard>
        </div>
      )}
      {modal.node}
    </>
  );
}

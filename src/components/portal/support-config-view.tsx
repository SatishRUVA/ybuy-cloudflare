"use client";

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SwitchField } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { isSupportOpen, parseSupportSchedule, type SupportDay, type SupportHours } from "@/lib/help/support-hours";
import { ReasonCodeDialog } from "./reason-code-dialog";
import { useStaffAction } from "./use-staff-action";
import { useStaffData } from "./use-staff-data";

type Row = { key: string; value: unknown };
const days: SupportDay[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const keys = [
  "support_phone", "support_timezone", "support_hours", "support_holidays",
  "callback_enabled", "callback_slots_per_window", "callback_window_minutes", "callback_business_days",
] as const;
type Key = (typeof keys)[number];
type Values = Record<Key, unknown>;

function extract(rows: Row[]): Values | null {
  const found = Object.fromEntries(rows.map((row) => [row.key, row.value]));
  if (!keys.every((key) => Object.hasOwn(found, key))) return null;
  const schedule = parseSupportSchedule({
    timezone: found.support_timezone, hours: found.support_hours, holidays: found.support_holidays,
  });
  if (!schedule.success || (found.support_phone !== null && typeof found.support_phone !== "string")
    || typeof found.callback_enabled !== "boolean"
    || !["callback_slots_per_window", "callback_window_minutes", "callback_business_days"]
      .every((key) => typeof found[key] === "number" && Number.isInteger(found[key]))) return null;
  return {
    support_phone: found.support_phone,
    support_timezone: schedule.data.timezone,
    support_hours: schedule.data.hours,
    support_holidays: schedule.data.holidays,
    callback_enabled: found.callback_enabled,
    callback_slots_per_window: found.callback_slots_per_window,
    callback_window_minutes: found.callback_window_minutes,
    callback_business_days: found.callback_business_days,
  };
}

export function SupportConfigView() {
  const { data, loading, error, refresh } = useStaffData<{ items: Row[] }>("staff_config_rows", { p_group: "support" });
  if (loading) return <p aria-busy="true">Loading support settings…</p>;
  if (error) return <Banner tone="error" title={error} />;
  const values = data ? extract(data.items) : null;
  if (!values) return <Banner tone="error" title="Support settings are missing or invalid. Check the configuration before editing." />;
  return <SupportEditor initial={values} refresh={refresh} />;
}

function SupportEditor({ initial, refresh }: { initial: Values; refresh: () => Promise<void> }) {
  const [baseline, setBaseline] = useState(initial);
  const [hours, setHours] = useState(initial.support_hours as SupportHours);
  const [timezone, setTimezone] = useState(initial.support_timezone as string);
  const [holidays, setHolidays] = useState((initial.support_holidays as string[]).join("\n"));
  const [phone, setPhone] = useState((initial.support_phone as string | null) ?? "");
  const [enabled, setEnabled] = useState(initial.callback_enabled as boolean);
  const [slots, setSlots] = useState(String(initial.callback_slots_per_window));
  const [windowMinutes, setWindowMinutes] = useState(String(initial.callback_window_minutes));
  const [businessDays, setBusinessDays] = useState(String(initial.callback_business_days));
  const [now, setNow] = useState<Date | null>(null);
  const [confirm, setConfirm] = useState(false);
  const save = useStaffAction("staff_save_support_config");

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30_000);
    setNow(new Date());
    return () => clearInterval(timer);
  }, []);

  const holidayList = holidays.split("\n").map((date) => date.trim()).filter(Boolean);
  const schedule = parseSupportSchedule({ timezone, hours, holidays: holidayList });
  const values: Values = {
    support_phone: phone.trim() || null,
    support_timezone: timezone.trim(),
    support_hours: hours,
    support_holidays: holidayList,
    callback_enabled: enabled,
    callback_slots_per_window: Number(slots),
    callback_window_minutes: Number(windowMinutes),
    callback_business_days: Number(businessDays),
  };
  const changes = Object.fromEntries(keys.filter((key) =>
    JSON.stringify(values[key]) !== JSON.stringify(baseline[key])).map((key) => [key, values[key]]));
  const numbersValid = [slots, windowMinutes, businessDays].every((n) => /^\d+$/.test(n) && Number.isSafeInteger(Number(n)));

  async function apply(reason: { code: string; note: string }) {
    setConfirm(false);
    const result = await save.run({ p_changes: changes, p_reason: `${reason.code}: ${reason.note}` });
    if (!result) return;
    setBaseline(values);
    toast.success("Support settings saved.");
    await refresh();
  }

  return (
    <div className="space-y-5">
      {save.error ? <Banner tone="error" title={save.error} /> : null}
      <div className="rounded-lg border border-border bg-card p-4" aria-live="polite">
        <p className="font-medium">Preview of unsaved settings</p>
        <p className="text-body-md text-muted-foreground">
          {!schedule.success ? "Enter a valid schedule to preview availability." : !now ? "Checking availability…" :
            `${isSupportOpen(now, schedule.data) ? "Open now" : "Closed now"} · ${schedule.data.timezone}`}
        </p>
      </div>
      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-lg">Weekly hours</h2>
        <p className="text-body-sm text-muted-foreground">Times use the support time zone. Holidays are closed.</p>
        {days.map((day) => {
          const value = hours[day];
          return (
            <div key={day} className="grid gap-3 border-t border-border py-3 sm:grid-cols-[minmax(9rem,1fr)_1fr_1fr] sm:items-end">
              <SwitchField label={day[0]!.toUpperCase() + day.slice(1)} checked={value !== null}
                onCheckedChange={(checked) => setHours({ ...hours, [day]: checked ? { open: "", close: "" } : null })} />
              {value ? <>
                <label className="grid gap-1"><span>Opens</span>
                  <Input type="time" aria-label={`${day} opens`} value={value.open}
                    onChange={(e) => setHours({ ...hours, [day]: { ...value, open: e.target.value } })} />
                </label>
                <div className="space-y-1">
                  <label className="grid gap-1"><span>Closes</span>
                    <Input type="time" aria-label={`${day} closes`} value={value.close === "24:00" ? "" : value.close}
                      disabled={value.close === "24:00"}
                      onChange={(e) => setHours({ ...hours, [day]: { ...value, close: e.target.value } })} />
                  </label>
                  <label className="flex items-center gap-2 text-body-sm">
                    <input type="checkbox" checked={value.close === "24:00"}
                      onChange={(e) => setHours({ ...hours, [day]: { ...value, close: e.target.checked ? "24:00" : "" } })} />
                    Closes at midnight
                  </label>
                </div>
              </> : <p className="text-body-sm text-muted-foreground">Closed</p>}
            </div>
          );
        })}
      </section>
      <section className="grid gap-4 rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-lg">Contact and holidays</h2>
        <label className="grid gap-1">Time zone (IANA)<Input value={timezone} onChange={(e) => setTimezone(e.target.value)} /></label>
        <label className="grid gap-1">Support phone (international format, e.g. +15551234567)
          <Input type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </label>
        <label className="grid gap-1">Holidays (one YYYY-MM-DD date per line)
          <Textarea rows={5} value={holidays} onChange={(e) => setHolidays(e.target.value)} />
        </label>
      </section>
      <section className="grid gap-4 rounded-lg border border-border bg-card p-4">
        <h2 className="text-title-lg">Callbacks</h2>
        <SwitchField label="Enable callbacks" checked={enabled} onCheckedChange={setEnabled} />
        <label className="grid gap-1">Slots per window<Input type="number" value={slots} onChange={(e) => setSlots(e.target.value)} /></label>
        <label className="grid gap-1">Window length (minutes)<Input type="number" value={windowMinutes} onChange={(e) => setWindowMinutes(e.target.value)} /></label>
        <label className="grid gap-1">Business days offered<Input type="number" value={businessDays} onChange={(e) => setBusinessDays(e.target.value)} /></label>
      </section>
      {!schedule.success || !numbersValid ? <Banner tone="error" title="Check the time zone, hours, holiday dates and callback numbers before saving." /> : null}
      <Button disabled={!schedule.success || !numbersValid || !Object.keys(changes).length || save.pending}
        onClick={() => setConfirm(true)}>Save settings</Button>
      <ReasonCodeDialog open={confirm} title="Save support settings" confirmLabel="Save settings"
        options={[{ value: "policy_update", label: "Policy update" }, { value: "correction", label: "Correction" }, { value: "other", label: "Other" }]}
        onCancel={() => setConfirm(false)} onConfirm={(reason) => void apply(reason)} />
    </div>
  );
}

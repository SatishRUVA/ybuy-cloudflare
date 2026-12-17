"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import { reviewSpec } from "@/components/staff-app/admin/review";
import { StaffPageHeader } from "@/components/staff-app/staff-shell";
import { EmptyNote, Field, SBtn, SCard, SInput, SSelect, useModal } from "@/components/staff-app/ui";
import { useStaffRpc } from "@/lib/staff/use-staff-rpc";

type Cases = { triageMode: string; triageAmountCents: number; reminderHours: number; noResponse: string; autoCloseDays: number; appealDays: number };
type Config = { cases: Cases };

type FieldDef =
  | { key: keyof Cases; label: string; kind: "number"; unit: string; min: number; max: number; scale?: number; help?: string }
  | { key: keyof Cases; label: string; kind: "select"; options: Array<[string, string]>; help?: string };

const SHORT: Record<string, string> = {
  triageMode: "Which new cases go to triage", triageAmountCents: "Send to triage when the amount is over",
  reminderHours: "Reminder before a reply deadline", noResponse: "When someone doesn’t reply to a dispute",
  autoCloseDays: "Close resolved cases after", appealDays: "Appeal window",
};

const SECTIONS: Array<{ title: string; fields: FieldDef[] }> = [
  {
    title: "Triage",
    fields: [
      {
        key: "triageMode", label: "Which new cases go to triage", kind: "select",
        options: [["unclear", "Only unclear cases (recommended)"], ["all", "All cases"], ["off", "Off: routing rules only"]],
        help: "Unclear means: category “Other”, same booking as an open case, amount over the limit below, mentions lawyer/police/chargeback, or a restricted account. Safety reports always skip triage.",
      },
      { key: "triageAmountCents", label: "Send to triage when the amount is over", kind: "number", unit: "$", min: 0, max: 5000, scale: 100 },
    ],
  },
  {
    title: "Reply deadlines",
    fields: [
      { key: "reminderHours", label: "Reminder before a reply deadline", kind: "number", unit: "hours", min: 1, max: 48 },
      {
        key: "noResponse", label: "When someone doesn’t reply to a dispute", kind: "select",
        options: [["default", "Offer the agent a default decision for the side that replied"], ["resolve", "Return it to the agent with no suggestion"]],
      },
    ],
  },
  {
    title: "Closing and appeals",
    fields: [
      { key: "autoCloseDays", label: "Close resolved cases after", kind: "number", unit: "days", min: 1, max: 30, help: "Customers can reopen by replying until then." },
      { key: "appealDays", label: "Appeal window", kind: "number", unit: "days", min: 1, max: 30, help: "Decided disputes stay open at least this long." },
    ],
  },
];

const OPTION_TEXT: Record<string, Record<string, string>> = {
  triageMode: { unclear: "Only unclear cases", all: "All cases", off: "Off" },
  noResponse: { default: "Offer a default decision", resolve: "Return it to the agent" },
};

function show(f: FieldDef, v: number | string) {
  if (f.kind === "select") return OPTION_TEXT[f.key]?.[String(v)] ?? String(v);
  const n = Number(v) / (f.scale ?? 1);
  return f.unit === "$" ? `$${n}` : `${n} ${f.unit}`;
}

function effects(changed: Array<keyof Cases>): ReactNode[] {
  const has = (...k: Array<keyof Cases>) => k.some((x) => changed.includes(x));
  return [
    has("triageMode") ? "New cases are sent to triage by the new rule. Cases already in triage stay there until a supervisor routes them." : "",
    has("reminderHours", "noResponse") ? "Applies to reply deadlines set after you save." : "",
    has("autoCloseDays", "appealDays") ? "Applies to cases resolved after you save." : "",
    has("triageAmountCents") ? "Applies to new cases." : "",
  ];
}

/** Case rules (D7, prototype vCaseRules): how new cases are triaged, how reply deadlines work, and when cases close. */
export function CaseRules() {
  const rpc = useStaffRpc();
  const modal = useModal();
  const [cfg, setCfg] = useState<Config | null>(null);
  const load = useCallback(async () => setCfg(await rpc<Config>("staff_support_config")), [rpc]);
  useEffect(() => { void load(); }, [load]);

  function review(e: FormEvent<HTMLFormElement>, fields: FieldDef[]) {
    e.preventDefault();
    if (!cfg) return;
    const f = new FormData(e.currentTarget);
    const changes: Record<string, number | string> = {};
    const rows = [];
    for (const def of fields) {
      const raw = String(f.get(def.key) ?? "");
      const next = def.kind === "number" ? Math.round(Number(raw) * (def.scale ?? 1)) : raw;
      const now = cfg.cases[def.key];
      if (next !== now) {
        changes[def.key] = next;
        rows.push({ label: SHORT[def.key], from: show(def, now), to: show(def, next) });
      }
    }
    if (!rows.length) return void toast("Nothing changed.");
    modal.open(reviewSpec({
      title: "Review changes",
      rows,
      what: effects(Object.keys(changes) as Array<keyof Cases>),
      done: `Saved. ${rows.length} setting(s) changed.`,
      save: async (reason) => {
        const r = await rpc("staff_support_config_save", { p_section: "cases", p_changes: changes, p_reason: reason });
        if (r) void load();
        return Boolean(r);
      },
    }));
  }

  return (
    <>
      <StaffPageHeader title="Case rules" sub="How new cases are triaged, how reply deadlines work, and when cases close." />
      {!cfg ? <EmptyNote>Loading…</EmptyNote> : (
        <div className="flex flex-col gap-4">
          {SECTIONS.map((s) => (
            <SCard key={`${s.title}-${JSON.stringify(cfg.cases)}`} className="p-4">
              <form onSubmit={(e) => review(e, s.fields)} className="flex flex-col gap-3">
                <h2 className="text-title-md">{s.title}</h2>
                <div className="grid gap-3 sm:grid-cols-2">
                  {s.fields.map((f) => (
                    <Field key={f.key} label={f.label} hint={f.help}>
                      {f.kind === "select" ? (
                        <SSelect name={f.key} defaultValue={String(cfg.cases[f.key])}>
                          {f.options.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                        </SSelect>
                      ) : (
                        <span className="flex items-center gap-2">
                          {f.unit === "$" ? <span className="text-body-md text-muted-foreground">$</span> : null}
                          <SInput type="number" name={f.key} min={f.min} max={f.max} step={1} required className="max-w-36"
                            defaultValue={Number(cfg.cases[f.key]) / (f.scale ?? 1)} />
                          {f.unit !== "$" ? <span className="text-body-md text-muted-foreground">{f.unit}</span> : null}
                        </span>
                      )}
                    </Field>
                  ))}
                </div>
                <div><SBtn type="submit" variant="primary">Review changes</SBtn></div>
              </form>
            </SCard>
          ))}
        </div>
      )}
      {modal.node}
    </>
  );
}

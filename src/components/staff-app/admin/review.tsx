"use client";

import type { ReactNode } from "react";
import { toast } from "sonner";
import { Field, STextarea, type ModalSpec } from "@/components/staff-app/ui";

/** One line of a "Review changes" table: what changes, what it is now and what it will be. */
export type ChangeRow = { label: ReactNode; from: ReactNode; to: ReactNode };

export function ChangesTable({ rows, head = ["Setting", "Now", "New"] }: { rows: ChangeRow[]; head?: [string, string, string] }) {
  return (
    <div className="max-h-64 overflow-auto rounded-staff-card border border-border">
      <table className="w-full border-collapse text-left text-body-md">
        <thead>
          <tr>{head.map((h) => <th key={h} scope="col" className="bg-surface-low px-3 py-2 text-label-md font-semibold text-muted-foreground">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t border-border">
              <td className="px-3 py-2 align-top">{r.label}</td>
              <td className="px-3 py-2 align-top text-muted-foreground">{r.from}</td>
              <td className="px-3 py-2 align-top"><b>{r.to}</b></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every settings change asks why; the answer is saved in the activity log. */
export function ReasonField() {
  return (
    <Field label="Reason (saved in the activity log)">
      <STextarea name="reason" rows={2} required minLength={3} maxLength={1000} placeholder="Why…" />
    </Field>
  );
}

export const reasonOf = (f: FormData) => String(f.get("reason") ?? "").trim();

type Review = {
  title: string;
  rows: ChangeRow[];
  head?: [string, string, string];
  what: ReactNode[];
  confirm?: string;
  done: string;
  danger?: boolean;
  /** Saves the change; return false when it was refused (the RPC has already shown why). */
  save: (reason: string) => Promise<boolean>;
};

/** The prototype's "Review changes" modal: old → new for each field, a required reason, then a toast. */
export function reviewSpec(r: Review): ModalSpec {
  return {
    title: r.title,
    body: (
      <>
        <ChangesTable rows={r.rows} head={r.head} />
        <ReasonField />
      </>
    ),
    what: r.what.filter(Boolean),
    confirm: r.confirm ?? "Save changes",
    danger: r.danger,
    onConfirm: async (f) => {
      const ok = await r.save(reasonOf(f));
      if (!ok) return false;
      toast.success(r.done);
    },
  };
}

/** A confirm modal that only asks for a reason (remove, delete, turn on). */
export function reasonSpec(r: { title: string; body?: ReactNode; what: ReactNode[]; confirm: string; done: string; danger?: boolean; save: (reason: string) => Promise<boolean> }): ModalSpec {
  return {
    title: r.title,
    body: (
      <>
        {r.body}
        <ReasonField />
      </>
    ),
    what: r.what.filter(Boolean),
    confirm: r.confirm,
    danger: r.danger,
    onConfirm: async (f) => {
      const ok = await r.save(reasonOf(f));
      if (!ok) return false;
      toast.success(r.done);
    },
  };
}

export const money0 = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** "09:00" → "9:00 AM". */
export function time12(hhmm: string | null | undefined) {
  if (!hhmm) return "—";
  const [h = "0", m = "00"] = hhmm.split(":");
  const n = Number(h);
  return `${n % 12 === 0 ? 12 : n % 12}:${m} ${n >= 12 && n < 24 ? "PM" : "AM"}`;
}

/** A small horizontal bar for rows like "queue · bar · count". */
export function Bar({ value, max, label }: { value: number; max: number; label: string }) {
  return <progress value={value} max={Math.max(max, 1)} aria-label={label} className="h-2 min-w-0 flex-1 accent-primary" />;
}

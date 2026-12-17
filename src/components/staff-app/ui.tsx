"use client";

import { Dialog as DialogPrimitive } from "radix-ui";
import { X } from "lucide-react";
import { useState, type ComponentPropsWithRef, type FormEvent, type ReactNode } from "react";
import type { Tone } from "@/lib/staff/format";
import { cn } from "@/lib/utils/cn";

export type { Tone };

/**
 * Building blocks for the three staff apps, matching the prototypes' enterprise theme: compact
 * 8px controls, 10px cards, coloured pills and a confirm modal that always says what will happen.
 */

export function SCard({ className, ...props }: ComponentPropsWithRef<"div">) {
  return <div className={cn("rounded-staff-card border border-border bg-card shadow-staff", className)} {...props} />;
}

export function SCardHeader({ title, aside }: { title: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
      <h2 className="text-title-md">{title}</h2>
      {aside}
    </div>
  );
}

const TONE: Record<Tone, string> = {
  neutral: "border border-border bg-card text-foreground",
  green: "bg-success-container text-success-foreground",
  amber: "bg-warning-container text-warning-foreground",
  red: "bg-destructive-container text-destructive-foreground",
  blue: "bg-info-container text-info-foreground",
  purple: "bg-purple-container text-purple-foreground",
};

export function Pill({ tone = "neutral", children, className }: { tone?: Tone; children: ReactNode; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-sm px-1.5 py-0.5 text-label-sm whitespace-nowrap", TONE[tone], className)}>
      {children}
    </span>
  );
}

type BtnVariant = "default" | "primary" | "danger" | "warn" | "ghost";
const BTN: Record<BtnVariant, string> = {
  default: "border border-input/40 bg-card text-foreground shadow-staff hover:bg-surface-low",
  primary: "border border-primary bg-primary text-primary-foreground shadow-staff hover:border-primary-strong hover:bg-primary-strong",
  danger: "border border-destructive/40 bg-card text-destructive shadow-staff hover:bg-destructive-container",
  warn: "border border-warning/40 bg-warning-container text-warning-foreground shadow-staff hover:brightness-95",
  ghost: "text-muted-foreground hover:bg-surface-low hover:text-foreground",
};

export function SBtn({
  variant = "default", className, size = "md", ...props
}: ComponentPropsWithRef<"button"> & { variant?: BtnVariant; size?: "sm" | "md" }) {
  return (
    <button
      type="button"
      className={cn(
        "inline-flex items-center justify-center gap-1.5 rounded-staff-control font-medium whitespace-nowrap transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50",
        size === "sm" ? "min-h-8 px-2.5 text-label-md" : "min-h-9 px-3 text-label-lg",
        BTN[variant], className,
      )}
      {...props}
    />
  );
}

export function Chip({ pressed, count, children, ...props }: ComponentPropsWithRef<"button"> & { pressed: boolean; count?: number }) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      className={cn(
        "inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 text-label-md whitespace-nowrap",
        pressed ? "border-primary/50 bg-selected text-selected-foreground" : "border-border bg-card text-foreground hover:bg-surface-low",
      )}
      {...props}
    >
      {children}
      {count != null ? <span className={cn("tabular-nums", pressed ? "opacity-100" : "text-muted-foreground")}>{count}</span> : null}
    </button>
  );
}

const BANNER: Record<Tone, string> = {
  neutral: "bg-surface-low text-foreground",
  green: "bg-success-container text-success-foreground",
  amber: "bg-warning-container text-warning-foreground",
  red: "bg-destructive-container text-destructive-foreground",
  blue: "bg-info-container text-info-foreground",
  purple: "bg-purple-container text-purple-foreground",
};

export function Banner({ tone, children, actions }: { tone: Tone; children: ReactNode; actions?: ReactNode }) {
  return (
    <div role="status" className={cn("flex flex-wrap items-center gap-2 rounded-staff-card px-3 py-2.5 text-body-md", BANNER[tone])}>
      <div className="min-w-0 flex-1">{children}</div>
      {actions}
    </div>
  );
}

export function Kpi({ label, value, note, onClick }: { label: string; value: ReactNode; note?: ReactNode; onClick?: () => void }) {
  const body = (
    <>
      <div className="text-label-md text-muted-foreground">{label}</div>
      <div className="mt-1 text-headline-md tabular-nums">{value}</div>
      {note ? <div className="mt-0.5 text-label-sm text-muted-foreground">{note}</div> : null}
    </>
  );
  return onClick ? (
    <button type="button" onClick={onClick} className="rounded-staff-card border border-border bg-card p-4 text-left shadow-staff hover:bg-surface-low">
      {body}
    </button>
  ) : (
    <div className="rounded-staff-card border border-border bg-card p-4 shadow-staff">{body}</div>
  );
}

export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>;
}

export function STable({ head, children, empty, title }: { head: string[]; children: ReactNode; empty?: string; title?: ReactNode }) {
  const rows = Array.isArray(children) ? children.filter(Boolean) : children ? [children] : [];
  return (
    <SCard className="overflow-x-auto">
      {title ? <SCardHeader title={title} /> : null}
      <table className="w-full border-collapse text-left text-body-md">
        <thead>
          <tr>{head.map((h) => <th key={h} scope="col" className="bg-surface-low px-3 py-2.5 text-label-md font-semibold text-muted-foreground">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length ? children : (
            <tr><td colSpan={head.length} className="px-3 py-8 text-center text-muted-foreground">{empty ?? "Nothing here yet."}</td></tr>
          )}
        </tbody>
      </table>
    </SCard>
  );
}

export function Td({ className, ...props }: ComponentPropsWithRef<"td">) {
  return <td className={cn("border-t border-border px-3 py-2.5 align-top", className)} {...props} />;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-label-md">
      <span>{label}</span>
      {children}
      {hint ? <span className="text-label-sm font-normal text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

const control = "w-full rounded-staff-control border border-input/50 bg-card px-2.5 text-body-md text-foreground focus-visible:outline-2 focus-visible:outline-ring";
export function SInput({ className, ...props }: ComponentPropsWithRef<"input">) {
  return <input className={cn(control, "min-h-9", className)} {...props} />;
}
export function SSelect({ className, ...props }: ComponentPropsWithRef<"select">) {
  return <select className={cn(control, "min-h-9", className)} {...props} />;
}
export function STextarea({ className, ...props }: ComponentPropsWithRef<"textarea">) {
  return <textarea className={cn(control, "py-2", className)} {...props} />;
}

/** The "What happens" box every change shows before it's confirmed. */
export function WhatHappens({ items, title = "What happens" }: { items: ReactNode[]; title?: string }) {
  if (!items.length) return null;
  return (
    <div className="rounded-staff-card border border-border bg-surface-low px-4 py-3">
      <p className="text-label-lg">{title}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-body-md">{items.map((x, i) => <li key={i}>{x}</li>)}</ul>
    </div>
  );
}

export type ModalSpec = {
  title: string;
  body?: ReactNode;
  what?: ReactNode[];
  confirm: string;
  danger?: boolean;
  /** Return false (or a message) to keep the modal open. */
  onConfirm: (form: FormData) => Promise<boolean | string | void> | boolean | string | void;
};

export function StaffModal({ spec, onClose }: { spec: ModalSpec | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!spec || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await spec.onConfirm(new FormData(e.currentTarget));
      if (r === false) return;
      if (typeof r === "string") { setError(r); return; }
      onClose();
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogPrimitive.Root open={spec !== null} onOpenChange={(o) => { if (!o) { setError(null); onClose(); } }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-scrim/45" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          className={cn(
            "fixed z-50 flex max-h-dvh flex-col overflow-y-auto bg-card text-foreground shadow-staff-modal",
            "inset-x-0 bottom-0 rounded-t-2xl md:inset-x-auto md:top-1/2 md:bottom-auto md:left-1/2 md:w-full md:max-w-lg md:-translate-x-1/2 md:-translate-y-1/2 md:rounded-staff-card",
          )}
        >
          {spec ? (
            <form onSubmit={submit} className="flex flex-col gap-3 p-5">
              <div className="flex items-start justify-between gap-3">
                <DialogPrimitive.Title className="text-title-lg">{spec.title}</DialogPrimitive.Title>
                <DialogPrimitive.Close aria-label="Close" className="rounded-staff-control p-1 text-muted-foreground hover:bg-surface-low">
                  <X aria-hidden="true" className="size-5" />
                </DialogPrimitive.Close>
              </div>
              {spec.body}
              <WhatHappens items={spec.what ?? []} />
              {error ? <p role="alert" className="text-body-md text-destructive">{error}</p> : null}
              <div className="flex justify-end gap-2 pt-1">
                <DialogPrimitive.Close asChild><SBtn>Cancel</SBtn></DialogPrimitive.Close>
                <SBtn type="submit" variant={spec.danger ? "danger" : "primary"} disabled={busy} aria-busy={busy}>{spec.confirm}</SBtn>
              </div>
            </form>
          ) : null}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function useModal() {
  const [spec, setSpec] = useState<ModalSpec | null>(null);
  return { spec, open: setSpec, close: () => setSpec(null), node: <StaffModal spec={spec} onClose={() => setSpec(null)} /> };
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="px-4 py-10 text-center text-body-md text-muted-foreground">{children}</p>;
}

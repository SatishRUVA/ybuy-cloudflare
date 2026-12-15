"use client";

import { Bell } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { Button } from "@/components/ui/button";
import { SwitchField } from "@/components/ui/switch";
import { Banner } from "@/components/ui/banner";
import { LocalTime } from "@/components/ui/local-time";
import type { NotificationItem, Preference } from "@/lib/messaging/schema";
import { queryKeys } from "@/lib/queries/keys";

/** Notifications with mark-read, plus the preferences. Critical alerts are always on (by email too). */
export function NotificationCenter() {
  const [items, setItems] = useState<NotificationItem[] | null>(null);
  const [prefs, setPrefs] = useState<Preference[]>([]);
  const [error, setError] = useState<string | null>(null);
  const qc = useQueryClient();

  const load = useCallback(async () => {
    try {
      const [n, p] = await Promise.all([
        fetch("/api/me/notifications", { cache: "no-store" }),
        fetch("/api/me/notification-preferences", { cache: "no-store" }),
      ]);
      if (!n.ok || !p.ok) throw new Error("load");
      setItems(((await n.json()) as { items: NotificationItem[] }).items);
      setPrefs(((await p.json()) as { items: Preference[] }).items);
    } catch {
      setError("We couldn't load your notifications. Try again.");
      setItems([]);
    }
  }, []);
  useEffect(() => void load(), [load]);

  async function markRead(ids?: number[]) {
    try {
      const res = await fetch("/api/me/notifications", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(ids ? { ids } : {}),
      });
      if (!res.ok) throw new Error("mark read failed");
      void qc.invalidateQueries({ queryKey: queryKeys.viewer });
      const now = new Date().toISOString();
      setItems((cur) => cur?.map((i) => (!ids || ids.includes(i.id) ? { ...i, readAt: i.readAt ?? now } : i)) ?? cur);
    } catch {
      setError("We couldn't mark notifications as read. Try again.");
    }
  }

  async function toggle(type: string, inApp: boolean) {
    setPrefs((cur) => cur.map((p) => (p.type === type ? { ...p, inApp } : p)));
    const res = await fetch("/api/me/notification-preferences", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type, inApp }),
    });
    if (!res.ok) void load();
  }

  const unread = items?.filter((i) => !i.readAt).length ?? 0;
  return (
    <div className="flex flex-col gap-8">
      {error ? <Banner tone="error" title={error} /> : null}
      <section aria-labelledby="notif-title" className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-3">
          <h2 id="notif-title" className="text-title-lg text-foreground">
            Recent
          </h2>
          {unread > 0 ? (
            <Button variant="secondary" size="sm" onClick={() => void markRead()}>
              Mark all read
            </Button>
          ) : null}
        </div>
        {items && items.length === 0 && !error ? (
          <EmptyState icon={Bell} title="Nothing yet" description="Booking and handoff updates show up here." />
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card" data-testid="notifications">
            {items?.map((n) => (
              <li key={n.id} className="flex items-start gap-3 p-4">
                <span className={`mt-2 size-2.5 shrink-0 rounded-full ${n.readAt ? "" : "bg-primary"}`} aria-hidden="true" />
                <div className="min-w-0 flex-1">
                <p className="text-title-md text-foreground">{n.readAt ? null : <span className="sr-only">Unread. </span>}{n.title}</p>
                <p className="text-body-md text-muted-foreground">
                  {n.listingTitle ? `${n.listingTitle} · ` : ""}
                  {n.body}
                </p>
                <div className="flex gap-4">
                  {n.bookingId ? (
                    <Link
                      href={`/bookings/${n.bookingId}`}
                      onClick={() => void markRead([n.id])}
                      className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
                    >
                      Open booking
                    </Link>
                  ) : n.href?.startsWith("/") ? (
                    <Link
                      href={n.href}
                      onClick={() => void markRead([n.id])}
                      className="inline-flex min-h-11 items-center text-label-lg text-primary hover:underline"
                    >
                      Open
                    </Link>
                  ) : null}
                  {!n.readAt ? (
                    <button type="button" onClick={() => void markRead([n.id])} className="min-h-11 text-label-lg text-muted-foreground hover:text-foreground">
                      Mark read
                    </button>
                  ) : null}
                </div>
                </div>
                <span className="shrink-0 text-body-sm text-muted-foreground"><LocalTime iso={n.createdAt} variant="date" /></span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section aria-labelledby="pref-title" className="flex flex-col gap-1">
        <h2 id="pref-title" className="text-title-lg text-foreground">
          Preferences
        </h2>
        <p className="text-body-md text-muted-foreground">
          Important alerts are always on and also sent by email. Everything else is in the app only.
        </p>
        {prefs.map((p) => (
          <SwitchField
            key={p.type}
            label={p.label}
            description={p.critical ? `${p.description} Always on, also by email.` : p.description}
            checked={p.inApp}
            disabled={p.critical}
            onCheckedChange={(v) => void toggle(p.type, v)}
          />
        ))}
      </section>
    </div>
  );
}

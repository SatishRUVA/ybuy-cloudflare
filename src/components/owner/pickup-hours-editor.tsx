"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckboxField } from "@/components/ui/checkbox";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

type Day = { on: boolean; open: string; close: string; capacity: string };
type Range = { weekday: number; open: string; close: string; capacity: number };

const blank = (): Day[] => DAYS.map(() => ({ on: false, open: "09:00", close: "17:00", capacity: "1" }));

export type PickupHoursState = ReturnType<typeof usePickupHours>;

/**
 * Weekly pickup hours and time zone for the handoff step. The windows renters pick are cut from
 * these hours and `capacity` (handoffs per window across all units) by the database; this only
 * collects them. `persist` saves them (when changed) and returns the listing's new update token.
 */
export function usePickupHours(listingId: string) {
  const [days, setDays] = useState<Day[]>(blank);
  const [extra, setExtra] = useState<Range[]>([]); // a day's 2nd+ ranges, kept as they are
  const [timezone, setTimezone] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const supabase = await loadSupabaseBrowserClient();
        if (!supabase) return;
        const [hours, listing] = await Promise.all([
          supabase
            .from("listing_pickup_hours")
            .select("weekday, open_time, close_time, capacity")
            .eq("listing_id", listingId)
            .order("weekday")
            .order("open_time"),
          supabase.from("listings").select("timezone").eq("id", listingId).maybeSingle(),
        ]);
        if (!live) return;
        const next = blank();
        const more: Range[] = [];
        for (const h of (hours.data ?? []) as Array<{ weekday: number; open_time: string; close_time: string; capacity: number }>) {
          const range = { weekday: h.weekday, open: h.open_time.slice(0, 5), close: h.close_time.slice(0, 5), capacity: h.capacity };
          const d = next[h.weekday];
          if (d && !d.on) next[h.weekday] = { on: true, open: range.open, close: range.close, capacity: String(range.capacity) };
          else more.push(range);
        }
        setDays(next);
        setExtra(more);
        setTimezone((listing.data as { timezone?: string | null } | null)?.timezone ?? "");
      } catch {
        // The editor stays usable with empty hours; saving replaces whatever is stored.
      } finally {
        if (live) setLoaded(true);
      }
    })();
    return () => {
      live = false;
    };
  }, [listingId]);

  const update = useCallback((i: number, patch: Partial<Day>) => {
    setDirty(true);
    setDays((cur) => cur.map((d, k) => (k === i ? { ...d, ...patch } : d)));
  }, []);
  const setZone = useCallback((v: string) => {
    setDirty(true);
    setTimezone(v);
  }, []);

  /** Saves changed hours. Returns { ok, updatedAt } (updatedAt only when something was saved). */
  const persist = useCallback(async (): Promise<{ ok: boolean; updatedAt?: string }> => {
    setError(null);
    if (!dirty) return { ok: true };
    const hours: Range[] = [...extra];
    for (const [weekday, d] of days.entries()) {
      if (!d.on) continue;
      const capacity = /^\d+$/.test(d.capacity) ? Number(d.capacity) : 0;
      if (!d.open || !d.close || d.close <= d.open) {
        setError(`${DAYS[weekday]}: pickup hours must end after they start.`);
        return { ok: false };
      }
      if (capacity < 1) {
        setError(`${DAYS[weekday]}: enter a capacity of at least 1.`);
        return { ok: false };
      }
      hours.push({ weekday, open: d.open, close: d.close, capacity });
    }
    try {
      const res = await fetch(`/api/owner/listings/${encodeURIComponent(listingId)}/pickup-hours`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ timezone: timezone.trim() || null, hours }),
      });
      const body = (await res.json().catch(() => null)) as { updatedAt?: string; message?: string } | null;
      if (!res.ok) {
        setError(body?.message ?? "We couldn't save the pickup hours. Try again.");
        return { ok: false };
      }
      setDirty(false);
      return { ok: true, ...(body?.updatedAt ? { updatedAt: body.updatedAt } : {}) };
    } catch {
      setError("We couldn't save the pickup hours. Check your connection and try again.");
      return { ok: false };
    }
  }, [dirty, extra, days, timezone, listingId]);

  return { days, timezone, loaded, error, update, setZone, persist };
}

/** Fields for the handoff step: which days, from/until, capacity per window, time zone. */
export function PickupHoursFields({ hours, windowMinutes }: { hours: PickupHoursState; windowMinutes?: number }) {
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("timeZone") ?? [];
    } catch {
      return [];
    }
  }, []);
  const { days, timezone, error, update, setZone } = hours;
  return (
    <fieldset className="flex flex-col gap-4 rounded-xl border border-border bg-card p-4" data-testid="pickup-hours">
      <legend className="px-1 text-title-md text-foreground">Pickup hours</legend>
      <p className="text-body-md text-muted-foreground">
        Renters choose a pickup and a return window within these hours{windowMinutes ? ` (${windowMinutes}-minute windows)` : ""}.
        Capacity is how many handoffs you can do in one window. Leave every day off and renters can&apos;t pick a window.
      </p>
      <FormField label="Time zone" hint="Windows are shown in this zone. Leave empty for the platform default.">
        {(c) => (
          <>
            <Input {...c} list="pickup-zones" value={timezone} placeholder="America/Chicago" onChange={(e) => setZone(e.target.value)} />
            <datalist id="pickup-zones">
              {zones.map((z) => (
                <option key={z} value={z} />
              ))}
            </datalist>
          </>
        )}
      </FormField>
      <ul className="flex flex-col gap-3">
        {days.map((d, i) => (
          <li key={DAYS[i]} className="grid items-end gap-3 sm:grid-cols-[10rem_1fr_1fr_6rem]">
            <CheckboxField label={DAYS[i]!} checked={d.on} onCheckedChange={(on) => update(i, { on: on === true })} />
            {d.on ? (
              <>
                <FormField label="From">
                  {(c) => <Input {...c} type="time" value={d.open} onChange={(e) => update(i, { open: e.target.value })} />}
                </FormField>
                <FormField label="Until">
                  {(c) => <Input {...c} type="time" value={d.close} onChange={(e) => update(i, { close: e.target.value })} />}
                </FormField>
                <FormField label="Per window">
                  {(c) => (
                    <Input {...c} inputMode="numeric" value={d.capacity} onChange={(e) => update(i, { capacity: e.target.value })} />
                  )}
                </FormField>
              </>
            ) : null}
          </li>
        ))}
      </ul>
      {error ? (
        <p role="alert" className="text-body-md text-destructive">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

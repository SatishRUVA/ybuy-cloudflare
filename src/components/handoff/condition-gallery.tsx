"use client";

import { useQuery } from "@tanstack/react-query";
import { loadSupabaseBrowserClient } from "@/lib/supabase/lazy";

type Report = {
  id: string;
  kind: string;
  note: string | null;
  created_at: string;
  condition_photos: Array<{ path: string }>;
};

const TITLES: Record<string, string> = {
  pickup_condition: "Condition at pickup",
  renter_accept: "Renter accepted the condition",
  renter_flag: "Renter flagged the condition",
  return_review: "Condition at return",
  damage: "Damage report",
  fallback: "Handoff confirmed without a PIN",
  overdue: "Late return report",
};

/** Photos and notes both parties can see (RLS and the private bucket limit this to the two). */
export function ConditionGallery({ bookingId, refreshKey }: { bookingId: string; refreshKey: string }) {
  const q = useQuery({
    queryKey: ["condition-reports", bookingId, refreshKey],
    queryFn: async () => {
      const supabase = await loadSupabaseBrowserClient();
      if (!supabase) return [];
      const { data } = await supabase
        .from("condition_reports")
        .select("id, kind, note, created_at, condition_photos(path)")
        .eq("booking_id", bookingId)
        .order("created_at", { ascending: true });
      const reports = (data ?? []) as unknown as Report[];
      const paths = reports.flatMap((r) => r.condition_photos.map((p) => p.path));
      const urls = new Map<string, string>();
      if (paths.length > 0) {
        const { data: signed } = await supabase.storage.from("handoff-photos").createSignedUrls(paths, 3600);
        for (const s of signed ?? []) if (s.path && s.signedUrl) urls.set(s.path, s.signedUrl);
      }
      return reports.map((r) => ({ ...r, urls: r.condition_photos.map((p) => urls.get(p.path)).filter(Boolean) as string[] }));
    },
    staleTime: 30_000,
    retry: false,
  });
  const reports = (q.data ?? []).filter((r) => r.note || r.urls.length > 0 || r.kind !== "renter_accept");
  if (reports.length === 0) return null;
  return (
    <section aria-label="Condition reports" className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h3 className="text-title-md text-foreground">Condition reports</h3>
      <ul className="flex flex-col gap-4">
        {reports.map((r) => (
          <li key={r.id} className="flex flex-col gap-2">
            <p className="text-label-lg text-foreground">{TITLES[r.kind] ?? r.kind}</p>
            {r.note ? <p className="text-body-md text-muted-foreground">{r.note}</p> : null}
            {r.urls.length > 0 ? (
              <ul className="flex flex-wrap gap-2">
                {r.urls.map((u, i) => (
                  <li key={u} className="size-20 overflow-hidden rounded-lg border border-border">
                    {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL */}
                    <img src={u} alt={`${TITLES[r.kind] ?? "Condition"} photo ${i + 1}`} className="size-full object-cover" />
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

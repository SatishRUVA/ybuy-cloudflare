"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";

const Options = z.object({
  available: z.boolean(),
  options: z.array(z.number().int()).min(1),
  graceMinutes: z.number().int().nonnegative(),
  dailyRateBps: z.number().int().nonnegative(),
  maxDays: z.number().int().nonnegative(),
});

export function RunningLate({ bookingId }: { bookingId: string }) {
  const [open, setOpen] = useState(false);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [sent, setSent] = useState(false);
  const url = `/api/bookings/${bookingId}/late`;
  const options = useQuery({
    queryKey: ["running-late-options", bookingId],
    queryFn: async () => {
      const response = await fetch(url, { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load late options.");
      return Options.parse(await response.json());
    },
  });
  const send = useMutation({
    mutationFn: async (choice: number) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ minutes: choice, note }),
      });
      const result = z.object({ message: z.string().optional() }).passthrough().parse(await response.json());
      if (!response.ok) throw new Error(result.message ?? "Could not send your update.");
    },
    onSuccess: () => { setOpen(false); setNote(""); setMinutes(null); setSent(true); },
  });
  if (options.isPending) return null;
  if (options.isError) return <Banner tone="error" title="Could not load running-late options." />;
  if (!options.data.available) return null;
  const maxMinutes = Math.max(...options.data.options.filter((value) => value > 0));
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
      <h3 className="text-title-md">Running late?</h3>
      <p className="text-body-md text-muted-foreground">Let the other person know when to expect you.</p>
      {sent ? <Banner tone="success" title="Your update was sent." /> : null}
      <Dialog open={open} onOpenChange={setOpen}>
        <Button className="self-start" variant="secondary" onClick={() => { setSent(false); setOpen(true); }}>Running late</Button>
        <DialogContent title="Let them know" footer={<Button loading={send.isPending} disabled={minutes === null} onClick={() => { if (minutes !== null) send.mutate(minutes); }}>Send update</Button>}>
          <div className="space-y-4">
            <fieldset>
              <legend className="text-label-lg">How late?</legend>
              <div className="flex flex-wrap gap-2">
                {options.data.options.map((value) => (
                  <label key={value} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3">
                    <input type="radio" name="late-minutes" checked={minutes === value} onChange={() => setMinutes(value)} />
                    {value === -1 ? `${maxMinutes}+` : value} min
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="block text-label-lg" htmlFor="late-note">Note (optional)</label>
            <Textarea id="late-note" value={note} onChange={(event) => setNote(event.target.value)} />
            <div className="space-y-2 text-body-md">
              <p className="text-label-lg">What happens</p>
              <ul className="list-disc space-y-1 pl-5">
                <li>The other person receives a message and notification.</li>
                <li>Return fees may apply after {options.data.graceMinutes} minutes, at {options.data.dailyRateBps / 100}% of the daily rate per day, for up to {options.data.maxDays} days.</li>
              </ul>
            </div>
            {send.error ? <Banner tone="error" title={send.error.message} /> : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

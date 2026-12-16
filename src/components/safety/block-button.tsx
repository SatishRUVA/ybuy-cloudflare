"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { apiCall, errorText } from "@/lib/api/call";
import type { BlockPreview } from "@/lib/safety/schema";

export function BlockButton({ userId, name, onBlocked }: {
  userId: string;
  name: string;
  onBlocked?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<BlockPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const router = useRouter();
  const queryClient = useQueryClient();

  async function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) return;
    setPreview(null);
    setError(null);
    try {
      setPreview(await apiCall<BlockPreview>(`/api/users/${userId}/block`));
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function block() {
    setPending(true);
    setError(null);
    try {
      await apiCall(`/api/users/${userId}/block`, { method: "POST" });
      await queryClient.invalidateQueries({ queryKey: ["search", "results"] });
      setDone(true);
      setOpen(false);
      onBlocked?.();
      router.refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      {done ? <Banner tone="success" title={`${name} is blocked.`} /> : null}
      <Dialog open={open} onOpenChange={(next) => void changeOpen(next)}>
        <DialogTrigger asChild><Button variant="destructive" disabled={done}>Block</Button></DialogTrigger>
        <DialogContent
          title={`Block ${name}?`}
          description="Use this if you don't want more contact."
          footer={<>
            <DialogClose asChild><Button variant="secondary">Cancel</Button></DialogClose>
            <Button variant="destructive" loading={pending} disabled={!preview || preview.blockedByViewer} onClick={() => void block()}>Block</Button>
          </>}
        >
          {error ? <Banner tone="error" title={error} /> : null}
          {!preview && !error ? <p role="status">Loading bookings...</p> : null}
          {preview?.blockedByViewer ? (
            <p>You&apos;ve already blocked this person. <Link className="inline-flex min-h-11 items-center text-primary underline" href="/account?section=blocked">Manage blocked people</Link>.</p>
          ) : preview ? (
            <div className="flex flex-col gap-2 text-body-md text-foreground">
              <p className="text-title-md">What happens</p>
              <ul className="list-disc space-y-2 pl-5">
                <li>You can&apos;t message, book, or reply to requests with each other.</li>
                <li>You won&apos;t see their listings or requests in search.</li>
                {preview.bookings.map((booking) => (
                  <li key={booking.id}>
                    Your <Link className="inline-flex min-h-11 items-center text-primary underline" href={`/bookings/${booking.id}`}>booking for {booking.listingTitle}</Link> stays open.
                    {" "}Messages are off, so contact <Link className="inline-flex min-h-11 items-center text-primary underline" href="/help">Support</Link> for pickup or return.
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

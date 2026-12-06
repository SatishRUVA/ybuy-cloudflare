"use client";

import { AlertTriangle, CheckCircle2, Paperclip, Send } from "lucide-react";
import { useEffect, useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { Textarea } from "@/components/ui/textarea";
import { callStaffRpc } from "@/lib/supabase/rpc";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

type Case = {
  id: string;
  publicCode: string;
  bookingCode: string | null;
  subject: string;
  stage: string;
  respondBy: string | null;
  decision: string | null;
  decisionReason: string | null;
  latestMessage: string | null;
  createdAt: string;
};

type HelpData = { tickets: unknown[]; disputes: Case[] };
type NewDispute = { id: string; publicCode: string; stage: string };

const STAGE_LABEL: Record<string, string> = {
  open: "Open",
  waiting_for_other: "Waiting for the other party",
  waiting_for_customer: "Waiting for you",
  under_review: "Under review",
  resolved: "Resolved",
};

/** Customer Help cases: opens a DP case for a booking, uploads evidence and follows the conversation. */
export function DisputeFlow({
  bookingId,
  bookingCode,
  signedIn,
}: {
  bookingId?: string | undefined;
  bookingCode?: string | null;
  signedIn: boolean;
}) {
  const [data, setData] = useState<HelpData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [requested, setRequested] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [pending, setPending] = useState(false);
  const [reply, setReply] = useState<Record<string, string>>({});
  const [active, setActive] = useState<string | null>(null);

  async function load() {
    if (!signedIn) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("Help is unavailable.");
      const result = await callStaffRpc<HelpData>(client, "customer_help", bookingId ? { p_booking: bookingId } : {});
      setData(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load your cases.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookingId, signedIn]);

  async function uploadEvidence(disputeId: string, targetBooking: string) {
    const client = getSupabaseBrowserClient();
    if (!client || files.length === 0) return [];
    const attachments: { path: string; name: string }[] = [];
    for (const file of files.slice(0, 5)) {
      if (file.size > 5 * 1024 * 1024) throw new Error("Each file must be 5 MB or smaller.");
      const safe = file.name.replace(/[^A-Za-z0-9._-]/g, "_");
      const path = `${targetBooking}/${Date.now()}-${safe}`;
      const { error: uploadError } = await client.storage
        .from("dispute-evidence")
        .upload(path, file, { upsert: false });
      if (uploadError) throw new Error(uploadError.message);
      attachments.push({ path, name: file.name });
    }
    if (attachments.length) {
      await callStaffRpc(client, "reply_dispute", {
        p_dispute: disputeId,
        p_body: "Evidence attached.",
        p_attachments: attachments,
      });
    }
    return attachments;
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!bookingId || !subject.trim() || !description.trim()) return;
    setPending(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("Help is unavailable.");
      const cents = requested.trim() ? Math.round(Number(requested) * 100) : null;
      if (cents !== null && (!Number.isFinite(cents) || cents < 0)) throw new Error("Enter a valid amount.");
      const opened = await callStaffRpc<NewDispute>(client, "open_dispute", {
        p_booking: bookingId,
        p_subject: subject.trim(),
        p_description: description.trim(),
        p_requested_cents: cents,
      });
      await uploadEvidence(opened.id, bookingId);
      setSubject("");
      setDescription("");
      setRequested("");
      setFiles([]);
      setActive(opened.id);
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not open your case.");
    } finally {
      setPending(false);
    }
  }

  async function sendReply(disputeId: string) {
    const body = (reply[disputeId] ?? "").trim();
    if (!body) return;
    setPending(true);
    setError(null);
    try {
      const client = getSupabaseBrowserClient();
      if (!client) throw new Error("Help is unavailable.");
      await callStaffRpc(client, "reply_dispute", { p_dispute: disputeId, p_body: body });
      setReply((prev) => ({ ...prev, [disputeId]: "" }));
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send your reply.");
    } finally {
      setPending(false);
    }
  }

  if (!signedIn) {
    return (
      <div className="max-w-xl rounded-lg border border-border bg-card p-4 text-body-md text-muted-foreground">
        Sign in to open a case about a booking and follow its progress here.
      </div>
    );
  }

  return (
    <div className="flex max-w-3xl flex-col gap-6">
      {error ? <Banner tone="error" title={error} /> : null}
      {bookingId ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-lg border border-border bg-card p-5">
          <div>
            <h3 className="text-title-lg text-foreground">Report a problem with this booking</h3>
            <p className="mt-1 text-body-md text-muted-foreground">
              {bookingCode ? `Booking ${bookingCode}. ` : ""}We pause the owner&apos;s payout while a case is open.
              We aim to respond within 48 hours.
            </p>
          </div>
          <FormField label="What is the problem?" required>
            {(c) => (
              <Input {...c} value={subject} maxLength={120} onChange={(e) => setSubject(e.target.value)} />
            )}
          </FormField>
          <FormField label="Tell us what happened" required>
            {(c) => (
              <Textarea {...c} rows={5} value={description} onChange={(e) => setDescription(e.target.value)} />
            )}
          </FormField>
          <FormField label="Amount involved (optional)" hint="Only if you are asking for money back.">
            {(c) => (
              <Input
                {...c}
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={requested}
                onChange={(e) => setRequested(e.target.value)}
              />
            )}
          </FormField>
          <label className="flex flex-col gap-2 text-label-md text-foreground">
            Evidence (optional, up to 5 files)
            <span className="flex items-center gap-2 text-body-sm text-muted-foreground">
              <Paperclip aria-hidden="true" className="size-4" /> Images or PDF, 5 MB each.
            </span>
            <input
              type="file"
              multiple
              accept="image/webp,image/jpeg,image/png,application/pdf"
              onChange={(e) => setFiles(Array.from(e.target.files ?? []))}
              className="text-body-md"
            />
          </label>
          <Button type="submit" className="self-start" disabled={pending || !subject.trim() || !description.trim()}>
            {pending ? "Opening case…" : "Open a case"}
          </Button>
        </form>
      ) : null}

      <section aria-labelledby="my-cases-h" className="flex flex-col gap-3">
        <h3 id="my-cases-h" className="text-title-lg text-foreground">Your cases</h3>
        {loading ? <p className="text-body-md text-muted-foreground">Loading your cases…</p> : null}
        {!loading && data?.disputes.length === 0 ? (
          <p className="text-body-md text-muted-foreground">You have no open cases.</p>
        ) : null}
        {data?.disputes.map((item) => (
          <article key={item.id} className="rounded-lg border border-border bg-card p-4">
            <button
              type="button"
              onClick={() => setActive(active === item.id ? null : item.id)}
              className="flex w-full flex-wrap items-center justify-between gap-2 text-left"
              aria-expanded={active === item.id}
            >
              <span>
                <span className="block text-label-lg text-foreground">{item.publicCode} · {item.subject}</span>
                <span className="block text-body-sm text-muted-foreground">
                  {item.bookingCode ? `Booking ${item.bookingCode} · ` : ""}{STAGE_LABEL[item.stage] ?? item.stage}
                </span>
              </span>
              {item.stage === "resolved" ? (
                <CheckCircle2 aria-hidden="true" className="size-5 text-primary" />
              ) : (
                <AlertTriangle aria-hidden="true" className="size-5 text-muted-foreground" />
              )}
            </button>
            {item.respondBy && item.stage !== "resolved" ? (
              <p className="mt-2 text-body-sm text-muted-foreground">
                We aim to respond by <LocalTime iso={item.respondBy} showZone />.
              </p>
            ) : null}
            {item.decisionReason ? (
              <p className="mt-2 rounded-md bg-surface-low p-3 text-body-md">{item.decisionReason}</p>
            ) : null}
            {active === item.id ? (
              <div className="mt-3 flex flex-col gap-3 border-t border-border pt-3">
                {item.latestMessage ? (
                  <p className="text-body-md text-muted-foreground">Latest: {item.latestMessage}</p>
                ) : null}
                {item.stage !== "resolved" ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <Textarea
                      aria-label={`Reply to ${item.publicCode}`}
                      rows={2}
                      value={reply[item.id] ?? ""}
                      onChange={(e) => setReply((prev) => ({ ...prev, [item.id]: e.target.value }))}
                      className="min-w-64 flex-1"
                    />
                    <Button type="button" onClick={() => void sendReply(item.id)} disabled={pending || !(reply[item.id] ?? "").trim()}>
                      <Send aria-hidden="true" className="size-4" /> Send
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </article>
        ))}
      </section>
      {data?.tickets.length ? (
        <p className="text-body-sm text-muted-foreground">
          You also have {data.tickets.length} support {data.tickets.length === 1 ? "message" : "messages"}. See the
          replies we sent to your email.
        </p>
      ) : null}
    </div>
  );
}

"use client";

import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { LocalTime } from "@/components/ui/local-time";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";

type SupportRequestReceipt = { id: string; publicCode: string; replyBy: string };

/** Contact form; with a booking id it is "Report a problem" and is linked to that booking. */
export function ContactForm({ bookingId, signedOut = false }: { bookingId?: string | undefined; signedOut?: boolean }) {
  const [email, setEmail] = useState("");
  const [topic, setTopic] = useState(bookingId ? "Problem with a booking" : "");
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"idle" | "pending" | "sent">("idle");
  const [receipt, setReceipt] = useState<SupportRequestReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("pending");
    setError(null);
    try {
      const result = await apiCall<SupportRequestReceipt>("/api/support", {
        body: { kind: bookingId ? "problem" : "contact", topic, message, bookingId, email: signedOut ? email : undefined },
      });
      if (!result.publicCode || !result.replyBy || Number.isNaN(Date.parse(result.replyBy))) {
        throw new Error("The support request was created without a reply deadline.");
      }
      setReceipt(result);
      setState("sent");
      setMessage("");
    } catch (err) {
      setError(errorText(err));
      setState("idle");
    }
  }

  if (state === "sent" && receipt) {
    return (
      <Banner
        tone="success"
        title={`We got your request ${receipt.publicCode}. We'll reply by`}
        description={<LocalTime iso={receipt.replyBy} showZone />}
      />
    );
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex max-w-xl flex-col gap-3" aria-label="Contact support">
      {error ? <Banner tone="error" title={error} /> : null}
      {signedOut ? (
        <FormField label="Your email" required hint="So we can reply.">
          {(c) => <Input {...c} type="email" autoComplete="email" value={email} maxLength={254} onChange={(e) => setEmail(e.target.value)} />}
        </FormField>
      ) : null}
      <FormField label="Topic" required>
        {(c) => <Input {...c} value={topic} maxLength={120} onChange={(e) => setTopic(e.target.value)} />}
      </FormField>
      <FormField label="How can we help?" required hint="Don't include card numbers or passwords.">
        {(c) => <Textarea {...c} rows={6} value={message} onChange={(e) => setMessage(e.target.value)} />}
      </FormField>
      <Button type="submit" className="self-start" disabled={state === "pending" || !topic.trim() || !message.trim() || (signedOut && !email.trim())}>
        {state === "pending" ? "Sending…" : "Send"}
      </Button>
    </form>
  );
}

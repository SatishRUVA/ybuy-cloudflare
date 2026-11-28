"use client";

import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { apiCall, errorText } from "@/lib/api/call";

/** Contact form; with a booking id it is "Report a problem" and is linked to that booking. */
export function ContactForm({ bookingId }: { bookingId?: string | undefined }) {
  const [topic, setTopic] = useState(bookingId ? "Problem with a booking" : "");
  const [message, setMessage] = useState("");
  const [state, setState] = useState<"idle" | "pending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("pending");
    setError(null);
    try {
      await apiCall("/api/support", { body: { kind: bookingId ? "problem" : "contact", topic, message, bookingId } });
      setState("sent");
      setMessage("");
    } catch (err) {
      setError(errorText(err));
      setState("idle");
    }
  }

  if (state === "sent") {
    return <Banner tone="success" title="Thanks, we got your message and will reply by email." />;
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex max-w-xl flex-col gap-3" aria-label="Contact support">
      {error ? <Banner tone="error" title={error} /> : null}
      <FormField label="Topic" required>
        {(c) => <Input {...c} value={topic} maxLength={120} onChange={(e) => setTopic(e.target.value)} />}
      </FormField>
      <FormField label="How can we help?" required hint="Don't include card numbers or passwords.">
        {(c) => <Textarea {...c} rows={6} value={message} onChange={(e) => setMessage(e.target.value)} />}
      </FormField>
      <Button type="submit" className="self-start" disabled={state === "pending" || !topic.trim() || !message.trim()}>
        {state === "pending" ? "Sending…" : "Send"}
      </Button>
    </form>
  );
}

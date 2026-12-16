"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

const ERRORS: Record<string, string> = {
  request_closed: "This request is closed. Send a new request from Help.",
  invalid_message: "Write a message first.",
  not_found: "This request isn't available.",
};

/** Reply box under a support conversation. The request reopens and goes back to the team. */
export function RequestReply({ id }: { id: string }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    const client = getSupabaseBrowserClient();
    if (!client || !body.trim()) return;
    setPending(true);
    setError(null);
    const { error: rpcError } = await client.rpc("my_support_reply", { p_ticket: id, p_body: body.trim() });
    setPending(false);
    if (rpcError) {
      const code = Object.keys(ERRORS).find((k) => rpcError.message.includes(k));
      setError(code ? ERRORS[code]! : "Your reply wasn't sent. Try again.");
      return;
    }
    setBody("");
    router.refresh();
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void send(); }}>
      {error ? <Banner tone="error" title={error} /> : null}
      <Textarea aria-label="Your reply" rows={4} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Write a reply to the support team" />
      <Button type="submit" className="self-end" disabled={pending || !body.trim()}>
        <Send aria-hidden="true" className="size-4" /> Send reply
      </Button>
    </form>
  );
}

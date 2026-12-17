"use client";

import { Send } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { getSupabaseBrowserClient } from "@/lib/supabase/browser";

const ERRORS: Record<string, string> = {
  invalid_message: "Write a message first.",
  not_found: "This request isn't available.",
};

/** Reply box under a support conversation. The request reopens and goes back to the team. */
export function RequestReply({ id, closed = false }: { id: string; closed?: boolean }) {
  const router = useRouter();
  const [body, setBody] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);

  async function send() {
    const client = getSupabaseBrowserClient();
    if (!body.trim()) return;
    setPending(true);
    setError(null);
    try {
      if (!client) throw new Error("unavailable");
      const { data, error: rpcError } = await client.rpc("my_support_reply", { p_ticket: id, p_body: body.trim() });
      if (rpcError) throw rpcError;
      const result = data && typeof data === "object" ? data as { ok?: unknown; code?: unknown; ticketId?: unknown; newCase?: unknown } : null;
      if (result?.ok !== true) {
        const code = typeof result?.code === "string" ? result.code : "";
        throw new Error(code || "unavailable");
      }
      setBody("");
      setConfirmOpen(false);
      if (result.newCase === true && typeof result.ticketId === "string") {
        toast.success("Your new request was sent.");
        router.push(`/help/requests/${result.ticketId}`);
      } else {
        toast.success("Your reply was sent.");
        router.refresh();
      }
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      const message = ERRORS[code] ?? "Your reply wasn't sent. Try again.";
      setError(message);
      toast.error(message);
    } finally {
      setPending(false);
    }
  }

  return (
    <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); setConfirmOpen(true); }}>
      {error ? <Banner tone="error" title={error} /> : null}
      <Textarea aria-label="Your reply" rows={4} maxLength={5000} value={body} onChange={(e) => setBody(e.target.value)} placeholder={closed ? "Start a new request with your message" : "Write a reply to the support team"} />
      <Button type="submit" className="self-end" disabled={pending || !body.trim()}>
        Review reply…
      </Button>
      <Dialog open={confirmOpen} onOpenChange={(open) => { setConfirmOpen(open); if (!open) setError(null); }}>
        <DialogContent
          title={closed ? "Start a new request?" : "Send your reply?"}
          description="Check what will happen before sending."
          footer={(
            <>
              <DialogClose asChild><Button variant="secondary">Keep editing</Button></DialogClose>
              <Button type="button" disabled={pending || !body.trim()} loading={pending} onClick={() => void send()}>
                <Send aria-hidden="true" className="size-4" /> Send reply
              </Button>
            </>
          )}
        >
          <div className="flex flex-col gap-2">
            <p className="text-label-lg text-foreground">What happens</p>
            <ul className="list-disc space-y-1 pl-5 text-body-md text-muted-foreground">
              {closed ? (
                <>
                  <li>This closed request stays unchanged.</li>
                  <li>Your message starts a new support case.</li>
                </>
              ) : (
                <>
                  <li>Your message is added to this support case.</li>
                  <li>If it was resolved or waiting, it reopens and the assignee is alerted.</li>
                </>
              )}
            </ul>
            {error ? <Banner tone="error" title={error} /> : null}
          </div>
        </DialogContent>
      </Dialog>
    </form>
  );
}

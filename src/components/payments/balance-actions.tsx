"use client";

import { Lock, Wallet } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";

type Action = "pay" | "offset";

async function post(url: string): Promise<{ ok: boolean; body: { url?: string; message?: string; error?: string } }> {
  const res = await fetch(url, { method: "POST" });
  const body = (await res.json().catch(() => ({}))) as { url?: string; message?: string; error?: string };
  return { ok: res.ok, body };
}

/**
 * Pay now (Stripe Checkout) or, when the server says the renter's own upcoming payouts cover it,
 * deduct the balance from them. Amounts and eligibility come from the server; this only calls.
 */
export function BalanceActions({ balanceId, canOffset }: { balanceId: string; canOffset: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<Action | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (action: Action) => {
    setBusy(action);
    setError(null);
    try {
      const url = `/api/payments/balances/${balanceId}/${action === "pay" ? "checkout" : "offset"}`;
      let { ok, body } = await post(url);
      if (action === "pay" && !ok && body.error === "in_progress") {
        await new Promise((resolve) => setTimeout(resolve, 1000));
        ({ ok, body } = await post(url));
      }
      if (!ok) {
        setError(body.message ?? "Try again in a moment.");
        router.refresh();
        return;
      }
      if (action === "pay" && body.url) {
        window.location.assign(body.url);
        return;
      }
      router.refresh();
    } catch {
      setError("Try again in a moment.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-3">
        <Button size="sm" loading={busy === "pay"} disabled={busy !== null} onClick={() => run("pay")}>
          <Lock aria-hidden="true" />
          {busy === "pay" ? "Opening payment…" : "Pay now"}
        </Button>
        {canOffset ? (
          <Button size="sm" variant="secondary" loading={busy === "offset"} disabled={busy !== null} onClick={() => run("offset")}>
            <Wallet aria-hidden="true" />
            Deduct from my payouts
          </Button>
        ) : null}
      </div>
      {error ? <Banner tone="error" title="That didn't work" description={error} /> : null}
    </div>
  );
}

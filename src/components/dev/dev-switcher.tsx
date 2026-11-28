"use client";

import { useState } from "react";

// Marker proven absent from production builds by scripts/verify-dev-mock-guard.mjs.
export const DEV_SWITCHER_PANEL_MARKER = "ybuy-dev-switcher-do-not-ship";

type Account = { key: string; role: string; email: string; first: string; last: string; state: string };

/** Dev-only "Switch profile" dropdown: signs in as a seeded @ybuy.test user and reloads. */
export function DevSwitcher({ accounts }: { accounts: Account[] }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const group = (role: string) => accounts.filter((a) => a.role === role);

  async function onChange(email: string) {
    if (!email) return;
    setBusy(true);
    setError(null);
    const res = await fetch("/dev/switch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    if (res?.ok) {
      window.location.reload();
      return;
    }
    setBusy(false);
    setError("Switch failed. Has the seed run?");
  }

  return (
    <label data-dev-marker={DEV_SWITCHER_PANEL_MARKER} className="flex items-center gap-1 text-xs">
      <span className="sr-only">Switch profile</span>
      <select
        aria-label="Switch profile"
        disabled={busy}
        defaultValue=""
        onChange={(e) => void onChange(e.target.value)}
        className="max-w-48 rounded-md border border-dashed border-border bg-card px-2 py-1"
      >
        <option value="">Switch profile</option>
        {(["owner", "renter"] as const).map((role) => (
          <optgroup key={role} label={role === "owner" ? "Owners" : "Renters"}>
            {group(role).map((a) => (
              <option key={a.email} value={a.email}>
                {a.first} {a.last}: {a.state}
              </option>
            ))}
          </optgroup>
        ))}
      </select>
      {error ? <span role="alert">{error}</span> : null}
    </label>
  );
}

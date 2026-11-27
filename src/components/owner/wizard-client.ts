import {
  errorMessage,
  type PublishResult,
  PublishResultSchema,
  type SaveStepId,
  type StepError,
} from "@/lib/api/schemas/owner-listing";

export type SaveOutcome<T> = { ok: true; value: T } | { ok: false; error: StepError };

async function call<T>(path: string, body: unknown, parse: (v: unknown) => T): Promise<SaveOutcome<T>> {
  try {
    const res = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
      const e = json as Partial<StepError>;
      const code = e.error ?? "failed";
      return {
        ok: false,
        error: { error: code, message: e.message ?? errorMessage(code), detail: e.detail },
      };
    }
    return { ok: true, value: parse(json) };
  } catch {
    return {
      ok: false,
      error: { error: "network", message: "Check your connection and try again." },
    };
  }
}

export function saveWizardStep(id: string, step: SaveStepId, input: object) {
  return call(`/api/owner/listings/${id}/steps/${step}`, input, (v) => v as { updatedAt: string });
}

export function publishWizard(id: string): Promise<SaveOutcome<PublishResult>> {
  return call(`/api/owner/listings/${id}/publish`, undefined, (v) => PublishResultSchema.parse(v));
}

/** "12.50" → 1250. Returns null for blank or unparseable input. */
export function dollarsToCents(value: string): number | null {
  const v = value.trim().replace(/^\$/, "").replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}

/** 1250 → "12.50"; null/undefined → "". */
export function centsToDollars(cents: number | null | undefined): string {
  return cents == null ? "" : (cents / 100).toFixed(2);
}

export function percentToBps(value: string): number | null {
  const v = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(v)) return null;
  return Math.round(Number(v) * 100);
}
export const bpsToPercent = (bps: number | null | undefined) =>
  bps == null ? "" : String(bps / 100);

/** Limits the server sent back with a rejection, in words ("Maximum $50.00"). */
export function limitHint(detail: StepError["detail"], format: (cents: number) => string): string {
  if (!detail) return "";
  const parts: string[] = [];
  if (typeof detail.maxCents === "number") parts.push(`Maximum ${format(detail.maxCents)}.`);
  if (typeof detail.maxMiles === "number") parts.push(`Maximum ${detail.maxMiles} miles.`);
  if (typeof detail.max === "number") parts.push(`Maximum ${detail.max}.`);
  if (typeof detail.min === "number") parts.push(`Minimum ${detail.min}.`);
  return parts.join(" ");
}

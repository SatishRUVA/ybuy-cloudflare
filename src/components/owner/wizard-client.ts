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


export type AiDraft = { title: string; description: string; categoryId: string | null };

/** Asks the server for an AI title and description from the uploaded photos. Never throws. */
export function requestAiDraft(id: string, paths: string[]): Promise<SaveOutcome<AiDraft>> {
  return call(`/api/owner/listings/${id}/ai-draft`, { paths }, (v) => {
    const d = v as Partial<AiDraft>;
    if (typeof d.title !== "string" || typeof d.description !== "string") throw new Error("bad draft");
    return { title: d.title, description: d.description, categoryId: d.categoryId ?? null };
  });
}

/** Text typed or drafted on the photos step, carried to the item step until the listing is saved. */
const CARRY_KEY = (id: string) => `ybuy:listing-draft:${id}`;
export type CarriedText = { title: string; description: string; categoryId: string | null };

export function carryText(id: string, text: CarriedText): void {
  try {
    sessionStorage.setItem(CARRY_KEY(id), JSON.stringify(text));
  } catch {
    /* storage can be unavailable; the owner retypes on the next step */
  }
}

export function takeCarriedText(id: string): CarriedText | null {
  try {
    const raw = sessionStorage.getItem(CARRY_KEY(id));
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<CarriedText>;
    return {
      title: typeof v.title === "string" ? v.title : "",
      description: typeof v.description === "string" ? v.description : "",
      categoryId: typeof v.categoryId === "string" ? v.categoryId : null,
    };
  } catch {
    return null;
  }
}

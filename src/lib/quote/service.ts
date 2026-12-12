import type { RpcClient } from "@/lib/search/service";
import { computeQuote, type QuoteResult } from "./engine";
import { QuoteInputsSchema, type QuoteRequest } from "./schema";

export class QuoteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "QuoteError";
  }
}

export type QuoteServiceResult =
  | (Extract<QuoteResult, { ok: true }> & {
      pricingInputs: Pick<ReturnType<typeof QuoteInputsSchema.parse>, "dailyRateCents" | "discountTiers">;
    })
  | Extract<QuoteResult, { ok: false }>
  | { ok: false; status: 404; body: { error: "listing_not_found"; message: string } };

/** Reads the listing's facts (RLS: published only) and prices the request. */
export async function quoteListing(
  client: RpcClient,
  req: QuoteRequest,
  today: string,
): Promise<QuoteServiceResult> {
  const { data, error } = await client.rpc("get_quote_inputs", {
    target: req.listingId,
    start_date: req.startDate,
    end_date: req.endDate,
    ...(req.handoff === "delivery" && req.extras?.deliveryZip
      ? { delivery_zip: req.extras.deliveryZip }
      : {}),
  });
  if (error) throw new QuoteError(error.message);
  if (data === null || data === undefined) {
    return {
      ok: false,
      status: 404,
      body: { error: "listing_not_found", message: "This listing isn't available." },
    };
  }
  const inputs = QuoteInputsSchema.parse(data);
  const result = computeQuote(inputs, req, today);
  if (!result.ok) return result;
  return {
    ...result,
    pricingInputs: { dailyRateCents: inputs.dailyRateCents, discountTiers: inputs.discountTiers },
  };
}

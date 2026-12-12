// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import Stripe from "stripe";

vi.mock("server-only", () => ({}));

import { checkoutSessionExpiry } from "./checkout";
import { startExtensionCheckout } from "./extensions";

const BOOKING = "60000000-0000-4000-8000-000000000001";
const EXTENSION = "60000000-0000-4000-8000-000000000002";
const NOW = Date.parse("2026-12-12T12:00:00.000Z");
const rpc = vi.fn();
const stripe = new Stripe("sk_test_unit", { httpClient: Stripe.createFetchHttpClient() });
const create = vi.spyOn(stripe.checkout.sessions, "create");

const pending = {
  id: EXTENSION,
  newEndDate: "2026-12-15",
  expiresAt: "2026-12-12T13:00:00.000Z",
  totalCents: 4300,
  chargeClass: "charge",
  approvalRequired: false,
};

beforeEach(() => {
  rpc.mockResolvedValue({ data: pending, error: null });
  create.mockResolvedValue({
    id: "cs_extension",
    url: "https://checkout.stripe.test/session",
    status: "open",
    payment_status: "unpaid",
    amount_total: 4300,
    payment_method_types: ["card"],
  } as Stripe.Response<Stripe.Checkout.Session>);
});
afterEach(() => vi.clearAllMocks());

it("creates a Checkout session with extension metadata and the configured expiry", async () => {
  const result = await startExtensionCheckout(
    { db: { rpc }, stripe },
    BOOKING,
    EXTENSION,
    { siteUrl: "https://ybuy.test/", sessionMinutes: 30, paymentMethodConfig: "pmc_test", nowMs: NOW },
  );
  const expiresAt = checkoutSessionExpiry(NOW, 30);
  expect(result).toEqual({ url: "https://checkout.stripe.test/session" });
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      mode: "payment",
      client_reference_id: EXTENSION,
      metadata: { kind: "extension", extension_id: EXTENSION, booking_id: BOOKING },
      line_items: [{
        quantity: 1,
        price_data: {
          currency: "usd",
          unit_amount: 4300,
          product_data: { name: "Rental extension", description: "Return by 2026-12-15" },
        },
      }],
      payment_method_configuration: "pmc_test",
      payment_intent_data: {
        transfer_group: `booking_${BOOKING}`,
        metadata: { kind: "extension", extension_id: EXTENSION, booking_id: BOOKING },
      },
      expires_at: expiresAt,
      success_url: `https://ybuy.test/bookings/${BOOKING}?extension=confirming`,
      cancel_url: `https://ybuy.test/bookings/${BOOKING}`,
    }),
    { idempotencyKey: `extension:${EXTENSION}` },
  );
  expect(rpc).toHaveBeenNthCalledWith(1, "pending_booking_extension", { p_booking: BOOKING });
  expect(rpc).toHaveBeenNthCalledWith(2, "begin_extension_checkout", {
    p_extension: EXTENSION,
    p_session_id: "cs_extension",
    p_session_expires_at: new Date(expiresAt * 1000).toISOString(),
  });
});

it("does not record a checkout session when Stripe creation fails", async () => {
  create.mockRejectedValueOnce(new Error("Stripe unavailable"));
  await expect(startExtensionCheckout(
    { db: { rpc }, stripe },
    BOOKING,
    EXTENSION,
    { siteUrl: "https://ybuy.test", sessionMinutes: 30, nowMs: NOW },
  )).rejects.toThrow("Stripe unavailable");
  expect(rpc).toHaveBeenCalledTimes(1);
});

it("rejects a pending extension that does not match the requested ID", async () => {
  rpc.mockResolvedValueOnce({ data: null, error: null });
  await expect(startExtensionCheckout(
    { db: { rpc }, stripe },
    BOOKING,
    EXTENSION,
    { siteUrl: "https://ybuy.test", sessionMinutes: 30, nowMs: NOW },
  )).rejects.toMatchObject({ code: "extension_not_found" });
  expect(create).not.toHaveBeenCalled();
});

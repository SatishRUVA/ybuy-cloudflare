// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PayoutsView, RefundsView, TransactionsView } from "./money-views";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const transaction = {
  id: "t1",
  publicCode: "TX-ABC123",
  kind: "rental_charge",
  bookingCode: "BK-7K4Q2M",
  amountCents: 8450,
  status: "captured",
  stripeIdMasked: "pi_4242",
  createdAt: "2026-11-30T10:00:00.000Z",
  party: "Maya",
};

const notice = {
  id: "n1",
  kind: "email_failed",
  recipient: "m***@example.com",
  status: "failed",
  attempts: 3,
  lastError: "Provider unavailable",
  createdAt: "2026-11-30T09:00:00.000Z",
};

const payout = {
  id: "p1",
  publicCode: "PO-XYZ789",
  ownerName: "Owen",
  amountCents: 12000,
  status: "failed",
  failureReason: "Bank account changed",
  eligibleAt: "2026-11-29T10:00:00.000Z",
  stripeTransferIdMasked: "tr_1234",
};

const refund = {
  id: "r1",
  publicCode: "RF-001",
  bookingCode: "BK-7K4Q2M",
  amountCents: 5000,
  status: "pending_approval",
  cardLast4: "4242",
  reason: "not_as_described: Item was different",
  createdAt: "2026-11-30T10:00:00.000Z",
  approvalRequestId: "a1",
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_transactions") return { data: { items: [transaction] }, error: null };
    if (fn === "staff_notifications") return { data: { items: [notice] }, error: null };
    if (fn === "staff_payouts_portal") return { data: { items: [payout] }, error: null };
    if (fn === "staff_payout_retry") return { data: { ok: true, status: "scheduled" }, error: null };
    if (fn === "staff_refunds_portal") return { data: { items: [refund] }, error: null };
    if (fn === "staff_refund_request")
      return { data: { ok: true, allowed: false, needsApproval: true }, error: null };
    return { data: {}, error: null };
  });
});

it("lists masked ledger rows with notifications and forwards the lookup to the RPC", async () => {
  render(<TransactionsView />);
  expect(await screen.findByText("TX-ABC123")).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith("staff_transactions", { p_query: "", p_limit: 100 });
  expect(screen.getByText("pi_4242")).toBeTruthy();
  expect(screen.getByText(/email failed/)).toBeTruthy();
  expect(screen.getByText("Provider unavailable")).toBeTruthy();

  fireEvent.change(screen.getByRole("searchbox", { name: "Search transactions" }), {
    target: { value: "BK-7K4Q2M" },
  });
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_transactions", {
      p_query: "BK-7K4Q2M",
      p_limit: 100,
    }),
  );
});

it("retries a failed payout with a logged reason code and note", async () => {
  render(<PayoutsView />);
  fireEvent.click(await screen.findByText("PO-XYZ789"));
  const panel = screen.getByRole("dialog");
  expect(within(panel).getByText("Bank account changed")).toBeTruthy();

  fireEvent.click(within(panel).getByRole("button", { name: "Retry transfer" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(screen.getByRole("option", { name: "Bank details need updating" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
    target: { value: "Owner updated the account" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Retry payout" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_payout_retry", {
      p_transfer: "p1",
      p_reason: "Owner updated the account",
      p_code: "bank_details",
    }),
  );
});

it("requests a refund and shows that an over-limit request waits for Approvals", async () => {
  render(<RefundsView />);
  expect(await screen.findByText("RF-001")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Request refund" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Booking ID" }), {
    target: { value: "70000000-0000-4000-8000-0000000000b1" },
  });
  fireEvent.change(screen.getByRole("spinbutton", { name: "Refund amount" }), {
    target: { value: "45.50" },
  });
  fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(screen.getByRole("option", { name: "Not as described" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Refund note" }), {
    target: { value: "Item was different" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send request" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_refund_request", {
      p_booking: "70000000-0000-4000-8000-0000000000b1",
      p_cents: 4550,
      p_reason: "not_as_described: Item was different",
    }),
  );
  expect(await screen.findByText(/Approval requested/)).toBeTruthy();
});

it("shows a refund's approval request id without exposing the full card", async () => {
  render(<RefundsView />);
  fireEvent.click(await screen.findByText("RF-001"));
  const panel = screen.getByRole("dialog");
  expect(within(panel).getByText("a1")).toBeTruthy();
  expect(within(panel).getByText("•••• 4242")).toBeTruthy();
});

// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CustomerProfileView } from "./customer-profile-view";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const profile = {
  maskedName: "M*** A***",
  emailMasked: "m***@example.com",
  phoneMasked: "(•••) •••-1234",
  status: "active",
  rating: 4.8,
  bookingsCount: 7,
  listingsCount: 2,
  spentCents: 18000,
  earnedCents: 9000,
  openTickets: 1,
  openDisputes: 0,
  balanceOwedCents: 0,
  payoutStatus: "ready",
  verification: "verified",
  signals: ["Shared device with another account"],
};

const timeline = {
  items: [
    {
      id: "t1",
      at: "2026-11-30T10:00:00.000Z",
      kind: "booking",
      title: "Booking BK-1",
      detail: "confirmed",
      route: "/admin/bookings/b1",
    },
  ],
};

const linked = {
  items: [
    {
      userId: "u2",
      name: "Other account",
      reason: "shared_device",
      match: "DV-123",
      profileRoute: "/admin/customers/u2",
    },
  ],
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_customer_profile") return { data: profile, error: null };
    if (fn === "staff_customer_timeline") return { data: timeline, error: null };
    if (fn === "staff_customer_linked") return { data: linked, error: null };
    if (fn === "staff_reveal") {
      return { data: { kind: "contact", value: "maya@example.com · +1 555 010 1234" }, error: null };
    }
    if (fn === "staff_open_messages") {
      return {
        data: { items: [{ id: "m1", at: "2026-11-29T09:00:00.000Z", from: "Maya", body: "Where is it?" }] },
        error: null,
      };
    }
    if (fn === "staff_add_note") return { data: { ok: true, id: "n1" }, error: null };
    if (fn === "staff_queue_email") return { data: { ok: true }, error: null };
    if (fn === "staff_set_account_status") return { data: { ok: true }, error: null };
    return { data: {}, error: null };
  });
});

function pickReason(label: string, note: string) {
  fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
  fireEvent.click(screen.getByRole("option", { name: label }));
  fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: note } });
}

function switchTab(name: string) {
  const tab = screen.getByRole("tab", { name });
  fireEvent.mouseDown(tab);
  fireEvent.click(tab);
}

it("shows the masked overview, watch signals and linked accounts", async () => {
  render(<CustomerProfileView userId="u1" />);
  expect(await screen.findByText("M*** A***")).toBeTruthy();
  expect(screen.getByText("m***@example.com")).toBeTruthy();
  expect(screen.getByText("Shared device with another account")).toBeTruthy();
  expect(screen.getByText("$180.00")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Flag" }).hasAttribute("disabled")).toBe(true);

  switchTab("Devices & links");
  expect(await screen.findByRole("link", { name: "Other account" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Other account" }).getAttribute("href")).toBe(
    "/admin/customers/u2",
  );
});

it("reveals contact details only after a reason code and note", async () => {
  render(<CustomerProfileView userId="u1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Reveal contact" }));
  pickReason("Fraud or chargeback", "Investigating a report");
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_reveal", {
      p_user: "u1",
      p_kind: "contact",
      p_reason: "Investigating a report",
      p_code: "fraud",
    }),
  );
  expect(await screen.findByText(/maya@example\.com/)).toBeTruthy();
});

it("opens private messages with a reason and appends staff notes", async () => {
  render(<CustomerProfileView userId="u1" />);
  switchTab("Messages");
  fireEvent.click(await screen.findByRole("button", { name: "Open messages" }));
  pickReason("Dispute or complaint", "Checking handoff dispute");
  fireEvent.click(screen.getByRole("button", { name: "Open messages" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_open_messages", {
      p_user: "u1",
      p_reason: "Checking handoff dispute",
      p_code: "dispute",
    }),
  );
  expect(await screen.findByText("Where is it?")).toBeTruthy();

  switchTab("Notes");
  fireEvent.change(screen.getByRole("textbox", { name: "Add a staff note" }), {
    target: { value: "Checked shared device" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Add note" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_add_note", {
      p_user: "u1",
      p_body: "Checked shared device",
    }),
  );
  expect(await screen.findByText("Checked shared device")).toBeTruthy();
});

it("queues a reason-logged email and restricts the account through the staff RPC", async () => {
  render(<CustomerProfileView userId="u1" />);
  fireEvent.click(await screen.findByRole("button", { name: "Resend email" }));
  fireEvent.click(screen.getByRole("combobox", { name: "Email kind" }));
  fireEvent.click(screen.getByRole("option", { name: "Verification link" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Reason" }), {
    target: { value: "Customer asked for a new link" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Queue email" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_queue_email", {
      p_user: "u1",
      p_kind: "verification",
      p_reason: "Customer asked for a new link",
    }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Restrict" }));
  pickReason("Safety concern", "Reported harassment");
  fireEvent.click(screen.getByRole("button", { name: "Restrict account" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_set_account_status", {
      p_user: "u1",
      p_status: "restricted",
      p_reason: "safety: Reported harassment",
      p_expires_at: null,
    }),
  );
});

// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DisputesView } from "./disputes-view";

const rpc = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const item = {
  id: "d1",
  publicCode: "DP-ABC234",
  bookingId: "b1",
  bookingCode: "BK-7K4Q2M",
  listingTitle: "Party tent",
  subject: "Item not as described",
  stage: "open",
  side: "renter",
  requestedCents: 5000,
  respondBy: "2026-12-01T10:00:00.000Z",
  openedBy: "u1",
  openedByName: "Maya",
  emailMasked: "m***@example.com",
  assignee: null,
  decision: null,
  decisionCents: null,
  createdAt: "2026-11-30T10:00:00.000Z",
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "staff_disputes") return { data: { items: [item] }, error: null };
    if (fn === "staff_me") return { data: { userId: "s1" }, error: null };
    if (fn === "staff_dispute_act") return { data: { ok: true }, error: null };
    return { data: {}, error: null };
  });
});

it("lists cases, opens the detail panel and assigns the case to the current staff member", async () => {
  render(<DisputesView />);
  fireEvent.click(await screen.findByText("DP-ABC234"));
  expect(await screen.findByText("Item not as described")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Assign to me" }));
  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("staff_dispute_act", {
      p_dispute: "d1",
      p_action: "assign",
      p_note: "Assigned to me",
      p_assignee: "s1",
    }),
  );
});

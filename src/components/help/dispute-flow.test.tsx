// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DisputeFlow } from "./dispute-flow";

const rpc = vi.hoisted(() => vi.fn());
const upload = vi.hoisted(() => vi.fn());

vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({
    rpc: (...args: unknown[]) => rpc(...args),
    storage: { from: () => ({ upload: (...args: unknown[]) => upload(...args) }) },
  }),
}));

beforeEach(() => {
  rpc.mockReset();
  upload.mockReset();
  rpc.mockImplementation(async (fn: string) => {
    if (fn === "customer_help") return { data: { tickets: [], disputes: [] }, error: null };
    if (fn === "open_dispute")
      return { data: { id: "d1", publicCode: "DP-ABC234", stage: "open" }, error: null };
    return { data: {}, error: null };
  });
});

it("opens a DP case for a booking and then reloads the case list", async () => {
  render(<DisputeFlow bookingId="b1" bookingCode="BK-7K4Q2M" signedIn />);
  expect(await screen.findByText("Your cases")).toBeTruthy();

  fireEvent.change(screen.getByLabelText("What is the problem?"), {
    target: { value: "Item not as described" },
  });
  fireEvent.change(screen.getByLabelText("Tell us what happened"), {
    target: { value: "The item did not match the listing." },
  });
  fireEvent.click(screen.getByRole("button", { name: "Open a case" }));

  await waitFor(() =>
    expect(rpc).toHaveBeenCalledWith("open_dispute", {
      p_booking: "b1",
      p_subject: "Item not as described",
      p_description: "The item did not match the listing.",
      p_requested_cents: null,
    }),
  );
  expect(rpc.mock.calls.filter(([fn]) => fn === "customer_help").length).toBeGreaterThan(1);
});

it("asks signed-out visitors to sign in", () => {
  render(<DisputeFlow signedIn={false} />);
  expect(screen.getByText(/Sign in to open a case/)).toBeTruthy();
  expect(rpc).not.toHaveBeenCalled();
});

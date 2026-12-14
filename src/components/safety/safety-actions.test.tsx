import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BlockButton } from "./block-button";
import { ReportButton } from "./report-button";

const mocks = vi.hoisted(() => ({ api: vi.fn(), refresh: vi.fn(), invalidate: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: mocks.invalidate }) }));
vi.mock("@/lib/api/call", () => ({ apiCall: mocks.api, errorText: () => "Could not complete the request." }));

beforeEach(() => {
  mocks.api.mockReset();
  mocks.refresh.mockReset();
  mocks.invalidate.mockReset().mockResolvedValue(undefined);
});

it("shows open bookings before blocking and submits only after confirmation", async () => {
  mocks.api.mockResolvedValueOnce({
    blockedByViewer: false,
    bookings: [{ id: "80000000-0000-4000-8000-000000000001", listingTitle: "Party tent" }],
  }).mockResolvedValueOnce({ ok: true });
  render(<BlockButton userId="00000000-0000-4000-8000-000000000001" name="Olive" />);
  fireEvent.click(screen.getByRole("button", { name: "Block" }));
  expect((await screen.findByRole("link", { name: "booking for Party tent" })).getAttribute("href"))
    .toBe("/bookings/80000000-0000-4000-8000-000000000001");
  expect(screen.getByRole("link", { name: "Support" }).getAttribute("href")).toBe("/help");
  expect(mocks.api).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Block" }));
  await waitFor(() => expect(mocks.api).toHaveBeenCalledTimes(2));
  expect(await screen.findByText("Olive is blocked.")).toBeTruthy();
});

it("sends a report and displays confirmation", async () => {
  mocks.api.mockResolvedValue({ ok: true });
  render(<ReportButton targetType="person" targetId="00000000-0000-4000-8000-000000000001" label="Report person" />);
  fireEvent.click(screen.getByRole("button", { name: "Report person" }));
  fireEvent.change(screen.getByLabelText(/Details/), { target: { value: "Repeated contact" } });
  fireEvent.click(screen.getByRole("button", { name: "Send report" }));
  await waitFor(() => expect(mocks.api).toHaveBeenCalledWith("/api/reports", expect.objectContaining({
    body: expect.objectContaining({ target_type: "person", details: "Repeated contact" }),
  })));
  expect(await screen.findByText("Report sent to Trust & Safety.")).toBeTruthy();
});

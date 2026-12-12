import { act, render, screen } from "@testing-library/react";
import { ExtensionPanel } from "./extension-panel";

const mocks = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => mocks }));
vi.mock("@/lib/time/use-viewer-time-zone", () => ({ useViewerTimeZone: () => "UTC" }));

const pending = {
  id: "80000000-0000-4000-8000-000000000002",
  newEndDate: "2099-03-13",
  expiresAt: "2099-03-12T12:00:00Z",
  totalCents: 4300,
  chargeClass: "charge",
  approvalRequired: false,
  approved: true,
  checkoutSessionId: null,
  checkoutExpiresAt: null,
};

beforeEach(() => {
  vi.useFakeTimers();
  mocks.refresh.mockReset();
  window.history.replaceState(null, "", "/bookings/booking-1?extension=confirming");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", "/");
});

it("refreshes the booking every two seconds and stops when the extension closes", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(pending))
    .mockResolvedValueOnce(Response.json(pending))
    .mockResolvedValueOnce(Response.json(null));
  vi.stubGlobal("fetch", fetchMock);
  render(<ExtensionPanel bookingId="booking-1" role="renter" />);
  await act(async () => {});

  expect(screen.getByText("Confirming payment…")).toBeVisible();
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(mocks.refresh).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(mocks.refresh).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Confirming payment…")).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it("stops polling after 30 seconds and explains that confirmation is still pending", async () => {
  const fetchMock = vi.fn().mockImplementation(async () => Response.json(pending));
  vi.stubGlobal("fetch", fetchMock);
  render(<ExtensionPanel bookingId="booking-1" role="renter" />);
  await act(async () => {});

  await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
  expect(screen.queryByText("Confirming payment…")).not.toBeInTheDocument();
  expect(screen.getByText("Payment is still being confirmed.")).toBeVisible();
  const calls = fetchMock.mock.calls.length;
  expect(calls).toBe(15);
  await act(async () => { await vi.advanceTimersByTimeAsync(10000); });
  expect(fetchMock).toHaveBeenCalledTimes(calls);
});

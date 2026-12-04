import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BalanceActions } from "./balance-actions";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shows opening payment and retries once when checkout is in progress", async () => {
  const fetchMock = vi.fn()
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "in_progress", message: "Opening payment…" }) })
    .mockResolvedValueOnce({ ok: false, json: async () => ({ error: "in_progress", message: "Opening payment…" }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<BalanceActions balanceId="balance" canOffset={false} />);
  fireEvent.click(screen.getByRole("button", { name: /pay now/i }));
  expect(await screen.findByText("Opening payment…")).toBeTruthy();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2), { timeout: 3000 });
  expect(await screen.findByText("Opening payment…")).toBeTruthy();
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

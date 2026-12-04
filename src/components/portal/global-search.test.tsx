// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { GlobalSearch } from "./global-search";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => ({}) }));
const rpc = vi.fn();
vi.mock("@/lib/supabase/rpc", () => ({ callStaffRpc: (...args: unknown[]) => rpc(...args) }));

it("debounces, lists masked results and opens the chosen record", async () => {
  rpc.mockResolvedValue({
    ok: true,
    results: [
      {
        kind: "customer",
        id: "u1",
        title: "Maya",
        subtitle: "o***@example.com",
        reference: null,
        route: "/admin/customers/u1",
        masked: true,
      },
    ],
  });
  render(<GlobalSearch />);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "Maya" } });
  await waitFor(() => expect(rpc).toHaveBeenCalledWith(expect.anything(), "staff_search", { q: "Maya" }));
  const option = await screen.findByRole("option");
  expect(option.textContent).toContain("Hidden until Reveal");
  fireEvent.click(option);
  expect(push).toHaveBeenCalledWith("/admin/customers/u1");
});

it("shows a re-authentication message when the RPC refuses AAL1", async () => {
  rpc.mockResolvedValue({ ok: false, code: "mfa_required" });
  render(<GlobalSearch />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "Maya" } });
  expect(await screen.findByRole("alert").then((el) => el.textContent)).toContain("Re-authenticate");
});

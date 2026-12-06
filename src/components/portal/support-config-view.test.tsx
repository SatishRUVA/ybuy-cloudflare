// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SupportConfigView } from "./support-config-view";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/browser", () => ({
  getSupabaseBrowserClient: () => ({ rpc: (...args: unknown[]) => rpc(...args) }),
}));

const values = {
  support_phone: null,
  support_timezone: "UTC",
  support_hours: {
    monday: { open: "09:00", close: "17:00" }, tuesday: null, wednesday: null, thursday: null,
    friday: null, saturday: null, sunday: null,
  },
  support_holidays: [],
  callback_enabled: false,
  callback_slots_per_window: 4,
  callback_window_minutes: 120,
  callback_business_days: 2,
};

beforeEach(() => {
  rpc.mockReset();
  rpc.mockImplementation(async (fn: string) => ({
    data: fn === "staff_config_rows"
      ? { items: Object.entries(values).map(([key, value]) => ({ key, value })) }
      : { ok: true },
    error: null,
  }));
});

it("edits hours and callbacks with a reason and saves only changed values", async () => {
  render(<SupportConfigView />);
  fireEvent.change(await screen.findByLabelText("monday opens"), { target: { value: "10:00" } });
  fireEvent.click(screen.getByLabelText("Enable callbacks"));
  fireEvent.change(screen.getByLabelText("Holidays (one YYYY-MM-DD date per line)"), {
    target: { value: "2027-01-01" },
  });
  fireEvent.click(screen.getByText("Save settings", { selector: "button" }));
  const dialog = within(screen.getByRole("dialog"));
  fireEvent.click(dialog.getByLabelText("Reason code"));
  fireEvent.click(screen.getByText("Correction"));
  fireEvent.change(dialog.getByLabelText("Note"), { target: { value: "Updated hours" } });
  fireEvent.click(dialog.getByText("Save settings", { selector: "button" }));
  await waitFor(() => expect(rpc).toHaveBeenCalledWith("staff_save_support_config", {
    p_changes: {
      support_hours: { ...values.support_hours, monday: { open: "10:00", close: "17:00" } },
      support_holidays: ["2027-01-01"],
      callback_enabled: true,
    },
    p_reason: "correction: Updated hours",
  }));
});

it("prevents saving an invalid schedule and shows an explicit preview error", async () => {
  render(<SupportConfigView />);
  fireEvent.change(await screen.findByLabelText("monday opens"), { target: { value: "18:00" } });
  expect(screen.getByText("Enter a valid schedule to preview availability.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Save settings" })).toBeDisabled();
});

it("reports incomplete configuration instead of substituting defaults", async () => {
  rpc.mockResolvedValue({ data: { items: [] }, error: null });
  render(<SupportConfigView />);
  expect(await screen.findByText(/Support settings are missing or invalid/)).toBeTruthy();
});

it("previews the edited schedule in the configured time zone", async () => {
  const everyDay = Object.fromEntries(
    Object.keys(values.support_hours).map((day) => [day, { open: "00:00", close: "24:00" }]),
  );
  rpc.mockResolvedValue({
    data: { items: Object.entries({ ...values, support_hours: everyDay }).map(([key, value]) => ({ key, value })) },
    error: null,
  });
  render(<SupportConfigView />);
  expect(await screen.findByText("Open now · UTC")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Holidays (one YYYY-MM-DD date per line)"), {
    target: { value: new Date().toISOString().slice(0, 10) },
  });
  expect(screen.getByText("Closed now · UTC")).toBeTruthy();
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { HelpAssistant } from "./help-assistant";

const mocks = vi.hoisted(() => ({
  pathname: "/",
  signedIn: false,
  open: false,
  phone: null as string | null,
  callback: true,
  state: {
    phoneMasked: "(•••) •••-4821" as string | null,
    current: null as null | { id: string; publicCode: string; phoneMasked: string; start: string; end: string; topic: string; bookingId: string | null; note: string | null },
    windows: [
      { start: "2026-12-08T20:00:00Z", end: "2026-12-08T22:00:00Z", full: false },
      { start: "2026-12-09T15:00:00Z", end: "2026-12-09T17:00:00Z", full: true },
    ],
  },
  api: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => mocks.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
vi.mock("@/lib/queries/use-viewer", () => ({
  useViewer: () => ({ data: { status: mocks.signedIn ? "signed-in" : "signed-out" } }),
}));
vi.mock("@/lib/queries/use-app-config", () => ({
  useAppConfig: () => ({
    data: { support: {
      phone: mocks.phone, callbackEnabled: mocks.callback,
      schedule: { timezone: "America/Chicago", hours: { monday: { open: "09:00", close: "17:00" } }, holidays: [] },
    } },
  }),
}));
vi.mock("@/lib/help/support-hours", () => ({
  isSupportOpen: () => mocks.open,
  nextOpening: () => new Date("2026-12-07T15:00:00Z"),
}));
vi.mock("@/lib/api/call", () => ({
  apiCall: (...args: unknown[]) => mocks.api(...args),
  errorText: () => "Could not complete the request.",
}));
vi.mock("@/lib/supabase/browser", () => ({ getSupabaseBrowserClient: () => null }));

beforeEach(() => {
  mocks.pathname = "/";
  mocks.signedIn = false;
  mocks.open = false;
  mocks.phone = null;
  mocks.callback = true;
  mocks.state.phoneMasked = "(•••) •••-4821";
  mocks.state.current = null;
  mocks.api.mockReset();
  mocks.api.mockImplementation(async (_url: string, init?: { method?: string; body?: { start: string; topic: string } }) => {
    if (init?.method === "DELETE") mocks.state.current = null;
    else if (init?.body) mocks.state.current = {
      id: "00000000-0000-4000-8000-000000000001", publicCode: "SP-234567",
      phoneMasked: "(•••) •••-4821", start: init.body.start, end: "2026-12-08T22:00:00Z", topic: init.body.topic,
      bookingId: null, note: null,
    };
    return mocks.state;
  });
  window.history.replaceState({}, "", "/");
});

function openContact() {
  fireEvent.click(screen.getByRole("button", { name: "Help" }));
  fireEvent.click(screen.getByRole("button", { name: "How do I rent something?" }));
  fireEvent.click(screen.getByRole("button", { name: "No" }));
}

it.each([
  ["/", ["How do I rent something?", "What is the security hold?", "How do I sign in?"]],
  ["/bookings/00000000-0000-4000-8000-000000000001", ["Can I change my booking dates?", "Can I cancel?", "Something went wrong with a booking.", "When will I get a refund?"]],
  ["/owner/listings/new", ["How do I add listing photos?", "How do I set my price?", "When do I get paid?"]],
  ["/owner/listings/example/edit", ["How do I add listing photos?", "How do I set my price?", "When do I get paid?"]],
])("offers the correct topics on %s", (path, topics) => {
  mocks.pathname = path;
  render(<HelpAssistant />);
  fireEvent.click(screen.getByRole("button", { name: "Help" }));
  for (const topic of topics) expect(screen.getByRole("button", { name: topic })).toBeTruthy();
});

it("closes after a solved answer and supports Escape", () => {
  render(<HelpAssistant />);
  fireEvent.click(screen.getByRole("button", { name: "Help" }));
  const dialog = screen.getByRole("dialog", { name: "Help" });
  fireEvent.click(within(dialog).getByRole("button", { name: "How do I rent something?" }));
  expect(within(dialog).getByRole("link", { name: "Read more" }).getAttribute("href")).toBe("/help#renting");
  fireEvent.click(within(dialog).getByRole("button", { name: "Yes" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Help" }));
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("offers a phone call in hours, and hides it when the support number is null", () => {
  mocks.open = true;
  mocks.phone = "+14025551234";
  const rendered = render(<HelpAssistant />);
  openContact();
  expect(screen.getByRole("link", { name: "+14025551234" }).getAttribute("href")).toBe("tel:+14025551234");
  expect(screen.queryByRole("button", { name: "Request a call back" })).toBeNull();
  rendered.unmount();
  mocks.phone = null;
  render(<HelpAssistant />);
  openContact();
  expect(screen.queryByText("Call us:")).toBeNull();
  expect(screen.getByRole("link", { name: "Sign in to request a call back" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "Send a message" })).toBeTruthy();
});

it("requests and cancels an available callback after hours", async () => {
  mocks.signedIn = true;
  render(<HelpAssistant />);
  openContact();
  fireEvent.click(screen.getByRole("button", { name: "Request a call back" }));
  expect(await screen.findByText(/We'll call \(•••\) •••-4821/)).toBeTruthy();
  const radios = screen.getAllByRole("radio");
  expect(radios[1]).toBeDisabled();
  fireEvent.click(radios[0]!);
  fireEvent.click(screen.getByRole("button", { name: "Request callback" }));
  expect(await screen.findByText(/Reference: SP-234567/)).toBeTruthy();
  expect(mocks.api).toHaveBeenCalledWith("/api/support/callback", expect.objectContaining({
    body: expect.not.objectContaining({ phone: expect.anything() }),
  }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel callback" }));
  await waitFor(() => expect(mocks.api).toHaveBeenCalledWith("/api/support/callback", expect.objectContaining({ method: "DELETE" })));
});

it("directs a user without a phone to profile and reopens the callback step on return", async () => {
  mocks.signedIn = true;
  mocks.state.phoneMasked = null;
  window.history.replaceState({}, "", "/?help=callback");
  render(<HelpAssistant />);
  expect(await screen.findByText("Add and verify your phone to request a call back")).toBeTruthy();
  const href = screen.getByRole("link", { name: "Add phone number" }).getAttribute("href") ?? "";
  expect(href).toContain("/account?section=verification&next=");
  expect(decodeURIComponent(href)).toContain("help=callback");
});

it("does not offer callbacks when they are disabled", () => {
  mocks.callback = false;
  render(<HelpAssistant />);
  openContact();
  expect(screen.queryByText(/request a call back/i)).toBeNull();
  expect(screen.getByRole("link", { name: "Send a message" })).toBeTruthy();
});

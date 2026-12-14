// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { Toaster } from "./toaster";

const mocks = vi.hoisted(() => ({
  dismiss: vi.fn(),
  toasts: [] as Array<{
    id: string;
    type: string;
    title: string;
    duration: number;
    delete: boolean;
  }>,
}));

vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("sonner", () => ({
  Toaster: () => null,
  toast: { dismiss: mocks.dismiss },
  useSonner: () => ({ toasts: mocks.toasts }),
}));
vi.mock("@/lib/ui/motion", () => ({
  snappy: { type: "spring", stiffness: 420, damping: 34 },
  useReducedMotionPreference: () => true,
}));

afterEach(() => {
  vi.useRealTimers();
  mocks.dismiss.mockReset();
  mocks.toasts = [];
});

it("shows only three notifications and pauses the four-second dismissal while hovered", () => {
  vi.useFakeTimers();
  mocks.toasts = Array.from({ length: 4 }, (_, index) => ({
    id: `toast-${index}`,
    type: "success",
    title: `Saved ${index}`,
    duration: 4_000,
    delete: false,
  }));
  render(<Toaster />);

  const notifications = screen.getAllByRole("status");
  expect(notifications).toHaveLength(3);
  expect(screen.queryByText("Saved 3")).toBeNull();

  act(() => vi.advanceTimersByTime(1_500));
  fireEvent.mouseEnter(notifications[0]!);
  act(() => vi.advanceTimersByTime(5_000));
  expect(mocks.dismiss).not.toHaveBeenCalledWith("toast-0");

  fireEvent.mouseLeave(notifications[0]!);
  act(() => vi.advanceTimersByTime(2_499));
  expect(mocks.dismiss).not.toHaveBeenCalledWith("toast-0");
  act(() => vi.advanceTimersByTime(1));
  expect(mocks.dismiss).toHaveBeenCalledWith("toast-0");
});

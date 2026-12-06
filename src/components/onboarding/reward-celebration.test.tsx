import { act, render, screen } from "@testing-library/react";
import { RewardCelebration } from "./reward-celebration";

const grant = { id: "00000000-0000-4000-8000-000000000099", points: 500, creditCents: 500 };
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

it("counts the ledger points over 800 ms and removes confetti before 1.5 seconds", () => {
  render(<RewardCelebration grant={grant} onContinue={vi.fn()} />);
  expect(screen.getByText("+0")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Continue" })).toHaveFocus();
  act(() => { vi.advanceTimersByTime(400); });
  const midway = Number(document.querySelector(".tabular-nums")?.textContent);
  expect(midway).toBeGreaterThan(0);
  expect(midway).toBeLessThan(500);
  act(() => { vi.advanceTimersByTime(416); });
  expect(screen.getByText("+500")).toBeInTheDocument();
  expect(document.querySelector("[data-reward-confetti]")).not.toBeNull();
  act(() => { vi.advanceTimersByTime(584); });
  expect(document.querySelector("[data-reward-confetti]")).toBeNull();
  expect(screen.getByRole("status")).toHaveTextContent("500 points added. 5 dollars rental credit.");
});

it("uses final ledger values without count-up or confetti for reduced motion", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const frames = vi.spyOn(window, "requestAnimationFrame");
  render(<RewardCelebration grant={{ ...grant, points: 725, creditCents: 1450 }} onContinue={vi.fn()} />);
  expect(screen.getByText("+725")).toBeInTheDocument();
  expect(screen.getByText("$14.50 rental credit, ready on your next booking")).toBeInTheDocument();
  expect(document.querySelector("[data-reward-confetti]")).toBeNull();
  expect(frames).not.toHaveBeenCalled();
  expect(screen.getByRole("status")).toHaveTextContent("725 points added. 14.5 dollars rental credit.");
});

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { StepPricing } from "./step-pricing";
import type { StepProps } from "./step-shell";

vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const props = (dailyRateCents: number | null) =>
  ({
    data: { pricing: dailyRateCents == null ? null : { dailyRateCents, quantity: 1 }, itemValueCents: 10_000, locks: { minQuantity: 1 } },
    config: {
      pricing: {
        suggestedRateBps: 400,
        suggestedRateMinCents: 500,
        maxDiscountBps: 5000,
        weeklyMinDays: 7,
        monthlyMinDays: 30,
        maxRentalDays: 30,
      },
    },
    error: null,
    saving: false,
    save: vi.fn(),
    back: vi.fn(),
    preview: vi.fn(),
  }) as unknown as StepProps;

describe("StepPricing", () => {
  it("leaves the price empty and offers the config-driven suggestion", async () => {
    render(<StepPricing {...props(null)} />);
    const field = screen.getByLabelText("Daily price");
    expect(field).toHaveValue("");
    await userEvent.click(screen.getByRole("button", { name: /Similar items rent for about \$5 · Use it/ }));
    expect(field).toHaveValue("5.00");
  });

  it("keeps a price the owner already saved", () => {
    render(<StepPricing {...props(1600)} />);
    expect(screen.getByLabelText("Daily price")).toHaveValue("16.00");
  });

  it("steps discounts by 1% and lets the owner type any whole number up to the max", async () => {
    render(<StepPricing {...props(1600)} />);
    const weekly = screen.getByRole("textbox", { name: "Weekly discount, percent" });
    await userEvent.click(screen.getByRole("button", { name: "Raise Weekly discount, percent" }));
    expect(weekly).toHaveValue("1");
    await userEvent.clear(weekly);
    await userEvent.type(weekly, "73");
    expect(weekly).toHaveValue("50");
  });
});

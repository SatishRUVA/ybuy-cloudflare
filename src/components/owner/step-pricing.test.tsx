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
    const field = screen.getByLabelText("Price per day");
    expect(field).toHaveValue("");
    expect(screen.getByText(/usually rent for about/)).toHaveTextContent("$5/day");
    await userEvent.click(screen.getByRole("button", { name: "Use $5" }));
    expect(field).toHaveValue("5.00");
  });

  it("keeps a price the owner already saved", () => {
    render(<StepPricing {...props(1600)} />);
    expect(screen.getByLabelText("Price per day")).toHaveValue("16.00");
  });
});

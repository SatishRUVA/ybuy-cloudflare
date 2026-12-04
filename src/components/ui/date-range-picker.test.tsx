import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { DateRangePicker } from "./date-range-picker";

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: query.includes("min-width: 768px"),
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

describe("two-month date range picker", () => {
  it("shows two months, keeps today selectable and disables past days", async () => {
    const user = userEvent.setup();
    render(<DateRangePicker start="" end="" onChange={vi.fn()} today="2026-11-30" />);

    await user.click(screen.getByTestId("date-range-value"));

    expect(screen.getByTestId("date-range-panel")).toBeInTheDocument();
    expect(screen.getByText("November 2026")).toBeInTheDocument();
    expect(screen.getByText("December 2026")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Previous month" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Sunday, November 29, 2026/ })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    const today = screen.getByRole("button", { name: /Monday, November 30, 2026/ });
    expect(today).not.toHaveAttribute("aria-disabled");
    await user.click(today);
    expect(screen.getByText("Now choose your return date.")).toBeInTheDocument();
  });

  it("highlights the whole range, shows dates and duration, and moves both months", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<DateRangePicker start="" end="" onChange={onChange} today="2026-11-30" />);

    await user.click(screen.getByTestId("date-range-value"));
    await user.click(screen.getByRole("button", { name: /Monday, November 30, 2026/ }));
    await user.click(screen.getByRole("button", { name: /Thursday, December 3, 2026/ }));

    expect(onChange).toHaveBeenCalledWith("2026-11-30", "2026-12-03");
    expect(screen.getByTestId("date-range-summary")).toHaveTextContent("Mon, Nov 30 - Thu, Dec 3");
    expect(screen.getByTestId("date-range-summary")).toHaveTextContent("3 days");
    expect(screen.getByRole("button", { name: /Monday, November 30, 2026/ })).toHaveAttribute(
      "data-kind",
      "start",
    );
    expect(screen.getByRole("button", { name: /Tuesday, December 1, 2026/ })).toHaveAttribute(
      "data-kind",
      "middle",
    );
    expect(screen.getByRole("button", { name: /Thursday, December 3, 2026/ })).toHaveAttribute(
      "data-kind",
      "end",
    );

    await user.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("December 2026")).toBeInTheDocument();
    expect(screen.getByText("January 2027")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Previous month" }));
    expect(screen.getByText("November 2026")).toBeInTheDocument();
  });
});

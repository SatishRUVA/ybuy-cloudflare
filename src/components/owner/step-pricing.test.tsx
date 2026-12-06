// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ListingPreview } from "./listing-preview";
import { PublishSummary } from "./publish-summary";
import { StepPricing } from "./step-pricing";
import type { StepProps } from "./step-shell";

vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

const props = (dailyRateCents: number | null, overrides: Record<string, unknown> = {}) =>
  ({
    data: {
      pricing: dailyRateCents == null ? null : { dailyRateCents, quantity: 1 },
      itemValueCents: 10_000,
      locks: { minQuantity: 1 },
      status: "draft",
      bookingMode: "instant",
      updatedAt: "2027-01-01T00:00:00Z",
      ...overrides,
    },
    config: {
      pricing: {
        suggestedRateBps: 400,
        suggestedRateMinCents: 500,
        maxDiscountBps: 5000,
        weeklyMinDays: 7,
        monthlyMinDays: 30,
        maxRentalDays: 30,
        bookingRequestHours: 12,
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
    expect(field).not.toHaveAttribute("placeholder");
    await userEvent.click(screen.getByRole("button", { name: /Similar items rent for about \$5 · Use it/ }));
    expect(field).toHaveValue("5.00");
  });

  it("shows discounted totals without strike-through prices", () => {
    render(<StepPricing {...props(1600)} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(document.querySelectorAll("s")).toHaveLength(0);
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

  it("defaults to instant book, describes the configured reply window and saves the selected mode", async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(<StepPricing {...props(1600, { pricing: { dailyRateCents: 1600, quantity: 1 } })} save={save} />);
    const instant = screen.getByRole("radio", { name: /Instant book/ });
    const request = screen.getByRole("radio", { name: /Approve each request/ });
    expect(instant).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText(/accept or decline within 12 hours/)).toBeInTheDocument();

    instant.focus();
    fireEvent.keyDown(instant, { key: "ArrowRight" });
    await waitFor(() => expect(request).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByText(/Requests you don.t answer in 12 hours expire/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(save).toHaveBeenCalledWith("pricing", expect.objectContaining({ bookingMode: "request" }));
  });

  it("saves a live listing's booking mode immediately", async () => {
    const saveBookingMode = vi.fn().mockResolvedValue(true);
    render(
      <StepPricing
        {...props(1600, { pricing: { dailyRateCents: 1600, quantity: 1 }, status: "published" })}
        saveBookingMode={saveBookingMode}
      />,
    );
    await userEvent.click(screen.getByRole("radio", { name: /Approve each request/ }));
    await waitFor(() => expect(saveBookingMode).toHaveBeenCalledWith("request"));
  });

  it("shows request-mode preview text and the Review row links back to Price", async () => {
    const preview = {
      coverUrl: null,
      title: "Folding table",
      categoryName: "Furniture",
      area: "Dundee",
      dailyRateCents: 1600,
      weeklyBps: 0,
      monthlyBps: 0,
      bookingMode: "request" as const,
      windowDays: 30,
      opensOn: null,
      delivery: false,
    };
    const user = userEvent.setup();
    const onEdit = vi.fn();
    const { rerender } = render(
      <ListingPreview state={preview} weeklyMinDays={7} monthlyMinDays={30} />,
    );
    expect(screen.getAllByText("Request to book")).toHaveLength(2);
    expect(screen.queryByText("Book now")).not.toBeInTheDocument();

    rerender(
      <PublishSummary
        data={{
          title: "Folding table",
          photos: [],
          categoryId: null,
          pricing: { dailyRateCents: 1600, quantity: 1, weeklyDiscountBps: 0, monthlyDiscountBps: 0 },
          bookingMode: "request",
          blocked: [],
          window: null,
          status: "draft",
        } as never}
        config={{ categories: [], payouts: { detailsSubmitted: true, payoutsEnabled: true } } as never}
        onEdit={onEdit}
      />,
    );
    expect(screen.getByText("Approve each request")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: /Edit\s*Booking/ }));
    expect(onEdit).toHaveBeenCalledWith("pricing");
  });
});

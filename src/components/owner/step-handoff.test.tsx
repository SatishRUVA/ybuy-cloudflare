// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import type { AddressAutocomplete } from "@/components/ui/address-autocomplete";
import type { StepProps } from "./step-shell";
import { StepHandoff } from "./step-handoff";

vi.stubGlobal("ResizeObserver", class {
  observe() {}
  unobserve() {}
  disconnect() {}
});

vi.mock("@/components/ui/address-autocomplete", () => ({
  AddressAutocomplete: ({ onSelect, onValueChange, kind, ...props }: ComponentProps<typeof AddressAutocomplete>) => (
    <div>
      <input {...props} onChange={(event) => onValueChange(event.target.value)} />
      {kind === "address" ? (
        <button type="button" onClick={() => onSelect({
          placeId: "place-1", street: "123 Main St", city: "Omaha", state: "NE",
          zip: "68132", neighborhood: "", withinDeliveryArea: null,
        })}>Select address</button>
      ) : null}
    </div>
  ),
}));

const props = () => ({
  data: {
    handoff: null, pickupHours: [], window: null, turnaroundDays: 0,
    timezone: "America/Chicago", updatedAt: "t0",
    locks: { deliveryLocked: false, installationLocked: false },
  },
  config: { handoff: {
    presets: [{ id: "am", label: "Mornings", open: "08:00", close: "12:00" }],
    pickupSlotMinutes: 60, deliverySlotMinutes: 120, defaultSlotCapacity: 1,
    maxSlotCapacity: 3, maxTurnaroundDays: 2, maxDeliveryFeeCents: 5000,
    defaultRadiusMiles: 10, maxRadiusMiles: 25, maxInstallationFeeCents: 5000,
  } },
  error: null, saving: false, save: vi.fn(), back: vi.fn(), preview: vi.fn(),
}) as unknown as StepProps;

describe("StepHandoff address", () => {
  it("does not display generated pickup or delivery windows", () => {
    render(<StepHandoff {...props()} />);
    expect(screen.queryByRole("list", { name: "Pickup windows" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("switch", { name: "Delivery" }));
    expect(screen.queryByRole("list", { name: "Delivery windows" })).not.toBeInTheDocument();
    expect(screen.getByText("Mornings")).toBeInTheDocument();
  });

  it("fills read-only public fields from the selected address without showing ZIP or edit controls", () => {
    const p = props();
    render(<StepHandoff {...p} />);
    expect(screen.queryByLabelText("City")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("ZIP code")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Select address" }));
    expect(screen.getByLabelText("Neighborhood")).toHaveValue("Omaha");
    expect(screen.getByLabelText("Neighborhood")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Pickup area")).toHaveValue("Near Omaha");
    expect(screen.getByLabelText("Pickup area")).toHaveAttribute("readonly");
    expect(screen.queryByRole("button", { name: "Edit neighborhood" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Edit pickup area" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(p.save).toHaveBeenCalledWith("handoff", expect.objectContaining({
      street: "123 Main St", city: "Omaha", state: "NE", zip: "68132",
      area: "Omaha", pickupArea: "Near Omaha",
    }));
  });

  it("requires a selected Google address and does not offer manual ZIP entry", () => {
    const p = props();
    render(<StepHandoff {...p} />);
    fireEvent.change(screen.getByLabelText("Street address"), { target: { value: "456 Oak St" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByLabelText("ZIP code")).not.toBeInTheDocument();
    expect(screen.getByText("Choose your pickup address", { selector: "p" })).toBeInTheDocument();
    expect(p.save).not.toHaveBeenCalled();
  });
});

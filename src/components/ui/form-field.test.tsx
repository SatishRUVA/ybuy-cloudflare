import { render, screen } from "@testing-library/react";
import { FormField } from "./form-field";
import { Input } from "./input";

describe("FormField", () => {
  it("labels the control and links hint + error", () => {
    render(
      <FormField label="Your bid per day" hint="Minimum +$1.00/day" error="Bid is too low" required>
        {(p) => <Input {...p} />}
      </FormField>,
    );
    const input = screen.getByLabelText("Your bid per day");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-required", "true");
    expect(input).toHaveAccessibleDescription("Minimum +$1.00/day Error: Bid is too low");
  });

  it("marks warning state without making the field invalid", () => {
    render(
      <FormField label="Pickup window" warning="Only 1 slot left">
        {(p) => <Input {...p} />}
      </FormField>,
    );
    const input = screen.getByLabelText("Pickup window");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAttribute("data-status", "warning");
  });
});

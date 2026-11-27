import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RadioCard, RadioCardGroup } from "./radio-card";

describe("RadioCard", () => {
  // Arrow-key roving focus is covered in e2e (jsdom doesn't emulate Radix's keyboard focus path).
  it("selects on click, exposes radios and keeps unavailable options disabled", async () => {
    const user = userEvent.setup();
    render(
      <RadioCardGroup aria-label="Delivery type" defaultValue="drop">
        <RadioCard value="drop" title="Drop-off only" />
        <RadioCard value="return" title="Return pickup only" disabled unavailableLabel="Full" />
        <RadioCard value="both" title="Both ways" />
      </RadioCardGroup>,
    );
    const drop = screen.getByRole("radio", { name: /Drop-off only/ });
    expect(drop).toBeChecked();
    expect(screen.getByRole("radio", { name: /Return pickup only/ })).toBeDisabled();
    expect(screen.getByText("Full")).toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: /Both ways/ }));
    expect(screen.getByRole("radio", { name: /Both ways/ })).toBeChecked();
  });
});

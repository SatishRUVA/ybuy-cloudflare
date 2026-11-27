import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { SwitchField } from "./switch";

function Controlled() {
  const [on, setOn] = useState(false);
  return (
    <SwitchField
      label="Outbid alerts"
      description="Email when outbid"
      checked={on}
      onCheckedChange={setOn}
    />
  );
}

describe("SwitchField", () => {
  it("exposes role=switch with an accessible name and description", () => {
    render(<Controlled />);
    const toggle = screen.getByRole("switch", { name: "Outbid alerts" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle).toHaveAccessibleDescription("Email when outbid");
  });

  it("toggles with the keyboard and by clicking the label", async () => {
    const user = userEvent.setup();
    render(<Controlled />);
    const toggle = screen.getByRole("switch", { name: "Outbid alerts" });
    toggle.focus();
    await user.keyboard(" ");
    expect(toggle).toHaveAttribute("aria-checked", "true");
    await user.click(screen.getByText("Outbid alerts"));
    expect(toggle).toHaveAttribute("aria-checked", "false");
  });
});

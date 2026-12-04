// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { DetailPanel } from "./detail-panel";
import { ReasonCodeDialog } from "./reason-code-dialog";

describe("portal dialogs", () => {
  it("closes the detail panel with Escape and the backdrop", () => {
    const close = vi.fn();
    const { rerender } = render(<DetailPanel open={false} title="Booking" onClose={close}>Body</DetailPanel>);
    expect(screen.queryByRole("dialog")).toBeNull();

    rerender(<DetailPanel open title="Booking" onClose={close}>Body</DetailPanel>);
    expect(screen.getByRole("dialog").getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(close).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("dialog").querySelector("header button")!);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it("requires a reason code and a note before confirming", () => {
    const confirm = vi.fn();
    render(
      <ReasonCodeDialog
        open
        title="Cancel booking"
        options={[{ value: "request", label: "Customer request" }]}
        onCancel={vi.fn()}
        onConfirm={confirm}
      />,
    );
    expect(screen.getByRole("button", { name: "Confirm" }).hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("combobox", { name: "Reason code" }));
    fireEvent.click(screen.getByRole("option", { name: "Customer request" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "Asked by renter" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(confirm).toHaveBeenCalledWith({ code: "request", note: "Asked by renter" });
  });
});

// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { TurnstileCheck } from "./turnstile-check";

vi.mock("@/lib/env", () => ({ publicEnv: { NEXT_PUBLIC_TURNSTILE_SITE_KEY: "test-site-key" } }));
vi.mock("@marsidev/react-turnstile", () => ({
  Turnstile: ({ onSuccess, onExpire, onError }: {
    onSuccess: (token: string) => void;
    onExpire: () => void;
    onError: () => void;
  }) => (
    <div>
      <button onClick={() => onSuccess("token")}>Success</button>
      <button onClick={onExpire}>Expire</button>
      <button onClick={onError}>Fail</button>
    </div>
  ),
}));

it("clears expired or failed tokens and reports failures", () => {
  const onToken = vi.fn();
  render(<TurnstileCheck onToken={onToken} />);
  fireEvent.click(screen.getByText("Success"));
  expect(onToken).toHaveBeenLastCalledWith("token");
  fireEvent.click(screen.getByText("Expire"));
  expect(onToken).toHaveBeenLastCalledWith(null);
  fireEvent.click(screen.getByText("Fail"));
  expect(screen.getByRole("alert").textContent).toContain("Security check failed");
  fireEvent.click(screen.getByText("Success"));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onToken).toHaveBeenLastCalledWith("token");
});

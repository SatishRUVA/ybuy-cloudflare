// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { AddressAutocomplete } from "./address-autocomplete";
import { loadDetails, loadSuggestions } from "@/lib/places/client";
import type { PlaceDetails } from "@/lib/places/types";

vi.mock("@/lib/queries/use-app-config", () => ({
  useAppConfig: () => ({ data: { places: { minChars: 3, debounceMs: 10 } } }),
}));
vi.mock("@/lib/places/client", () => ({
  loadDetails: vi.fn(),
  loadSuggestions: vi.fn(),
}));

it("searches on the first edit after a selection and ignores stale details", async () => {
  let finishDetails!: (value: PlaceDetails) => void;
  vi.mocked(loadDetails).mockReturnValue(new Promise((resolve) => { finishDetails = resolve; }));
  vi.mocked(loadSuggestions).mockResolvedValue({
    ok: true, suggestions: [{ placeId: "place-1", main: "123 Main St", secondary: "Omaha" }],
  });
  const onSelect = vi.fn();
  function Example() {
    const [value, setValue] = useState("");
    return <AddressAutocomplete aria-label="Address" kind="address" value={value} onValueChange={setValue} onSelect={onSelect} />;
  }
  render(<Example />);
  const input = screen.getByRole("combobox", { name: "Address" });
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: "123 Main" } });
  const option = await screen.findByRole("option");
  fireEvent.pointerDown(option);
  fireEvent.change(input, { target: { value: "456 Oak" } });
  await waitFor(() => expect(loadSuggestions).toHaveBeenLastCalledWith(
    expect.objectContaining({ input: "456 Oak" }), expect.any(AbortSignal),
  ));
  await act(async () => {
    finishDetails({
      placeId: "place-1", street: "123 Main St", city: "Omaha", state: "NE",
      zip: "68132", neighborhood: "", withinDeliveryArea: null,
    });
  });
  expect(onSelect).not.toHaveBeenCalled();
});

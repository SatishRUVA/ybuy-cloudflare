import { act } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { ListingReport } from "./listing-report";
import { ProfileActions } from "./profile-actions";

const mocks = vi.hoisted(() => ({
  viewer: {
    isLoading: true,
    isError: false,
    data: undefined as { status: "signed-out" } | undefined,
  },
}));

vi.mock("@/lib/queries/use-viewer", () => ({ useViewer: () => mocks.viewer }));

beforeEach(() => {
  mocks.viewer = { isLoading: true, isError: false, data: undefined };
});

it.each([
  {
    name: "listing report",
    render: () => <ListingReport listingId="listing-1" ownerId="owner-1" />,
    loading: "",
    label: "Sign in to report",
  },
  {
    name: "profile actions",
    render: () => <ProfileActions userId="owner-1" name="Owner" />,
    loading: "Loading actions...",
    label: "Sign in to report or block",
  },
])("hydrates $name when the viewer resolves before hydration", async ({ render, loading, label }) => {
  const container = document.createElement("div");
  container.innerHTML = renderToString(render());
  expect(container.textContent).toBe(loading);
  mocks.viewer = { isLoading: false, isError: false, data: { status: "signed-out" } };
  expect(renderToString(render())).not.toContain(label);

  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot>;
  try {
    await act(async () => {
      root = hydrateRoot(container, render(), { onRecoverableError });
    });
    expect(container.querySelector("a")?.textContent).toBe(label);
    expect(onRecoverableError).not.toHaveBeenCalled();
  } finally {
    await act(async () => root?.unmount());
  }
});

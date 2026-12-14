import { render, screen } from "@testing-library/react";
import { PageTransition } from "./page-transition";

const route = vi.hoisted(() => ({ pathname: "/search" }));
vi.mock("next/navigation", () => ({ usePathname: () => route.pathname }));
vi.mock("@/lib/ui/motion", () => ({
  soft: { type: "spring", stiffness: 220, damping: 24 },
  useReducedMotionPreference: () => false,
}));

it("renders only the incoming page during a route change", () => {
  const { rerender } = render(<PageTransition><div>Search page</div></PageTransition>);
  route.pathname = "/sign-in";
  rerender(<PageTransition><form aria-label="Sign in"><input aria-label="Email" /></form></PageTransition>);
  expect(screen.queryByText("Search page")).toBeNull();
  expect(screen.getAllByRole("form", { name: "Sign in" })).toHaveLength(1);
});

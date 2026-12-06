import { render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const viewer = vi.hoisted(() => ({ tz: "America/Los_Angeles" as string | null }));
vi.mock("@/lib/time/use-viewer-time-zone", () => ({ useViewerTimeZone: () => viewer.tz }));

import { AdminTime, LocalTime } from "./local-time";

describe("LocalTime / AdminTime", () => {
  it("shows the viewer's zone, and the listing zone with its abbreviation when given", () => {
    render(
      <>
        <LocalTime iso="2027-07-10T01:00:00Z" variant="time" />
        <LocalTime iso="2027-07-09T14:00:00Z" end="2027-07-09T15:00:00Z" variant="range" tz="America/Chicago" showZone="auto" />
      </>,
    );
    expect(screen.getByText("6pm")).toBeInTheDocument();
    expect(screen.getByText("Fri, Jul 9 · 9am–10am CT")).toBeInTheDocument();
  });

  it("admin time is local with the exact UTC in the tooltip", () => {
    render(<AdminTime iso="2027-01-05T03:04:05Z" />);
    const el = screen.getByText("Jan 4, 2027, 7:04pm PT");
    expect(el).toHaveAttribute("title", "2027-01-05 03:04:05 UTC");
    expect(el).toHaveAttribute("dateTime", "2027-01-05T03:04:05Z");
  });

  it("the server render shows labelled UTC, never the server's zone", () => {
    viewer.tz = null;
    expect(renderToString(<LocalTime iso="2027-07-10T01:00:00Z" />)).toContain("Jul 10, 1am UTC");
    viewer.tz = "America/Los_Angeles";
  });
});

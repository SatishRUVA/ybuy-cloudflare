import { hasRole, roleLabel } from "./roles";
import { slaFor } from "./sla";

const now = Date.parse("2027-01-11T16:00:00Z");
const at = (mins: number) => new Date(now + mins * 60000).toISOString();

it("labels first reply and resolve timers", () => {
  const base = { status: "open", priority: "normal", firstReplyAt: null, respondBy: at(90), resolveBy: at(600) };
  expect(slaFor(base, now, true)).toEqual({ label: "First reply in 1h 30m", tone: "warning" });
  expect(slaFor({ ...base, respondBy: at(-5) }, now, true)).toEqual({ label: "First reply overdue", tone: "error" });
  expect(slaFor({ ...base, firstReplyAt: at(-10) }, now, true)).toEqual({ label: "Resolve in 10h", tone: "neutral" });
  expect(slaFor(base, now, false).label).toBe("First reply · paused, support closed");
  expect(slaFor({ ...base, priority: "urgent" }, now, false).label).toBe("First reply in 1h 30m");
  expect(slaFor({ ...base, status: "waiting" }, now, true).label).toBe("Waiting on customer");
  expect(slaFor({ ...base, status: "resolved" }, now, true).tone).toBe("success");
});

it("maps stored roles to the three staff roles", () => {
  expect(roleLabel("agent")).toBe("Support agent");
  expect(roleLabel("admin")).toBe("Support supervisor");
  expect(roleLabel("super_admin")).toBe("Admin");
  expect(hasRole("agent", "supervisor")).toBe(false);
  expect(hasRole("admin", "supervisor")).toBe(true);
  expect(hasRole("admin", "admin")).toBe(false);
  expect(hasRole("super_admin", "admin")).toBe(true);
  expect(hasRole(null)).toBe(false);
});

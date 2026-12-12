import { ReportSchema } from "./schema";

it("accepts valid targets and rejects malformed targets, reasons and oversized details", () => {
  const person = { target_type: "person", target_id: "00000000-0000-4000-8000-000000000001", reason: "harassment" };
  expect(ReportSchema.safeParse(person).success).toBe(true);
  expect(ReportSchema.safeParse({ ...person, target_id: "not-an-id" }).success).toBe(false);
  expect(ReportSchema.safeParse({ ...person, reason: "unknown" }).success).toBe(false);
  expect(ReportSchema.safeParse({ ...person, details: "x".repeat(1001) }).success).toBe(false);
  expect(ReportSchema.safeParse({ ...person, target_type: "message", target_id: "42" }).success).toBe(true);
});

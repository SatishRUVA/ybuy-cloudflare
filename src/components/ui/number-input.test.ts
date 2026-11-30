import { describe, expect, it } from "vitest";
import { cleanNumber } from "./number-input";

describe("cleanNumber", () => {
  it("keeps digits only for integers", () => {
    expect(cleanNumber("12a-3.5e", "integer")).toBe("1235");
    expect(cleanNumber("", "integer")).toBe("");
  });
  it("keeps one dot and two decimals for money", () => {
    expect(cleanNumber("$1,2a.3.45", "money")).toBe("12.34");
    expect(cleanNumber("abc", "money")).toBe("");
    expect(cleanNumber("7.", "money")).toBe("7.");
  });
});

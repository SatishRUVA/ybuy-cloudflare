import { describe, expect, it } from "vitest";
import { devSwitcherEnabled, isLocalSiteUrl, isTestEmail } from "./switcher-guard";

const ok = { NODE_ENV: "development", ENABLE_DEV_SWITCHER: "1", NEXT_PUBLIC_SITE_URL: "http://localhost:3000" };

describe("dev switcher guard", () => {
  it("is on only when all three conditions hold", () => {
    expect(devSwitcherEnabled(ok)).toBe(true);
    expect(devSwitcherEnabled({ ...ok, NODE_ENV: "production" })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, NODE_ENV: "test" })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, ENABLE_DEV_SWITCHER: "0" })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, ENABLE_DEV_SWITCHER: undefined })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, NEXT_PUBLIC_SITE_URL: "https://ybuy.app" })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, NEXT_PUBLIC_SITE_URL: "https://localhost.evil.com" })).toBe(false);
    expect(devSwitcherEnabled({ ...ok, NEXT_PUBLIC_SITE_URL: undefined })).toBe(false);
  });
  it("accepts localhost forms only", () => {
    expect(isLocalSiteUrl("http://127.0.0.1:3000")).toBe(true);
    expect(isLocalSiteUrl("not a url")).toBe(false);
  });
  it("only allows @ybuy.test emails", () => {
    expect(isTestEmail("maya@ybuy.test")).toBe(true);
    expect(isTestEmail("maya@ybuy.test.evil.com")).toBe(false);
    expect(isTestEmail("maya@gmail.com")).toBe(false);
    expect(isTestEmail(undefined)).toBe(false);
  });
});

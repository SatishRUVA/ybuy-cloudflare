import { afterEach, describe, expect, it, vi } from "vitest";
import robots from "./robots";
import sitemap from "./sitemap";

afterEach(() => vi.unstubAllEnvs());

describe("search indexing", () => {
  it("disallows indexing and the sitemap by default", () => {
    vi.stubEnv("ALLOW_INDEXING", "");
    expect(robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
    expect(() => sitemap()).toThrow();
  });

  it("publishes public URLs only when explicitly enabled", () => {
    vi.stubEnv("ALLOW_INDEXING", "1");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.com");
    expect(robots()).toEqual({
      rules: { userAgent: "*", allow: "/" },
      sitemap: "https://example.com/sitemap.xml",
    });
    expect(sitemap().map((entry) => entry.url)).toEqual([
      "https://example.com/",
      "https://example.com/search",
      "https://example.com/safety",
      "https://example.com/help",
      "https://example.com/legal/terms",
      "https://example.com/legal/privacy",
    ]);
  });
});

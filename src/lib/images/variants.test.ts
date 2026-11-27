import { pickVariantWidth, variantUrl } from "./variants";
import imageLoader from "./loader";

describe("image variants", () => {
  it("picks the smallest variant that covers the requested width", () => {
    expect(pickVariantWidth(100)).toBe(320);
    expect(pickVariantWidth(640)).toBe(640);
    expect(pickVariantWidth(641)).toBe(960);
    expect(pickVariantWidth(4000)).toBe(1280);
  });

  it("builds variant URLs without duplicate slashes", () => {
    expect(variantUrl("https://cdn.example/photos/", "/listings/a/0", 700)).toBe(
      "https://cdn.example/photos/listings/a/0/w960.webp",
    );
  });

  it("passes static and absolute sources through the loader unchanged", () => {
    expect(imageLoader({ src: "/images/placeholder.svg", width: 640 })).toBe(
      "/images/placeholder.svg",
    );
    expect(imageLoader({ src: "https://x.test/a.jpg", width: 640 })).toBe("https://x.test/a.jpg");
  });
});

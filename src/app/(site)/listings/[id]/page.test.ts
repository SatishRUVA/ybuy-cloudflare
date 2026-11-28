import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

vi.stubEnv(
  "NEXT_PUBLIC_IMAGE_BASE_URL",
  "https://img.example.com/storage/v1/object/public/listing-photos",
);

const LISTING = {
  id: "30000000-0000-4000-8000-000000000001",
  title: "Cordless drill",
  description: "Two batteries included.",
  dailyRateCents: 1500,
  area: "Dundee",
  photos: [{ path: "30000000-0000-4000-8000-000000000001/a", alt: "Drill on a bench" }],
};
vi.mock("@/lib/listing/detail", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getListingDetail: vi.fn(async (id: string) => (id === LISTING.id ? LISTING : null)),
}));

const { generateMetadata } = await import("./page");
const meta = (id: string) => generateMetadata({ params: Promise.resolve({ id }) });

describe("listing page metadata", () => {
  it("uses the first photo's 1280px variant as an absolute Open Graph image", async () => {
    const m = await meta(LISTING.id);
    expect(m.title).toBe("Cordless drill");
    expect(m.description).toBe("$15/day · Dundee. Two batteries included.");
    expect(m.openGraph?.images).toEqual([
      {
        url: "https://img.example.com/storage/v1/object/public/listing-photos/30000000-0000-4000-8000-000000000001/a/w1280.webp",
        width: 1280,
        alt: "Drill on a bench",
      },
    ]);
    expect(m.alternates?.canonical).toBe(`/listings/${LISTING.id}`);
  });

  it("marks missing listings noindex", async () => {
    const m = await meta("30000000-0000-4000-8000-0000000000ff");
    expect(m.robots).toEqual({ index: false });
  });
});

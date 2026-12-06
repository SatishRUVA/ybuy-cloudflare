import {
  centreSquare,
  checkFile,
  checkListingFile,
  compressionTarget,
  encodeWithinBudget,
  fitScale,
  outputEdge,
  prepareListingPhoto,
} from "./compress";
import { IMAGE_VARIANT_WIDTHS } from "./variants";

const limits = {
  maxInputBytes: 10 * 1024 * 1024,
  minEdgePx: 320,
  outputPx: 512,
  acceptedTypes: ["image/jpeg", "image/png", "image/webp"],
};

describe("photo preparation", () => {
  it("rejects unsupported types and oversized files before decoding", () => {
    expect(checkFile({ type: "image/gif", size: 1000 }, limits)).toBe("type");
    expect(checkFile({ type: "image/heic", size: 1000 }, limits)).toBe("type");
    expect(checkFile({ type: "image/jpeg", size: 11 * 1024 * 1024 }, limits)).toBe("too_large");
    expect(checkFile({ type: "image/png", size: 2_000_000 }, limits)).toBeNull();
  });

  it("centre-crops landscape and portrait images to a square", () => {
    expect(centreSquare(4000, 3000)).toEqual({ sx: 500, sy: 0, size: 3000 });
    expect(centreSquare(1080, 1920)).toEqual({ sx: 0, sy: 420, size: 1080 });
    expect(centreSquare(800, 800)).toEqual({ sx: 0, sy: 0, size: 800 });
  });

  it("never upscales", () => {
    expect(outputEdge(3000, 512)).toBe(512);
    expect(outputEdge(400, 512)).toBe(400);
  });
});

describe("listing photo budget (3 MB cap)", () => {
  const MB = 1024 * 1024;
  const cap = 3 * MB;
  const blob = (bytes: number) =>
    new Blob([new Uint8Array(Math.round(bytes))], { type: "image/webp" });
  const listingLimits = {
    maxBytes: cap,
    minEdgePx: 320,
    acceptedTypes: ["image/jpeg", "image/webp"],
  };

  it("falls back to JPEG for every variant when Safari returns PNG for WebP encoding", async () => {
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 1600, height: 1200, close }));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
      vi.fn().mockReturnValue({ drawImage: vi.fn() }),
    );
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback, type) => {
      callback(new Blob(["photo"], { type: type === "image/webp" ? "image/png" : type }));
    });
    try {
      const file = new File(["original"], "iphone.jpg", { type: "image/jpeg" });
      for (const width of IMAGE_VARIANT_WIDTHS) {
        const photo = await prepareListingPhoto(file, listingLimits, width);
        expect(photo.type).toBe("image/jpeg");
        expect(photo.size).toBeLessThanOrEqual(cap);
      }
      expect(toBlob.mock.calls.map(([, type]) => type)).toEqual(
        IMAGE_VARIANT_WIDTHS.flatMap(() => ["image/webp", "image/jpeg"]),
      );
      expect(close).toHaveBeenCalledTimes(IMAGE_VARIANT_WIDTHS.length);
    } finally {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  it("targets a third of the cap", () => {
    expect(compressionTarget(cap)).toBe(MB);
  });

  it("never rejects an original for its size (a 12 MB phone photo is compressed first)", () => {
    expect(checkListingFile({ type: "image/jpeg" }, listingLimits)).toBeNull();
    expect(checkListingFile({ type: "image/gif" }, listingLimits)).toBe("type");
  });

  it("stops at the first attempt under the target", async () => {
    const sizes = [2.5 * MB, 1.4 * MB, 0.8 * MB, 0.1 * MB];
    const calls: [number, number][] = [];
    const out = await encodeWithinBudget(async (scale, quality) => {
      calls.push([scale, quality]);
      return blob(sizes[calls.length - 1] ?? 0);
    }, cap);
    expect(out.size).toBe(Math.round(0.8 * MB));
    expect(calls).toEqual([
      [1, 0.85],
      [1, 0.75],
      [1, 0.65],
    ]);
  });

  it("falls back to the smallest result that still fits the cap", async () => {
    const sizes = [2.9 * MB, 2.5 * MB, 2.2 * MB, 1.8 * MB, 1.5 * MB];
    let i = 0;
    const out = await encodeWithinBudget(async () => blob(sizes[i++] ?? 0), cap);
    expect(out.size).toBe(Math.round(1.5 * MB));
  });

  it("rejects when even the smallest attempt is over the cap", async () => {
    await expect(encodeWithinBudget(async () => blob(cap + 1), cap)).rejects.toMatchObject({
      problem: "too_large",
    });
  });

  it("fits the long edge without upscaling", () => {
    expect(fitScale(4032, 3024, 1280)).toBeCloseTo(1280 / 4032);
    expect(fitScale(800, 600, 1280)).toBe(1);
  });
});
